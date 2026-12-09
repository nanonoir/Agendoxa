import type {
  CrmBookingOccupancy,
  CrmOccupancyChecks,
  PreparedNoDepositCrmBooking,
} from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';

export interface CrmBookingPreparation {
  booking: Omit<PreparedNoDepositCrmBooking, 'endAt' | 'blockedException'>;
  serviceDurationMinutes: number;
  depositRequired: boolean;
  customerRestriction: 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT';
  acknowledgeBlockedCustomer?: boolean;
  bookingLeadMinutes: number;
  openWindows: CrmOccupancyChecks['openWindows'];
  futureBookingLimit: number | null;
}

const minuteInMs = 60_000;

export class CreatePreparedCrmBooking {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly occupancy: CrmBookingOccupancy,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The trusted caller resolves business facts on the supplied transaction scope. */
  async execute(
    context: TenantContext,
    prepare: (
      scope: TransactionScope,
      context: TenantContext,
    ) => Promise<CrmBookingPreparation>,
  ): Promise<string> {
    await this.permissions.require(context, 'bookings.create');
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      const facts = await prepare(scope, context);
      const blocked = facts.customerRestriction === 'BLOCKED';
      if (blocked && facts.acknowledgeBlockedCustomer !== true) {
        throw new BookingChangeError(
          'customer_blocked_requires_acknowledgement',
        );
      }
      if (
        facts.depositRequired !== false ||
        facts.customerRestriction === 'FULL_PREPAYMENT'
      ) {
        throw new BookingChangeError('deposit_required');
      }

      const { booking } = facts;
      const now = this.clock();
      const start = booking.startAt.getTime();
      if (start < now.getTime()) throw new BookingChangeError('slot_in_past');
      if (start < now.getTime() + facts.bookingLeadMinutes * minuteInMs) {
        throw new BookingChangeError('booking_lead_not_met');
      }
      const endAt = new Date(start + facts.serviceDurationMinutes * minuteInMs);
      return this.occupancy.execute(
        scope,
        context,
        {
          ...booking,
          endAt,
          blockedException: blocked,
        },
        {
          openWindows: facts.openWindows,
          futureBookings:
            facts.futureBookingLimit === null
              ? null
              : { limit: facts.futureBookingLimit, now },
        },
      );
    });
  }
}
