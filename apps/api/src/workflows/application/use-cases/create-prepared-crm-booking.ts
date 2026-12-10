import {
  BookingSelectionError,
  type CrmBookingOccupancy,
  type PreparedNoDepositCrmBooking,
} from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import type { EffectiveBookingPolicyReader } from '../../../modules/catalog/contracts/effective-booking-policy-reader.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../platform/transactions/transaction-runner.js';

export interface CrmBookingPreparation {
  booking: Omit<
    PreparedNoDepositCrmBooking,
    | 'endAt'
    | 'blockedException'
    | 'noticeSnapshot'
    | 'depositRefundPolicySnapshot'
  >;
  serviceDurationMinutes: number;
  customerRestriction: 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT';
  acknowledgeBlockedCustomer?: boolean;
}

const minuteInMs = 60_000;

export class CreatePreparedCrmBooking {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly occupancy: CrmBookingOccupancy,
    private readonly policies: EffectiveBookingPolicyReader,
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
      if (facts.customerRestriction === 'FULL_PREPAYMENT') {
        throw new BookingChangeError('deposit_required');
      }

      const { booking } = facts;
      const result = await this.policies.read(scope, {
        tenantId: context.tenantId,
        serviceId: booking.serviceId,
        resourceId: booking.resourceId,
      });
      if (result.kind === 'selection_rejected') {
        throw new BookingSelectionError(result.reason);
      }
      const { policy } = result;
      if (policy.deposit.mode !== 'DISABLED') {
        throw new BookingChangeError('deposit_required');
      }

      const now = this.clock();
      const start = booking.startAt.getTime();
      if (start < now.getTime()) throw new BookingChangeError('slot_in_past');
      if (start < now.getTime() + policy.bookingLeadMinutes * minuteInMs) {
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
          noticeSnapshot: policy.noticeMinutes,
          depositRefundPolicySnapshot: policy.depositRefundPolicy,
        },
        {
          futureBookings:
            policy.futureBookingLimit === null
              ? null
              : { limit: policy.futureBookingLimit, now },
        },
      );
    });
  }
}
