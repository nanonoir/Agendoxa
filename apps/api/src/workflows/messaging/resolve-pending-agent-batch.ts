import type { ConversationBatch } from '../../modules/agent/contracts/conversation-runtime.js';
import type { DurableRuntimeOptions } from '../../modules/agent/runtime/durable-conversation-runtime.js';
import type { MessagingIntakeRepository } from '../../modules/messaging/index.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';
import type { DraftTextResolver } from './conversation-orchestration.service.js';

export function resolvePendingAgentBatch(
  transactions: TransactionRunner,
  intake: MessagingIntakeRepository,
  artifacts: DraftTextResolver,
): NonNullable<DurableRuntimeOptions['resolvePendingBatch']> {
  return async ({ tenantId, conversationId, batchId }, signal) => {
    signal.throwIfAborted();
    const original = await transactions.runInTenant(tenantId, async (scope) => {
      const row = await intake.findBatchById(scope, tenantId, batchId);
      // A batch without a deadline was never claimed: nothing to resume.
      if (!row?.deadlineAt || row.conversationId !== conversationId)
        return undefined;
      const conversation = await intake.findConversationForUpdate(
        scope,
        tenantId,
        conversationId,
      );
      if (
        !conversation?.customerId ||
        conversation.connectionId !== row.connectionId
      )
        return undefined;
      const batch: ConversationBatch = {
        version: 1,
        batchId: row.id,
        messageIds: [...row.messageIds],
        deadlineAt: row.deadlineAt.toISOString(),
        context: {
          tenantId,
          connectionId: row.connectionId,
          conversationId,
          requesterId: conversation.customerId,
          sourceMessageIds: [...row.messageIds],
          controlRevision: row.controlRevision,
        },
      };
      return { batch, row };
    });
    signal.throwIfAborted();
    if (!original) return undefined;
    const { batch, row } = original;
    if (row.status !== 'COMPLETED' && row.status !== 'HANDED_OFF') return batch;
    const outcome = await artifacts.recoverOutcome(batch);
    signal.throwIfAborted();
    if (
      (row.status === 'COMPLETED' &&
        outcome?.kind === 'reply_prepared' &&
        outcome.draftId === row.draftId) ||
      (row.status === 'HANDED_OFF' &&
        outcome?.kind === 'handed_off' &&
        outcome.summaryId === row.summaryId)
    )
      return { batch, proof: 'terminal' };
    // No proof from an ID on a batch alone. The runtime can still apply its
    // documented timeout/control retirement, subject to fingerprint checks.
    return batch;
  };
}
