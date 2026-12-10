import { freeSlotsQuerySchema, uuidSchema } from '@agendoxa/shared';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import { localDateRangeToUtc } from '../../../../platform/time/tenant-local-time.js';
import type { CatalogAvailabilityReader } from '../../../catalog/contracts/catalog-availability-reader.js';
import type { EffectiveBookingPolicyReader } from '../../../catalog/contracts/effective-booking-policy-reader.js';
import type {
  EffectiveResourceWindow,
  EffectiveResourceWindowsReader,
} from '../../../catalog/contracts/effective-resource-windows-reader.js';
import type { TenantTimezoneReader } from '../../../tenants/contracts/tenant-timezone-reader.js';
import type {
  AvailabilityAuthority,
  AvailabilityQuery,
  AvailabilityReader,
  AvailabilityRefusalReason,
  AvailabilityResult,
} from '../../contracts/availability-reader.js';
import {
  bookableBounds,
  bookableStarts,
  findResourceSlots,
} from '../../domain/free-slots.js';
import type {
  ActiveSlotClaimRange,
  ActiveSlotClaimsReader,
} from '../ports/active-slot-claims-reader.js';

type Refusal = Extract<AvailabilityResult, { kind: 'refused' }>;
const refuse = (reason: AvailabilityRefusalReason): Refusal => ({
  kind: 'refused',
  reason,
});

export class ReadAvailability implements AvailabilityReader {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly catalog: CatalogAvailabilityReader,
    private readonly timeZones: TenantTimezoneReader,
    private readonly policies: EffectiveBookingPolicyReader,
    private readonly windows: EffectiveResourceWindowsReader,
    private readonly claims: ActiveSlotClaimsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async findFreeSlots(
    authority: AvailabilityAuthority,
    query: AvailabilityQuery,
    signal?: AbortSignal,
  ): Promise<AvailabilityResult> {
    signal?.throwIfAborted();
    const parsed = freeSlotsQuerySchema.safeParse({
      serviceId: query.serviceId,
      resourceId:
        query.resource.mode === 'SPECIFIC'
          ? query.resource.resourceId
          : undefined,
      from: query.from,
      to: query.to,
    });
    if (!parsed.success) {
      return refuse(
        parsed.error.issues.some(
          (issue) =>
            'params' in issue && issue.params?.reason === 'range_too_large',
        )
          ? 'range_too_large'
          : 'invalid_query',
      );
    }

    if (authority.kind !== 'crm' && authority.kind !== 'whatsapp') {
      return refuse('not_found');
    }
    const tenantId = (
      authority.kind === 'crm' ? authority.context.tenantId : authority.tenantId
    ).toLowerCase();
    const serviceId = parsed.data.serviceId.toLowerCase();
    const resourceId = parsed.data.resourceId?.toLowerCase();
    if (query.resource.mode === 'SPECIFIC' && resourceId === undefined) {
      return refuse('invalid_query');
    }
    let allowedIds: readonly string[] | undefined;
    if (authority.kind === 'whatsapp') {
      const scope = authority.scope;
      if (scope?.kind === 'RESTRICTED') {
        if (
          !Array.isArray(scope.resourceIds) ||
          scope.resourceIds.some((id) => !uuidSchema.safeParse(id).success)
        ) {
          return refuse('not_found');
        }
        allowedIds = scope.resourceIds.map((id) => id.toLowerCase());
      } else if (scope?.kind !== 'GENERAL') {
        return refuse('not_found');
      }
    }
    if (resourceId && allowedIds && !allowedIds.includes(resourceId)) {
      return refuse('not_found');
    }

    const read = await this.transactions.runInTenant(tenantId, (scope) =>
      this.readUnderGuard(
        scope,
        {
          tenantId,
          serviceId,
          resourceId,
          resourceIds: resourceId ? [resourceId] : allowedIds,
          from: parsed.data.from,
          to: parsed.data.to,
        },
        signal,
      ),
    );
    signal?.throwIfAborted();
    if (read.kind === 'refused') return read;
    if (read.kind === 'empty') return { kind: 'found', serviceId, items: [] };

    const {
      timeZone,
      bounds,
      durationMinutes,
      price,
      candidates,
      claims,
      now,
    } = read;
    const starts = bookableStarts(timeZone, bounds, durationMinutes);
    const items = candidates.flatMap(
      ({ resourceId: id, windows, bookingLeadMinutes }) =>
        findResourceSlots({
          starts,
          windows,
          claims: claims.get(id) ?? [],
          earliestStart: now + bookingLeadMinutes * 60_000,
          durationMinutes,
        }).map((slot) => ({ ...slot, resourceId: id })),
    );
    // Catalog already orders ties by preference and UUID. Sort by start stably.
    items.sort((left, right) => left.startAt - right.startAt);
    return {
      kind: 'found',
      serviceId,
      items: items.map(({ resourceId: id, startAt, endAt }) => ({
        resourceId: id,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        price,
      })),
    };
  }

  private async readUnderGuard(
    scope: TransactionScope,
    input: {
      tenantId: string;
      serviceId: string;
      resourceId: string | undefined;
      resourceIds: readonly string[] | undefined;
      from: string;
      to: string;
    },
    signal?: AbortSignal,
  ) {
    const { tenantId, serviceId, resourceId, resourceIds } = input;
    signal?.throwIfAborted();
    const selection = { tenantId, serviceId };
    const explicitPolicy = resourceId
      ? await this.policies.read(scope, { ...selection, resourceId })
      : undefined;
    if (explicitPolicy?.kind === 'selection_rejected')
      return refuse(explicitPolicy.reason);

    const catalog = await this.catalog.readAvailability(scope, {
      ...selection,
      ...(resourceIds && { resourceIds }),
    });
    if (catalog.kind === 'refused') return catalog;
    if (catalog.resourceIds.length === 0) {
      return resourceId ? refuse('not_found') : { kind: 'empty' as const };
    }

    const timeZone = await this.timeZones.read(scope, tenantId);
    const bounds = bookableBounds(
      localDateRangeToUtc(timeZone, input.from, input.to),
    );
    if (bounds.from >= bounds.to) return { kind: 'empty' as const };

    const candidates: {
      resourceId: string;
      windows: readonly EffectiveResourceWindow[];
      bookingLeadMinutes: number;
    }[] = [];
    for (const id of catalog.resourceIds) {
      signal?.throwIfAborted();
      const target = { ...selection, resourceId: id };
      const policy =
        explicitPolicy ?? (await this.policies.read(scope, target));
      if (policy.kind === 'selection_rejected') return refuse(policy.reason);
      const windows = await this.windows.read(scope, {
        tenantId,
        resourceId: id,
        ...bounds,
      });
      if (windows.kind === 'not_found') return refuse('not_found');
      candidates.push({
        resourceId: id,
        windows: windows.windows,
        bookingLeadMinutes: policy.policy.bookingLeadMinutes,
      });
    }

    const claims = new Map<string, ActiveSlotClaimRange[]>();
    const overlaps = await this.claims.listActiveOverlaps(scope, {
      tenantId,
      resourceIds: catalog.resourceIds,
      ...bounds,
    });
    for (const claim of overlaps) {
      const resourceClaims = claims.get(claim.resourceId);
      if (resourceClaims) resourceClaims.push(claim);
      else claims.set(claim.resourceId, [claim]);
    }
    return {
      ...catalog,
      timeZone,
      bounds,
      candidates,
      claims,
      now: this.clock().getTime(),
    };
  }
}
