import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ConfirmedCrmBookingTerms } from '../../contracts/crm-booking-occupancy.js';

export interface BookingCreationRepository {
  countFutureBookings(
    scope: TransactionScope,
    request: {
      tenantId: string;
      customerId: string;
      now: Date;
      excludeBookingId?: string;
    },
  ): Promise<number>;
  insertConfirmedCrmBooking(
    scope: TransactionScope,
    input: ConfirmedCrmBookingTerms & {
      tenantId: string;
      createdByMembershipId: string;
    },
  ): Promise<string>;
  insertBookingClaim(
    scope: TransactionScope,
    input: {
      tenantId: string;
      bookingId: string;
      serviceId: string;
      customerId: string;
      resourceId: string;
      startAt: Date;
      endAt: Date;
    },
  ): Promise<void>;
  appendBookingCreated(
    scope: TransactionScope,
    input: { tenantId: string; bookingId: string; actorMembershipId: string },
  ): Promise<void>;
}
