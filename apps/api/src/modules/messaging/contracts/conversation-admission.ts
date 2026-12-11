/**
 * Messaging-owned admission of one business mutation (AGT-02 Q3, INT-Q-03).
 *
 * Every field is trusted backend input. The caller selects the source messages
 * itself; message text or IDs proposed by the model are never admission input.
 * Source messages record where an intention came from. They are not proof that
 * a customer accepted terms, so commands that need persisted proof are refused.
 */
export interface ConversationAdmissionRequest {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly controlRevision: string;
  readonly batchId: string;
  /** Persisted customer messages of that batch behind this intention. */
  readonly sourceMessageIds: readonly string[];
  readonly command:
    | 'createHold'
    | 'confirmHoldWithoutDeposit'
    | 'cancelOwnBooking'
    | 'rescheduleOwnBooking';
  /** Assigned by the backend and unchanged across replay and restart. */
  readonly operationId: string;
  readonly inputFingerprint: string;
}

export type ConversationAdmissionRefusal =
  | 'proof_required'
  | 'invalid_request'
  | 'unauthorized_connection'
  | 'connection_paused'
  | 'connection_retired'
  | 'ai_disabled'
  | 'requester_not_found'
  | 'takeover_active'
  | 'control_superseded'
  | 'invalid_source_messages'
  | 'operation_id_conflict'
  /** The batch already admitted this command and input under another ID. */
  | 'intent_already_admitted';

export type ConversationAdmission =
  | {
      readonly kind: 'admitted';
      /** True when recovering a stored admission: nothing new was admitted. */
      readonly replayed: boolean;
      /** Resource scope of the connection as it is now, never as admitted. */
      readonly scope:
        | { readonly kind: 'GENERAL' }
        | {
            readonly kind: 'RESTRICTED';
            readonly resourceIds: readonly string[];
          };
    }
  | { readonly kind: 'refused'; readonly reason: ConversationAdmissionRefusal };
