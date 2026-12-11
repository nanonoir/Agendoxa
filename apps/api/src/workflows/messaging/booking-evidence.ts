// Booking commands run only on evidence Messaging persisted: the offer was shown
// before this batch, or the reply accepts exactly what was asked.

import type { BookingEvidence } from '../../modules/agent/runtime/conversation-graph.js';
import type {
  ConfirmationAction,
  ConfirmationVerificationRefusal,
  ConversationConfirmationService,
} from '../../modules/messaging/index.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';

/** The customer answered, but not with an acceptance that can be attributed. */
const UNCLEAR: ReadonlySet<ConfirmationVerificationRefusal> = new Set([
  'reply_not_affirmative',
  'reply_not_quoted',
  'ambiguous_reply',
  'reply_not_attributable',
  'reply_before_challenge',
]);

export function createBookingEvidence(
  transactions: TransactionRunner,
  confirmations: Pick<
    ConversationConfirmationService,
    'verifyReplyInScope' | 'verifyOfferShownInScope'
  >,
): BookingEvidence {
  return async ({ batchId, context }, action) => {
    const { tenantId, connectionId, conversationId, requesterId } = context;
    const ids = { tenantId, connectionId, conversationId, requesterId };
    if (action.kind === 'selection')
      return transactions.runInTenant(tenantId, (scope) =>
        confirmations.verifyOfferShownInScope(scope, {
          ...ids,
          currentBatchId: batchId,
          offerBatchId: action.offer.batchId,
          artifactId: action.offer.artifactId,
        }),
      );

    const asked =
      action.kind === 'confirmation'
        ? { confirmationId: action.hold.confirmationId, lateAcceptanceId: null }
        : action.change;
    const target: ConfirmationAction =
      action.kind === 'confirmation'
        ? {
            command: 'confirmHoldWithoutDeposit',
            bookingId: action.hold.bookingId,
          }
        : action.change.action.kind === 'CANCEL'
          ? {
              command: 'cancelOwnBooking',
              bookingId: action.change.action.bookingId,
            }
          : {
              command: 'rescheduleOwnBooking',
              bookingId: action.change.action.bookingId,
              slot: action.change.action.slot,
            };
    const proof = await transactions.runInTenant(tenantId, (scope) =>
      confirmations.verifyReplyInScope(scope, {
        ...ids,
        batchId,
        challengeId: asked.confirmationId,
        command: target.command,
        target,
        ...(asked.lateAcceptanceId
          ? { lateAcceptanceId: asked.lateAcceptanceId }
          : {}),
      }),
    );
    if (proof.kind === 'verified') return true;
    if (proof.reason === 'challenge_expired') return 'expired';
    return UNCLEAR.has(proof.reason) ? 'unclear' : false;
  };
}
