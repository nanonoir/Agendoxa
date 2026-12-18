// PostgreSQL / Drizzle implementation of `ConfirmationEvidencePort`.

import { and, eq, gte, isNull, lte, ne, notInArray, or } from 'drizzle-orm';
import { messages, outboundDispatches } from '@agendoxa/database';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ConfirmationBatchMessage,
  ConfirmationChallengeDelivery,
  ConfirmationEvidencePort,
} from '../../../application/ports/confirmation-reply.ports.js';

type BatchKey = Parameters<ConfirmationEvidencePort['listBatchMessages']>[1];
type InterveningKey = Parameters<
  ConfirmationEvidencePort['hasInterveningMessage']
>[1];

const dispatchColumns = {
  id: outboundDispatches.id,
  tenantId: outboundDispatches.tenantId,
  connectionId: outboundDispatches.connectionId,
  conversationId: outboundDispatches.conversationId,
  messageId: outboundDispatches.messageId,
  sourceKind: outboundDispatches.sourceKind,
  body: outboundDispatches.body,
  dispatchStatus: outboundDispatches.dispatchStatus,
  deliveryContradiction: outboundDispatches.deliveryContradiction,
  providerMessageId: outboundDispatches.providerMessageId,
  submittedAt: outboundDispatches.submittedAt,
};

export class DrizzleConfirmationEvidence implements ConfirmationEvidencePort {
  async listBatchMessages(
    scope: TransactionScope,
    key: BatchKey,
  ): Promise<readonly ConfirmationBatchMessage[]> {
    return tenantTransactionOf(scope, key.tenantId)
      .select({
        id: messages.id,
        tenantId: messages.tenantId,
        connectionId: messages.connectionId,
        conversationId: messages.conversationId,
        batchId: messages.batchId,
        direction: messages.direction,
        authorKind: messages.authorKind,
        providerMessageId: messages.providerMessageId,
        quotedProviderMessageId: messages.quotedProviderMessageId,
        contentKind: messages.contentKind,
        body: messages.body,
        receivedAt: messages.receivedAt,
        timelinessInstant: messages.timelinessInstant,
      })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, key.tenantId),
          eq(messages.conversationId, key.conversationId),
          eq(messages.batchId, key.batchId),
        ),
      );
  }

  async findDelivery(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly dispatchId: string },
  ): Promise<ConfirmationChallengeDelivery | null> {
    const [row] = await tenantTransactionOf(scope, key.tenantId)
      .select({
        dispatch: dispatchColumns,
        message: {
          id: messages.id,
          tenantId: messages.tenantId,
          connectionId: messages.connectionId,
          conversationId: messages.conversationId,
          direction: messages.direction,
          authorKind: messages.authorKind,
          providerMessageId: messages.providerMessageId,
        },
      })
      .from(outboundDispatches)
      .innerJoin(
        messages,
        and(
          eq(messages.tenantId, outboundDispatches.tenantId),
          eq(messages.id, outboundDispatches.messageId),
        ),
      )
      .where(
        and(
          eq(outboundDispatches.tenantId, key.tenantId),
          eq(outboundDispatches.id, key.dispatchId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async hasInterveningMessage(
    scope: TransactionScope,
    key: InterveningKey,
  ): Promise<boolean> {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const said = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, key.tenantId),
          eq(messages.conversationId, key.conversationId),
          notInArray(messages.id, [
            key.challengeMessageId,
            key.replyMessageId,
            ...(key.replyMessageIds ?? []),
          ]),
          or(
            gte(messages.occurredAt, key.challengeSentAt),
            gte(messages.receivedAt, key.challengeSentAt),
          ),
          or(
            lte(messages.occurredAt, key.replySentAt),
            lte(messages.receivedAt, key.replyReceivedAt),
          ),
        ),
      )
      .limit(1);
    if (said.length > 0) return true;

    // A send in flight or of unknown outcome has no message row yet.
    const sent = await tx
      .select({ id: outboundDispatches.id })
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, key.tenantId),
          eq(outboundDispatches.conversationId, key.conversationId),
          ne(outboundDispatches.id, key.challengeDispatchId),
          isNull(outboundDispatches.messageId),
          notInArray(outboundDispatches.dispatchStatus, [
            'SUPPRESSED',
            'REJECTED',
            'FAILED_DEFINITIVE',
          ]),
          gte(outboundDispatches.submittedAt, key.challengeSentAt),
          lte(outboundDispatches.submittedAt, key.replyReceivedAt),
        ),
      )
      .limit(1);
    return sent.length > 0;
  }

  async listBatchReplyDispatches(scope: TransactionScope, key: BatchKey) {
    return tenantTransactionOf(scope, key.tenantId)
      .select(dispatchColumns)
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, key.tenantId),
          eq(outboundDispatches.conversationId, key.conversationId),
          eq(outboundDispatches.batchId, key.batchId),
          eq(outboundDispatches.sourceKind, 'AI_REPLY'),
        ),
      );
  }
}
