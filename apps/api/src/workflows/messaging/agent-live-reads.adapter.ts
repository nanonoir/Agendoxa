// AGT-02 I8 (D5A): thin adapters from the agent's outbound read ports to the
// facades owned by `tenants`, `catalog` and `bookings`. Tenant, requester and
// resource scope come only from the freshly authorized context; model input
// never selects them. Every output is mapped field by field. Reads only: no
// staff session, no route and no state change.

import {
  describeOpening,
  regularOpenings,
} from '../../modules/agent/runtime/business-clock.js';
import type {
  AuthorizedToolContext,
  FindFreeSlotsInput,
  FindFreeSlotsOutput,
  RefusalCode,
  ToolResult,
  BusinessInformationOutput,
  ListOwnBookingsOutput,
  ListServicesOutput,
} from '../../modules/agent/tools/contracts.js';
import type {
  AvailabilityReadPort,
  BusinessInformationReadPort,
  OwnBookingsReadPort,
  ServiceCatalogReadPort,
} from '../../modules/agent/tools/ports.js';
import type {
  AvailabilityReader,
  AvailabilityRefusalReason,
} from '../../modules/bookings/contracts/availability-reader.js';
import type { OwnBookingsReader } from '../../modules/bookings/contracts/own-bookings.js';
import type { ActiveServicesReader } from '../../modules/catalog/contracts/active-services-reader.js';
import type { PublicRegularHoursSource } from '../../modules/catalog/contracts/public-regular-hours.js';
import type { PublicTenantProfileReader } from '../../modules/tenants/contracts/public-tenant-profile.js';
import type { TenantDirectory } from '../../modules/tenants/contracts/tenant-directory.js';

export interface AgentLiveReadFacades {
  readonly directory: TenantDirectory;
  readonly profiles: PublicTenantProfileReader;
  readonly regularHours: PublicRegularHoursSource;
  readonly activeServices: ActiveServicesReader;
  readonly availability: AvailabilityReader;
  readonly ownBookings: OwnBookingsReader;
}

export type AgentLiveReadPorts = {
  readonly businessInformation: BusinessInformationReadPort;
  readonly serviceCatalog: ServiceCatalogReadPort;
  readonly availability: AvailabilityReadPort;
  readonly ownBookings: OwnBookingsReadPort;
};

const AVAILABILITY_REFUSALS: Record<
  AvailabilityRefusalReason,
  { readonly code: RefusalCode; readonly reason?: string }
> = {
  invalid_query: { code: 'validation', reason: 'invalid_arguments' },
  range_too_large: { code: 'validation', reason: 'range_too_large' },
  not_found: { code: 'not_found' },
  inactive_service: { code: 'rule_violation', reason: 'inactive_service' },
  inactive_resource: { code: 'rule_violation', reason: 'inactive_resource' },
  incompatible_resource: {
    code: 'rule_violation',
    reason: 'incompatible_resource',
  },
};

export function createAgentLiveReadPorts(
  facades: AgentLiveReadFacades,
): AgentLiveReadPorts {
  return {
    businessInformation: {
      async getBusinessInformation(
        context: AuthorizedToolContext,
        signal?: AbortSignal,
      ): Promise<ToolResult<BusinessInformationOutput>> {
        signal?.throwIfAborted();
        const tenantId = context.customer.tenantId.toLowerCase();
        // The public profile is keyed by slug; derive it from the trusted tenant.
        const [named] = await facades.directory.findNames([tenantId]);
        const profile = named
          ? await facades.profiles.findBaseBySlug(named.slug)
          : null;
        if (!profile || profile.tenantId.toLowerCase() !== tenantId) {
          return {
            kind: 'refused',
            error: { code: 'not_found', requestId: context.requestId },
          };
        }
        signal?.throwIfAborted();
        const hours = await facades.regularHours.findRegularHours(tenantId);
        signal?.throwIfAborted();
        // No `whatsappLink`: the public links include other connections, which
        // a restricted connection must not advertise.
        return {
          kind: 'ok',
          value: {
            name: profile.name,
            timezone: profile.timezone,
            // Spanish weekdays: the model repeats them to the customer.
            informationalHours: regularOpenings(hours).map(describeOpening),
          },
        };
      },
    },

    serviceCatalog: {
      async listServices(
        context: AuthorizedToolContext,
        signal?: AbortSignal,
      ): Promise<ToolResult<ListServicesOutput>> {
        signal?.throwIfAborted();
        const tenantId = context.customer.tenantId.toLowerCase();
        const { scope } = context;
        const services = await facades.activeServices.execute({
          tenantId,
          ...(scope.kind === 'RESTRICTED'
            ? { resourceIds: scope.resourceIds }
            : {}),
        });
        signal?.throwIfAborted();
        return {
          kind: 'ok',
          value: {
            items: services.map(({ id, name, durationMinutes, price }) => ({
              id,
              name,
              durationMinutes,
              price,
            })),
          },
        };
      },
    },

    availability: {
      async findFreeSlots(
        context: AuthorizedToolContext,
        input: FindFreeSlotsInput,
        signal?: AbortSignal,
      ): Promise<ToolResult<FindFreeSlotsOutput>> {
        const { tenantId, connectionId, requesterId } = context.customer;
        const result = await facades.availability.findFreeSlots(
          {
            kind: 'whatsapp',
            tenantId,
            connectionId,
            requesterId,
            scope: context.scope,
          },
          input,
          signal,
        );
        if (result.kind === 'refused') {
          return {
            kind: 'refused',
            error: {
              ...AVAILABILITY_REFUSALS[result.reason],
              requestId: context.requestId,
            },
          };
        }
        // `ANY` is answered with the concrete in-scope resource of each slot.
        return {
          kind: 'ok',
          value: {
            items: result.items.map((slot) => ({
              selection: {
                serviceId: result.serviceId,
                resource: { mode: 'SPECIFIC', resourceId: slot.resourceId },
                startAt: slot.startAt,
              },
              endAt: slot.endAt,
              price: slot.price,
            })),
          },
        };
      },
    },

    ownBookings: {
      async listOwnBookings(
        context: AuthorizedToolContext,
        signal?: AbortSignal,
      ): Promise<ToolResult<ListOwnBookingsOutput>> {
        const { scope, customer } = context;
        const { items } = await facades.ownBookings.listOwnBookings(
          {
            tenantId: customer.tenantId.toLowerCase(),
            customerId: customer.requesterId.toLowerCase(),
            ...(scope.kind === 'RESTRICTED'
              ? { resourceIds: scope.resourceIds }
              : {}),
          },
          signal,
        );
        return {
          kind: 'ok',
          value: {
            items: items.map((booking) => ({
              id: booking.id,
              serviceName: booking.serviceName,
              resourceName: booking.resourceName,
              startAt: booking.startAt,
              endAt: booking.endAt,
              ...(booking.attendeeName !== undefined
                ? { attendeeName: booking.attendeeName }
                : {}),
              status: booking.status,
            })),
          },
        };
      },
    },
  };
}
