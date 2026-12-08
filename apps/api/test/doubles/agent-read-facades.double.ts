import {
  isResourceWithinScope,
  type AuthorizedToolContext,
  type AvailabilityReadPort,
  type BusinessInformationOutput,
  type BusinessInformationReadPort,
  type CustomerBookingStatus,
  type FindFreeSlotsInput,
  type FindFreeSlotsOutput,
  type Instant,
  type ListOwnBookingsOutput,
  type ListServicesOutput,
  type Money,
  type OwnBookingsReadPort,
  type ServiceCatalogReadPort,
  type ToolResult,
  type Uuid,
} from '../../src/modules/agent/tools/index.js';

export interface FakeBusinessRecord {
  readonly tenantId: Uuid;
  readonly name: string;
  readonly timezone: string;
  readonly informationalHours: readonly string[];
  readonly whatsappLink?: string;
  /** Extra internal fields that must never survive projection. */
  readonly internalNotes?: string;
  readonly providerSecret?: string;
}

export interface FakeServiceRecord {
  readonly tenantId: Uuid;
  readonly id: Uuid;
  readonly name: string;
  readonly durationMinutes: number;
  readonly price: Money;
  readonly active: boolean;
  readonly compatibleResourceIds: readonly Uuid[];
  /** Extra internal fields that must never survive projection. */
  readonly internalCost?: string;
  readonly staffOnlyNotes?: string;
}

export class FakeBusinessInformationReadPort implements BusinessInformationReadPort {
  private readonly tenants = new Map<string, FakeBusinessRecord>();
  private failure: Error | null = null;
  readonly calls: AuthorizedToolContext[] = [];

  constructor(records: readonly FakeBusinessRecord[] = []) {
    for (const record of records) {
      this.tenants.set(record.tenantId.toLowerCase(), record);
    }
  }

  setFailure(error: Error | null): void {
    this.failure = error;
  }

  getBusinessInformation(
    context: AuthorizedToolContext,
  ): Promise<ToolResult<BusinessInformationOutput>> {
    this.calls.push(context);
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const record = this.tenants.get(context.customer.tenantId.toLowerCase());
    if (!record) {
      return Promise.resolve({
        kind: 'refused',
        error: { code: 'not_found', requestId: context.requestId },
      });
    }
    // Intentionally return raw extra fields to prove executor projection strips them.
    return Promise.resolve({
      kind: 'ok',
      value: record as unknown as BusinessInformationOutput,
    });
  }
}

export class FakeServiceCatalogReadPort implements ServiceCatalogReadPort {
  private readonly services: FakeServiceRecord[];
  private failure: Error | null = null;
  readonly calls: AuthorizedToolContext[] = [];

  constructor(records: readonly FakeServiceRecord[] = []) {
    this.services = [...records];
  }

  setFailure(error: Error | null): void {
    this.failure = error;
  }

  listServices(
    context: AuthorizedToolContext,
  ): Promise<ToolResult<ListServicesOutput>> {
    this.calls.push(context);
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const tenantId = context.customer.tenantId.toLowerCase();
    const scoped = this.services.filter(
      (service) =>
        service.active &&
        service.tenantId.toLowerCase() === tenantId &&
        service.compatibleResourceIds.some((resourceId) =>
          isResourceWithinScope(context.scope, resourceId),
        ),
    );
    return Promise.resolve({
      kind: 'ok',
      value: {
        items: scoped as unknown as ListServicesOutput['items'],
      },
    });
  }
}

export interface FakeFreeSlotRecord {
  readonly tenantId: Uuid;
  readonly serviceId: Uuid;
  readonly resourceId: Uuid;
  readonly startAt: Instant;
  readonly endAt: Instant;
  readonly price: Money;
  readonly serviceActive?: boolean;
  /** Extra internal fields that must never survive projection. */
  readonly internalNote?: string;
}

export interface FakeOwnBookingRecord {
  readonly tenantId: Uuid;
  readonly requesterId: Uuid;
  readonly resourceId: Uuid;
  readonly id: Uuid;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startAt: Instant;
  readonly endAt: Instant;
  readonly attendeeName?: string;
  readonly status:
    CustomerBookingStatus | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
  /** Extra internal fields that must never survive projection. */
  readonly currentRestriction?: 'BLOCKED' | 'FULL_PREPAYMENT';
  readonly blockedException?: boolean;
  readonly staffNotes?: string;
}

const MANAGEABLE_STATUSES = new Set<string>([
  'HOLD',
  'PENDING_PAYMENT_REVIEW',
  'CONFIRMED',
]);

export class FakeAvailabilityReadPort implements AvailabilityReadPort {
  private readonly slots: FakeFreeSlotRecord[];
  readonly calls: {
    context: AuthorizedToolContext;
    input: FindFreeSlotsInput;
  }[] = [];

  constructor(records: readonly FakeFreeSlotRecord[] = []) {
    this.slots = [...records];
  }

  findFreeSlots(
    context: AuthorizedToolContext,
    input: FindFreeSlotsInput,
  ): Promise<ToolResult<FindFreeSlotsOutput>> {
    this.calls.push({ context, input });
    const tenantId = context.customer.tenantId.toLowerCase();
    const serviceId = input.serviceId.toLowerCase();

    if (
      input.resource.mode === 'SPECIFIC' &&
      !isResourceWithinScope(context.scope, input.resource.resourceId)
    ) {
      return Promise.resolve({
        kind: 'refused',
        error: { code: 'not_found', requestId: context.requestId },
      });
    }

    const matchingService = this.slots.filter(
      (slot) =>
        slot.tenantId.toLowerCase() === tenantId &&
        slot.serviceId.toLowerCase() === serviceId,
    );
    if (
      matchingService.length > 0 &&
      matchingService.every((slot) => slot.serviceActive === false)
    ) {
      return Promise.resolve({
        kind: 'refused',
        error: {
          code: 'rule_violation',
          reason: 'inactive_service',
          requestId: context.requestId,
        },
      });
    }

    const items = matchingService
      .filter((slot) => {
        if (slot.serviceActive === false) return false;
        if (!isResourceWithinScope(context.scope, slot.resourceId)) {
          return false;
        }
        if (
          input.resource.mode === 'SPECIFIC' &&
          slot.resourceId.toLowerCase() !==
            input.resource.resourceId.toLowerCase()
        ) {
          return false;
        }
        const slotDate = slot.startAt.slice(0, 10);
        return slotDate >= input.from && slotDate <= input.to;
      })
      .map((slot) => ({
        selection: {
          serviceId: slot.serviceId,
          resource: { mode: 'SPECIFIC' as const, resourceId: slot.resourceId },
          startAt: slot.startAt,
        },
        endAt: slot.endAt,
        price: slot.price,
        internalNote: slot.internalNote,
      }));

    return Promise.resolve({
      kind: 'ok',
      value: { items } as unknown as FindFreeSlotsOutput,
    });
  }
}

export class FakeOwnBookingsReadPort implements OwnBookingsReadPort {
  private readonly bookings: FakeOwnBookingRecord[];
  readonly calls: AuthorizedToolContext[] = [];

  constructor(records: readonly FakeOwnBookingRecord[] = []) {
    this.bookings = [...records];
  }

  listOwnBookings(
    context: AuthorizedToolContext,
  ): Promise<ToolResult<ListOwnBookingsOutput>> {
    this.calls.push(context);
    const tenantId = context.customer.tenantId.toLowerCase();
    const requesterId = context.customer.requesterId.toLowerCase();

    const items = this.bookings.filter(
      (booking) =>
        booking.tenantId.toLowerCase() === tenantId &&
        booking.requesterId.toLowerCase() === requesterId &&
        MANAGEABLE_STATUSES.has(booking.status) &&
        isResourceWithinScope(context.scope, booking.resourceId),
    );

    return Promise.resolve({
      kind: 'ok',
      value: { items } as unknown as ListOwnBookingsOutput,
    });
  }
}
