import type { BookingOperationCommand } from '../../modules/bookings/contracts/booking-operation-store.js';
import type { TransactionScope } from '../../platform/transactions/transaction-runner.js';

export const ADMISSION_PORT = Symbol('ADMISSION_PORT');

export interface ConversationAdmissionRequest {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterCustomerId: string;
  readonly command: BookingOperationCommand;
  /** Backend-issued stable ID. Messaging must prevent reuse by a distinct command within the tenant. */
  readonly operationId: string;
  readonly inputFingerprint: string;
  readonly controlRevision: string;
  readonly confirmation?: {
    readonly confirmationId: string;
    readonly sourceMessageIds: readonly string[];
  };
  readonly lateAcceptance?: {
    readonly lateAcceptanceId: string;
    readonly sourceMessageIds: readonly string[];
  };
}

export type ConversationAdmission =
  | { readonly kind: 'admitted'; readonly admissionId: string }
  | { readonly kind: 'already_admitted'; readonly admissionId: string }
  | {
      readonly kind: 'refused';
      readonly reason:
        | 'takeover_active'
        | 'stale_revision'
        | 'confirmation_invalid'
        | 'confirmation_stale'
        | 'requester_mismatch';
    };

/** Proposed Messaging adapter contract. Lock order is tenant, conversation, operation result, booking and occupancy. */
export interface AdmissionPort {
  admitInScope(
    scope: TransactionScope,
    input: ConversationAdmissionRequest,
  ): Promise<ConversationAdmission>;
}
