import type { EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TenantContext } from '../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type { ServiceResourceCompatibilityResult } from '../../catalog/contracts/service-resource-compatibility.js';
import type { PreparedBookingClaim } from './booking-claim-preparer.js';

export const CRM_BOOKING_OCCUPANCY = Symbol('CRM_BOOKING_OCCUPANCY');

export class BookingSelectionError extends Error {
  constructor(
    readonly reason: Exclude<ServiceResourceCompatibilityResult, 'compatible'>,
  ) {
    super(`The selected service and resource cannot be booked: ${reason}`);
    this.name = 'BookingSelectionError';
  }
}

export interface ConfirmedCrmBookingTerms {
  customerId: string;
  serviceId: string;
  attendeeName?: string | null;
  attendeePhone?: string | null;
  blockedException?: boolean;
  agreedPrice: string;
  noticeSnapshot: number;
  depositRefundPolicySnapshot: EffectiveBookingPolicy['depositRefundPolicy'];
  collectionModeSnapshot:
    | 'ALL_PROFESSIONAL'
    | 'DEPOSIT_BUSINESS_REMAINDER_PROFESSIONAL'
    | 'ALL_BUSINESS';
}

export interface CrmBookingOccupancy {
  /** Writes a booking with prepared terms on the caller's guarded scope. */
  execute(
    scope: TransactionScope,
    context: TenantContext,
    input: ConfirmedCrmBookingTerms,
    claim: PreparedBookingClaim,
  ): Promise<string>;
}
