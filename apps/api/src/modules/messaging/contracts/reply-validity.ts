/**
 * What a prepared reply depends on, so it is rechecked before every send
 * (BR-AGT-12). Stored with the draft and copied to its dispatch. It is a
 * reference for revalidation, never a permission.
 */
export interface OfferedReplySlot {
  readonly serviceId: string;
  readonly resource:
    | { readonly mode: 'ANY' }
    | { readonly mode: 'SPECIFIC'; readonly resourceId: string };
  readonly startAt: string;
}

export type ReplyValidity =
  | { readonly kind: 'offer'; readonly slots: readonly OfferedReplySlot[] }
  | { readonly kind: 'confirmation'; readonly confirmationId: string };

export type ReplyPurpose =
  | 'CONVERSATIONAL'
  | 'OFFER'
  | 'CONFIRMATION'
  /** Reports an outcome: a newer message never discards or replays it. */
  | 'RESULT'
  | 'HANDOFF_CLOSING';
