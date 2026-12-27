// Business validity of an offer or confirmation, answered by the owners of the
// booking through `workflows/messaging` (design msg-waha "Ports and ownership").
// Messaging never reads Booking tables; it only asks, outside any transaction.

import type { ConfirmationAction } from '../../contracts/confirmation-reply.js';
import type { OfferedReplySlot } from '../../contracts/reply-validity.js';

export interface ReplyValidityRequest {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly controlRevision: string;
  readonly subject:
    | { readonly kind: 'offer'; readonly slots: readonly OfferedReplySlot[] }
    | { readonly kind: 'confirmation'; readonly action: ConfirmationAction };
}

/** A read, never an extension. A failed read throws; it is not a `false`. */
export type ReplyValidityVerifier = (
  request: ReplyValidityRequest,
) => Promise<boolean>;
