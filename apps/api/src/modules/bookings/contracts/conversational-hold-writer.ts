import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type { ConfirmedCrmBookingTerms } from './crm-booking-occupancy.js';

export const CONVERSATIONAL_HOLD_WRITER = Symbol('CONVERSATIONAL_HOLD_WRITER');

export interface ConversationalHoldWriter {
  insertHold(
    scope: TransactionScope,
    input: Pick<
      ConfirmedCrmBookingTerms,
      | 'customerId'
      | 'serviceId'
      | 'attendeeName'
      | 'agreedPrice'
      | 'noticeSnapshot'
      | 'depositRefundPolicySnapshot'
      | 'collectionModeSnapshot'
    > & {
      tenantId: string;
      acquiredAt: Date;
      holdExpiresAt: Date;
      holdReleaseDueAt: Date;
    },
  ): Promise<string>;
  appendHoldCreated(
    scope: TransactionScope,
    input: { tenantId: string; bookingId: string; occurredAt: Date },
  ): Promise<void>;
}
