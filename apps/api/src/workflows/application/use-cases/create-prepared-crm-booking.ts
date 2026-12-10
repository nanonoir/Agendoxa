import type { BookingClaimPreparer } from '../../../modules/bookings/contracts/booking-claim-preparer.js';
import { BookingChangeError } from '../../../modules/bookings/contracts/booking-change-error.js';
import {
  BookingSelectionError,
  type ConfirmedCrmBookingTerms,
  type CrmBookingOccupancy,
} from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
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
    ConfirmedCrmBookingTerms,
    'blockedException' | 'noticeSnapshot' | 'depositRefundPolicySnapshot'
  > & {
    resourceId: string | null;
    startAt: Date;
  };
  customerRestriction: 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT';
  acknowledgeBlockedCustomer?: boolean;
}

export class CreatePreparedCrmBooking {
  constructor(
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly occupancy: CrmBookingOccupancy,
    private readonly claims: BookingClaimPreparer,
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

      const { resourceId, startAt, ...terms } = facts.booking;
      const claim = await this.claims.prepare(
        scope,
        { kind: 'crm', context },
        terms.customerId,
        {
          serviceId: terms.serviceId,
          resource:
            resourceId === null
              ? { mode: 'ANY' }
              : { mode: 'SPECIFIC', resourceId },
          startAt,
        },
        { requireNoDeposit: true },
      );
      if (claim.kind === 'refused') {
        switch (claim.reason) {
          case 'inactive_service':
          case 'inactive_resource':
          case 'incompatible_resource':
          case 'not_found':
            throw new BookingSelectionError(claim.reason);
          case 'invalid_query':
            throw new BookingSelectionError('not_found');
          default:
            throw new BookingChangeError(claim.reason);
        }
      }

      return this.occupancy.execute(
        scope,
        context,
        {
          ...terms,
          blockedException: blocked,
          noticeSnapshot: claim.terms.noticeSnapshot,
          depositRefundPolicySnapshot: claim.terms.depositRefundPolicySnapshot,
        },
        claim,
      );
    });
  }
}
