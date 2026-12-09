import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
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
  windows: CrmOccupancyChecks['openWindows'],
): boolean {
  if (!(startAt < endAt)) return false;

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
    const { openWindows, futureBookings } = checks;
    if (!coversOpenHours(startAt, endAt, openWindows)) {
      throw new BookingChangeError('outside_open_hours');
    }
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
