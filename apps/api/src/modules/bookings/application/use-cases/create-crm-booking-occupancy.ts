import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { PreparedBookingClaim } from '../../contracts/booking-claim-preparer.js';
import type {
  ConfirmedCrmBookingTerms,
  CrmBookingOccupancy,
} from '../../contracts/crm-booking-occupancy.js';
import type { BookingCreationRepository } from '../ports/booking-creation-repository.js';

/** Persists prepared terms inside the CRM workflow's guarded transaction. */
export class CreateCrmBookingOccupancy implements CrmBookingOccupancy {
  constructor(private readonly bookings: BookingCreationRepository) {}

  async execute(
    scope: TransactionScope,
    context: TenantContext,
    terms: ConfirmedCrmBookingTerms,
    claim: PreparedBookingClaim,
  ): Promise<string> {
    const { tenantId, actor } = context;
    const bookingId = await this.bookings.insertConfirmedCrmBooking(scope, {
      ...terms,
      tenantId,
      createdByMembershipId: actor.membershipId,
    });
    await claim.acquire(scope, bookingId);
    await this.bookings.appendBookingCreated(scope, {
      tenantId,
      bookingId,
      actorMembershipId: actor.membershipId,
    });
    return bookingId;
  }
}
