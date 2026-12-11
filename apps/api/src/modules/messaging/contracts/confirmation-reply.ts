/**
 * Messaging-owned attribution of a customer reply to a confirmation challenge
 * that was already shown (AGT-02 Q3, INT-Q-03).
 *
 * `attributed` means one persisted customer message of the batch explicitly
 * quotes the dispatched challenge in time. It does not say what the message
 * means: the model interprets that text and cannot accredit it. It is not an
 * admission, does not consume the challenge and is not a late acceptance, so no
 * mutation may rely on it alone.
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
}

export type ConfirmationReplyRefusal =
  | 'invalid_request'
  | 'requester_not_found'
  | 'invalid_batch'
  | 'challenge_not_found'
  | 'action_mismatch'
  | 'challenge_consumed'
  | 'challenge_changed'
  | 'challenge_expired'
  | 'challenge_not_shown'
  | 'reply_not_quoted'
  | 'ambiguous_reply'
  | 'reply_not_attributable'
  | 'reply_before_challenge';

export type ConfirmationReplyAttribution =
  | {
      readonly kind: 'attributed';
      readonly challengeId: string;
      /** The only message whose interpretation may count for this challenge. */
      readonly replyMessageId: string;
      readonly action: ConfirmationAction;
      readonly termsFingerprint: string;
    }
  | { readonly kind: 'refused'; readonly reason: ConfirmationReplyRefusal };
