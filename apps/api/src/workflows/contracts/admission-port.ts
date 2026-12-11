import type { BookingOperationCommand } from '../../modules/bookings/contracts/booking-operation-store.js';
import type { TransactionScope } from '../../platform/transactions/transaction-runner.js';

export const ADMISSION_PORT = Symbol('ADMISSION_PORT');

export interface ConversationAdmissionLookup {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterCustomerId: string;
  readonly command: BookingOperationCommand;
  /** Backend-issued ID unique to the logical operation within the tenant. */
  readonly operationId: string;
  readonly inputFingerprint?: string;
}

export interface ConversationAdmissionRequest extends ConversationAdmissionLookup {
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
        | 'ai_disabled'
        | 'connection_paused'
        | 'connection_retired'
        | 'unauthorized_connection'
        | 'takeover_active'
        | 'control_superseded'
        | 'confirmation_invalid'
        | 'confirmation_stale'
        | 'requester_mismatch'
        | 'operation_id_conflict';
    };

export type ConversationAdmissionObservation =
  | { readonly kind: 'found'; readonly admissionId: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'operation_id_conflict' };

/** Lock order: tenant, conversation, operation result, booking and occupancy. */
export interface AdmissionPort {
  /** Revalidate MSG-07 controls before admitting a new operation on this scope. */
  admitInScope(
    scope: TransactionScope,
    input: ConversationAdmissionRequest,
  ): Promise<ConversationAdmission>;

  /** Read only. Match the stored scope and any supplied fingerprint. */
  findAdmissionInScope(
    scope: TransactionScope,
    input: ConversationAdmissionLookup,
  ): Promise<ConversationAdmissionObservation>;
}
