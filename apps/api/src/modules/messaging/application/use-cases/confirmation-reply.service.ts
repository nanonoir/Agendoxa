// Confirmation reply attribution (AGT-02 Q3, INT-Q-03). Read-only, on the
// caller's tenant transaction: it takes the conversation lock that admission and
// takeover take. Anything that cannot be attributed is refused.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  ConfirmationReplyAttribution,
  ConfirmationReplyRefusal,
  ConfirmationReplyRequest,
} from '../../contracts/confirmation-reply.js';
import type {
  ConfirmationBatchMessage,
  ConfirmationChallenge,
  ConfirmationChallengeDelivery,
  ConfirmationChallengePort,
  ConfirmationEvidencePort,
} from '../ports/confirmation-reply.ports.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHOWN_STATUSES: ReadonlySet<string> = new Set([
  'ACCEPTED',
  'DELIVERED',
  'READ',
]);

function refused(
  reason: ConfirmationReplyRefusal,
): ConfirmationReplyAttribution {
  return { kind: 'refused', reason };
}

interface Owned {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
}

function sameConversation(row: Owned, expected: Owned): boolean {
  return (
    row.tenantId === expected.tenantId &&
    row.connectionId === expected.connectionId &&
    row.conversationId === expected.conversationId
  );
}

interface ShownChallenge {
  readonly dispatchId: string;
  readonly messageId: string;
  readonly providerMessageId: string;
  readonly sentAt: Date;
}

/** The identity and send time of a challenge that reached the customer. */
function shownChallenge(
  delivery: ConfirmationChallengeDelivery | null,
  challenge: ConfirmationChallenge,
): ShownChallenge | null {
  if (!delivery) return null;
  const { dispatch, message } = delivery;
  if (
    dispatch.id !== challenge.dispatchId ||
    !sameConversation(dispatch, challenge) ||
    !sameConversation(message, challenge) ||
    dispatch.messageId !== message.id ||
    dispatch.sourceKind !== 'AI_REPLY' ||
    message.direction !== 'OUTBOUND' ||
    message.authorKind !== 'AI' ||
    !SHOWN_STATUSES.has(dispatch.dispatchStatus) ||
    dispatch.deliveryContradiction ||
    !dispatch.providerMessageId ||
    dispatch.providerMessageId !== message.providerMessageId ||
    dispatch.body !== challenge.presentedText ||
    !dispatch.submittedAt
  ) {
    return null;
  }
  return {
    dispatchId: dispatch.id,
    messageId: message.id,
    providerMessageId: dispatch.providerMessageId,
    sentAt: dispatch.submittedAt,
  };
}

/**
 * WAHA quotes a message by its bare id, while the id of what we sent is
 * `true_<chat>_<id>`. Both sides always come from this same conversation.
 */
const bareId = (id: string) =>
  /^(?:true|false)_/.test(id) ? id.slice(id.lastIndexOf('_') + 1) : id;

export class ConfirmationReplyService {
  constructor(
    private readonly intake: Pick<
      MessagingIntakeRepository,
      'findConversationForUpdate' | 'findBatchById'
    >,
    private readonly evidence: ConfirmationEvidencePort,
    private readonly challenges: ConfirmationChallengePort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async attributeInScope(
    scope: TransactionScope,
    request: ConfirmationReplyRequest,
  ): Promise<ConfirmationReplyAttribution> {
    const ids = {
      tenantId: request.tenantId.toLowerCase(),
      connectionId: request.connectionId.toLowerCase(),
      conversationId: request.conversationId.toLowerCase(),
      requesterId: request.requesterId.toLowerCase(),
      batchId: request.batchId.toLowerCase(),
      challengeId: request.challengeId.toLowerCase(),
    };
    if (!Object.values(ids).every((id) => UUID.test(id))) {
      return refused('invalid_request');
    }
    const { tenantId, conversationId, requesterId, batchId, challengeId } = ids;

    const conversation = await this.intake.findConversationForUpdate(
      scope,
      tenantId,
      conversationId,
    );
    if (
      !conversation ||
      conversation.tenantId !== tenantId ||
      conversation.connectionId !== ids.connectionId ||
      conversation.customerId !== requesterId
    ) {
      return refused('requester_not_found');
    }

    const batch = await this.intake.findBatchById(scope, tenantId, batchId);
    if (!batch || !sameConversation(batch, ids)) {
      return refused('invalid_batch');
    }

    const challenge = await this.challenges.findInScope(scope, {
      tenantId,
      challengeId,
    });
    // A foreign challenge is indistinguishable from a missing one.
    if (
      !challenge ||
      challenge.challengeId !== challengeId ||
      !sameConversation(challenge, ids) ||
      challenge.requesterId !== requesterId
    ) {
      return refused('challenge_not_found');
    }
    if (challenge.action.command !== request.command) {
      return refused('action_mismatch');
    }
    if (challenge.consumed) return refused('challenge_consumed');
    if (challenge.superseded) return refused('challenge_superseded');
    // A takeover, a manual reply, a phone intervention or a handback since the
    // question ends it, even when the customer quotes it (ADR-0003).
    const askingBatch = await this.intake.findBatchById(
      scope,
      tenantId,
      challenge.batchId,
    );
    if (askingBatch?.controlRevision !== batch.controlRevision) {
      return refused('challenge_superseded');
    }
    if (
      request.currentTermsFingerprint !== undefined &&
      request.currentTermsFingerprint !== challenge.termsFingerprint
    ) {
      return refused('challenge_changed');
    }
    if (!challenge.dispatchId) return refused('challenge_not_shown');

    const shown = shownChallenge(
      await this.evidence.findDelivery(scope, {
        tenantId,
        dispatchId: challenge.dispatchId,
      }),
      challenge,
    );
    if (!shown) return refused('challenge_not_shown');

    const messages = await this.evidence.listBatchMessages(scope, {
      tenantId,
      conversationId,
      batchId,
    });
    // An incomplete read could hide a second reply to the same challenge.
    const loaded = new Set(messages.map((message) => message.id));
    if (!batch.messageIds.every((id) => loaded.has(id))) {
      return refused('invalid_batch');
    }
    // The reply is the whole batch, in arrival order; nothing is dropped.
    if (batch.messageIds.length === 0) return refused('invalid_batch');
    const members = new Set(batch.messageIds);
    const replies: readonly ConfirmationBatchMessage[] = messages
      .filter((message) => members.has(message.id))
      .sort(
        (a, b) =>
          a.receivedAt.getTime() - b.receivedAt.getTime() ||
          a.timelinessInstant.getTime() - b.timelinessInstant.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    if (replies.length !== members.size) return refused('invalid_batch');
    if (
      !replies.every(
        (reply) =>
          sameConversation(reply, ids) &&
          reply.batchId === batchId &&
          reply.direction === 'INBOUND' &&
          reply.authorKind === 'CUSTOMER' &&
          reply.providerMessageId &&
          reply.contentKind === 'TEXT' &&
          reply.body?.trim(),
      )
    ) {
      return refused('reply_not_attributable');
    }

    // A quote of anything but the challenge detaches the batch from it.
    const asked = bareId(shown.providerMessageId);
    const quotesChallenge = replies.some(
      (reply) =>
        reply.quotedProviderMessageId !== null &&
        bareId(reply.quotedProviderMessageId) === asked,
    );
    if (
      replies.some(
        (reply) =>
          reply.quotedProviderMessageId !== null &&
          bareId(reply.quotedProviderMessageId) !== asked,
      )
    ) {
      return refused('reply_not_quoted');
    }
    const unquoted = !quotesChallenge;
    const reply = replies[replies.length - 1]!;

    // Both the claimed send time and our arrival time of every message must
    // fall strictly inside the window. Comparisons are positive so an invalid
    // date is refused.
    const sentAt = shown.sentAt.getTime();
    const expiresAt = challenge.expiresAt.getTime();
    const instants = replies.flatMap((message) => [
      message.timelinessInstant.getTime(),
      message.receivedAt.getTime(),
    ]);
    if (!instants.every((instant) => instant > sentAt)) {
      return refused('reply_before_challenge');
    }
    // Server time is sampled after the locks (RES-05 confirmation matrix).
    if (
      ![...instants, this.now().getTime()].every(
        (instant) => instant < expiresAt,
      )
    ) {
      return refused('challenge_expired');
    }

    if (
      unquoted &&
      (await this.evidence.hasInterveningMessage(scope, {
        tenantId,
        conversationId,
        challengeDispatchId: shown.dispatchId,
        challengeMessageId: shown.messageId,
        challengeSentAt: shown.sentAt,
        replyMessageId: reply.id,
        replyMessageIds: replies.map((message) => message.id),
        replySentAt: new Date(
          Math.max(...replies.map((m) => m.timelinessInstant.getTime())),
        ),
        replyReceivedAt: new Date(
          Math.max(...replies.map((m) => m.receivedAt.getTime())),
        ),
      }))
    ) {
      return refused('reply_not_quoted');
    }

    return {
      kind: 'attributed',
      challengeId,
      replyMessageId: reply.id,
      replyMessageIds: replies.map((message) => message.id),
      action: challenge.action,
      termsFingerprint: challenge.termsFingerprint,
    };
  }
}
