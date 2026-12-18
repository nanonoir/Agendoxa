/**
 * Messaging-owned attribution of a customer reply to a confirmation challenge
 * that was already shown (AGT-02 Q3, INT-Q-03).
 *
 * `attributed` means the complete ordered batch of persisted customer text
 * messages answers the dispatched challenge in time, by quoting it or by
 * following it with nothing else said. It does not say what the batch means:
 * the agent proposes the confirmation and Messaging only proves delivery,
 * quotes, order, expiry, tenant and terms. Neither `attributed` nor `verified`
 * is an admission nor consumes the challenge.
 */
export type ConfirmationCommand =
  'confirmHoldWithoutDeposit' | 'cancelOwnBooking' | 'rescheduleOwnBooking';

/** Taken from the backend challenge, never from a prompt or tool arguments. */
export type ConfirmationAction =
  | {
      readonly command: 'confirmHoldWithoutDeposit' | 'cancelOwnBooking';
      readonly bookingId: string;
    }
  | {
      readonly command: 'rescheduleOwnBooking';
      readonly bookingId: string;
      readonly slot: {
        readonly serviceId: string;
        readonly resource:
          | { readonly mode: 'ANY' }
          | { readonly mode: 'SPECIFIC'; readonly resourceId: string };
        readonly startAt: string;
      };
    };

/** Trusted backend input. The reply is derived from the batch, not supplied. */
export interface ConfirmationReplyRequest {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly batchId: string;
  /** Lookup key of a pending challenge. Knowing it proves nothing. */
  readonly challengeId: string;
  /** The command about to run; it must be the one the challenge asked about. */
  readonly command: ConfirmationCommand;
  /** Terms in force now, read from their owner. Omitted when not rechecked. */
  readonly currentTermsFingerprint?: string;
}

export type ConfirmationReplyRefusal =
  | 'invalid_request'
  | 'requester_not_found'
  | 'invalid_batch'
  | 'challenge_not_found'
  | 'action_mismatch'
  | 'challenge_consumed'
  | 'challenge_superseded'
  | 'challenge_changed'
  | 'challenge_expired'
  | 'challenge_not_shown'
  | 'reply_not_quoted'
  | 'reply_not_attributable'
  | 'reply_before_challenge';

export type ConfirmationReplyAttribution =
  | {
      readonly kind: 'attributed';
      readonly challengeId: string;
      /** The last message of the batch, the one that consumption records. */
      readonly replyMessageId: string;
      /** The complete batch in arrival order: all of it is the customer's reply. */
      readonly replyMessageIds: readonly string[];
      readonly action: ConfirmationAction;
      readonly termsFingerprint: string;
    }
  | { readonly kind: 'refused'; readonly reason: ConfirmationReplyRefusal };

export type ConfirmationVerificationRefusal =
  | ConfirmationReplyRefusal
  /** No longer produced: meaning is the agent's, not Messaging's. */
  | 'late_acceptance_required';

export type ConfirmationVerification =
  | {
      readonly kind: 'verified';
      readonly replyMessageId: string;
      readonly replyMessageIds: readonly string[];
      readonly termsFingerprint: string;
      readonly lateAccepted: boolean;
      /** What the customer was asked about, as stored. */
      readonly action: ConfirmationAction;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ConfirmationVerificationRefusal;
    };

export type ConfirmationVerificationRequest = ConfirmationReplyRequest & {
  /** Required when the confirmation carries a late consequence. */
  readonly lateAcceptanceId?: string;
  /** What is about to run; it must be what the customer was asked about. */
  readonly target?: ConfirmationAction;
  /** When given, it must be exactly the messages of the batch. */
  readonly sourceMessageIds?: readonly string[];
};

export interface IssueConfirmationInput {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly batchId: string;
  readonly confirmationId: string;
  readonly action: ConfirmationAction;
  /** Lowercase SHA-256 hex of the terms as asked. */
  readonly termsFingerprint: string;
  readonly expiresAt: Date;
  /** The notice must appear verbatim in the presented text. */
  readonly lateAcceptance?: {
    readonly acceptanceId: string;
    readonly notice: string;
  };
}

export interface BindConfirmationPresentationInput {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly batchId: string;
  readonly confirmationId: string;
  readonly artifactId: string;
  /** The stored reply draft, without surrounding whitespace. */
  readonly presentedText: string;
}

export interface VerifyOfferShownInput {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly currentBatchId: string;
  readonly offerBatchId: string;
  readonly artifactId: string;
}
