import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  EffectiveResourceWindow,
  EffectiveResourceWindowsReader,
} from '../../../catalog/contracts/effective-resource-windows-reader.js';
import type { ServiceResourceCompatibility } from '../../../catalog/contracts/service-resource-compatibility.js';
import { BookingChangeError } from '../../contracts/booking-change-error.js';
import {
  BookingSelectionError,
  type CrmBookingOccupancy,
  type CrmOccupancyChecks,
  type PreparedNoDepositCrmBooking,
} from '../../contracts/crm-booking-occupancy.js';
import type { BookingCreationRepository } from '../ports/booking-creation-repository.js';

function coversOpenHours(
  startAt: Date,
  endAt: Date,
  windows: readonly EffectiveResourceWindow[],
): boolean {
  let openUntil = startAt.getTime();
  const ordered = windows.toSorted(
    (first, second) => first.startAt.getTime() - second.startAt.getTime(),
  );
  for (const window of ordered) {
    if (window.startAt.getTime() > openUntil) return false;
    openUntil = Math.max(openUntil, window.endAt.getTime());
    if (openUntil >= endAt.getTime()) return true;
  }
  return false;
}

/** Persists prepared terms inside the CRM workflow's guarded transaction. */
export class CreateCrmBookingOccupancy implements CrmBookingOccupancy {
  constructor(
    private readonly catalog: ServiceResourceCompatibility,
    private readonly windows: EffectiveResourceWindowsReader,
    private readonly bookings: BookingCreationRepository,
  ) {}

  async execute(
    scope: TransactionScope,
    context: TenantContext,
    input: PreparedNoDepositCrmBooking,
    checks: CrmOccupancyChecks,
  ): Promise<string> {
    const { tenantId, actor } = context;
    const { resourceId, startAt, endAt, ...terms } = input;
    const compatibility = await this.catalog.check(scope, {
      tenantId,
      serviceId: terms.serviceId,
      resourceId,
    });
    if (compatibility !== 'compatible') {
      throw new BookingSelectionError(compatibility);
    }
    if (!(startAt < endAt)) {
      throw new BookingChangeError('outside_open_hours');
    }
    const availability = await this.windows.read(scope, {
      tenantId,
      resourceId,
      from: startAt,
      to: endAt,
    });
    if (availability.kind === 'not_found') {
      throw new BookingSelectionError('not_found');
    }
    if (!coversOpenHours(startAt, endAt, availability.windows)) {
      throw new BookingChangeError('outside_open_hours');
    }
    const { futureBookings } = checks;
    if (futureBookings) {
      const count = await this.bookings.countFutureBookings(scope, {
        tenantId,
        customerId: terms.customerId,
        now: futureBookings.now,
      });
      if (count >= futureBookings.limit) {
        throw new BookingChangeError('future_booking_limit_reached');
      }
    }

    const bookingId = await this.bookings.insertConfirmedCrmBooking(scope, {
      ...terms,
      tenantId,
      createdByMembershipId: actor.membershipId,
    });
    await this.bookings.insertBookingClaim(scope, {
      tenantId,
      bookingId,
      resourceId,
      startAt,
      endAt,
    });
    await this.bookings.appendBookingCreated(scope, {
      tenantId,
      bookingId,
      actorMembershipId: actor.membershipId,
    });
    return bookingId;
  }
}
