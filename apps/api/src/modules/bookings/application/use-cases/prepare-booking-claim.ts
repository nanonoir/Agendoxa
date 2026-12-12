import { uuidSchema, type EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { CatalogAvailabilityReader } from '../../../catalog/contracts/catalog-availability-reader.js';
import type { EffectiveBookingPolicyReader } from '../../../catalog/contracts/effective-booking-policy-reader.js';
import type { EffectiveResourceWindowsReader } from '../../../catalog/contracts/effective-resource-windows-reader.js';
import type { TenantResourceAssignment } from '../../../tenants/contracts/tenant-resource-assignment.js';
import type { AvailabilityAuthority } from '../../contracts/availability-reader.js';
import type {
  BookingClaimPreparation,
  BookingClaimPreparationOptions,
  BookingClaimPreparer,
  BookingClaimSelection,
  PreparedBookingClaim,
} from '../../contracts/booking-claim-preparer.js';
import { BookingChangeError } from '../../contracts/booking-change-error.js';
import {
  bookableBounds,
  coversOpenHours,
  minutesToMilliseconds,
  bookingTimingRefusal,
} from '../../domain/free-slots.js';
import type { ActiveSlotClaimsReader } from '../../contracts/active-slot-claims-reader.js';
import type { BookingCreationRepository } from '../ports/booking-creation-repository.js';
import { resolveResourceSelectionScope } from '../resource-selection-scope.js';

type Refused = Extract<BookingClaimPreparation, { kind: 'refused' }>;
const refuse = (reason: Refused['reason']): Refused => ({
  kind: 'refused',
  reason,
});

function rotateAfter(
  ids: readonly string[],
  cursor: string | null,
): readonly string[] {
  const ring = ids.toSorted();
  const offset = cursor === null ? 0 : ring.indexOf(cursor) + 1;
  return [...ring.slice(offset), ...ring.slice(0, offset)];
}

export class PrepareBookingClaim implements BookingClaimPreparer {
  constructor(
    private readonly catalog: CatalogAvailabilityReader,
    private readonly policies: EffectiveBookingPolicyReader,
    private readonly windows: EffectiveResourceWindowsReader,
    private readonly claims: ActiveSlotClaimsReader,
    private readonly bookings: Pick<
      BookingCreationRepository,
      'countFutureBookings' | 'insertBookingClaim'
    >,
    private readonly assignment: Pick<
      TenantResourceAssignment,
      'read' | 'advanceRotation'
    >,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async prepare(
    scope: TransactionScope,
    authority: AvailabilityAuthority,
    requesterId: string,
    selection: BookingClaimSelection,
    {
      requireNoDeposit = false,
      replacing,
      privateRemainderEnd,
    }: BookingClaimPreparationOptions = {},
  ): Promise<BookingClaimPreparation> {
    const target = resolveResourceSelectionScope(authority, selection.resource);
    if (target.kind === 'refused') return target;
    if (
      !uuidSchema.safeParse(selection.serviceId).success ||
      !uuidSchema.safeParse(requesterId).success
    ) {
      return refuse('invalid_query');
    }
    const customerId = requesterId.toLowerCase();
    if (
      authority.kind === 'whatsapp' &&
      authority.requesterId.toLowerCase() !== customerId
    ) {
      return refuse('not_found');
    }

    const { tenantId, resourceId, resourceIds } = target;
    const serviceId = selection.serviceId.toLowerCase();
    const pair = { tenantId, serviceId };
    const specified = resourceId
      ? await this.policies.read(scope, { ...pair, resourceId })
      : undefined;
    if (specified?.kind === 'selection_rejected')
      return refuse(specified.reason);
    if (
      requireNoDeposit &&
      specified &&
      specified.policy.deposit.mode !== 'DISABLED'
    ) {
      return refuse('deposit_required');
    }

    const catalog = await this.catalog.readAvailability(scope, {
      ...pair,
      ...(resourceIds && { resourceIds }),
    });
    if (catalog.kind === 'refused') return catalog;
    if (catalog.resourceIds.length === 0)
      return refuse(resourceId ? 'not_found' : 'slot_unavailable');

    const start = selection.startAt.getTime();
    const end = start + minutesToMilliseconds(catalog.durationMinutes);
    if (privateRemainderEnd && end > privateRemainderEnd.getTime()) {
      return refuse('not_in_private_remainder');
    }
    const from = new Date(start);
    const to = new Date(end);
    const bounds = bookableBounds({ from, to });
    if (
      !(from < to) ||
      bounds.from.getTime() !== start ||
      bounds.to.getTime() !== end
    ) {
      return refuse('outside_open_hours');
    }

    const settings = resourceId
      ? undefined
      : await this.assignment.read(scope, tenantId);
    const rotating = settings?.mode === 'ROTATION';
    const ordered = rotating
      ? rotateAfter(catalog.resourceIds, settings.cursor)
      : catalog.resourceIds;
    const now = this.clock();
    if (start < now.getTime()) return refuse('slot_in_past');

    for (const id of ordered) {
      const result =
        specified ??
        (await this.policies.read(scope, { ...pair, resourceId: id }));
      if (result.kind === 'selection_rejected') return refuse(result.reason);
      const { policy } = result;
      const timing = bookingTimingRefusal(
        start,
        now.getTime(),
        policy.bookingLeadMinutes,
      );
      if (timing) return refuse(timing);
      const available = await this.windows.read(scope, {
        tenantId,
        resourceId: id,
        from,
        to,
      });
      if (available.kind === 'not_found') return refuse('not_found');
      const windows = available.windows.toSorted(
        (left, right) => left.startAt.getTime() - right.startAt.getTime(),
      );
      if (!coversOpenHours(start, end, windows)) {
        if (resourceId) return refuse('outside_open_hours');
        continue;
      }

      const occupied =
        (
          await this.claims.listActiveOverlaps(scope, {
            tenantId,
            resourceIds: [id],
            from,
            to,
            ...(replacing && { excludeClaimId: replacing.claimId }),
          })
        ).length > 0;
      if (occupied && !resourceId) continue;
      if (requireNoDeposit && policy.deposit.mode !== 'DISABLED')
        return refuse('deposit_required');

      if (policy.futureBookingLimit !== null) {
        const count = await this.bookings.countFutureBookings(scope, {
          tenantId,
          customerId,
          now,
          ...(replacing && { excludeBookingId: replacing.bookingId }),
        });
        if (count >= policy.futureBookingLimit)
          return refuse('future_booking_limit_reached');
      }
      if (occupied) return refuse('slot_unavailable');

      return this.prepared(
        scope,
        { tenantId, serviceId, customerId, resourceId: id, from, to },
        policy,
        catalog.price,
        rotating,
        replacing?.bookingId,
      );
    }
    return refuse('slot_unavailable');
  }

  private prepared(
    scope: TransactionScope,
    {
      tenantId,
      serviceId,
      customerId,
      resourceId,
      from,
      to,
    }: {
      tenantId: string;
      serviceId: string;
      customerId: string;
      resourceId: string;
      from: Date;
      to: Date;
    },
    policy: EffectiveBookingPolicy,
    price: string,
    rotating: boolean,
    replacingBookingId?: string,
  ): PreparedBookingClaim {
    const start = from.getTime();
    const end = to.getTime();
    return {
      kind: 'prepared',
      resourceId,
      startAt: new Date(start),
      endAt: new Date(end),
      policy,
      terms: {
        basePrice: price,
        noticeSnapshot: policy.noticeMinutes,
        depositRefundPolicySnapshot: policy.depositRefundPolicy,
      },
      acquire: async (acquisitionScope, bookingId) => {
        if (acquisitionScope !== scope)
          throw new Error(
            'A prepared claim must use its original transaction scope',
          );
        if (replacingBookingId && bookingId !== replacingBookingId)
          throw new Error(
            'A prepared replacement must acquire for the locked booking',
          );
        // Lead is evaluated at preparation. A start can still pass before insertion.
        if (start < this.clock().getTime())
          throw new BookingChangeError('slot_in_past');
        await this.bookings.insertBookingClaim(scope, {
          tenantId,
          bookingId,
          serviceId,
          customerId,
          resourceId,
          startAt: new Date(start),
          endAt: new Date(end),
        });
        if (rotating)
          await this.assignment.advanceRotation(scope, tenantId, resourceId);
      },
    };
  }
}
