import type { HistoryLoader } from '../../modules/agent/runtime/conversation-graph.js';
import {
  budgetHistory,
  type CountHistoryTokens,
} from '../../modules/agent/runtime/history-budget.js';
import type { AgentHistoryReader } from '../../modules/messaging/index.js';
import type { TenantDirectory } from '../../modules/tenants/contracts/tenant-directory.js';
import type { TenantTimezoneReader } from '../../modules/tenants/contracts/tenant-timezone-reader.js';
import type { TransactionRunner } from '../../platform/transactions/transaction-runner.js';

export function createAgentHistoryLoader(
  transactions: TransactionRunner,
  reader: AgentHistoryReader,
  countTokens: CountHistoryTokens,
  directory: TenantDirectory,
  timezones: TenantTimezoneReader,
  now: () => Date = () => new Date(),
): HistoryLoader {
  return async (batch, signal) => {
    signal.throwIfAborted();
    const { tenantId, connectionId, conversationId, requesterId } =
      batch.context;
    const loaded = await transactions.runInTenant(tenantId, async (scope) => {
      const messages = await reader.readInScope(scope, {
        tenantId,
        connectionId,
        conversationId,
        requesterId,
        batchId: batch.batchId,
      });
      return messages
        ? { messages, timezone: await timezones.read(scope, tenantId) }
        : null;
    });
    signal.throwIfAborted();
    const messages = loaded?.messages;
    if (
      !loaded ||
      !messages ||
      batch.messageIds.some(
        (id) =>
          !messages.some(
            (message) => message.currentBatch && message.messageId === id,
          ),
      )
    )
      return { kind: 'unusable', reason: 'missing_evidence' };

    // Confirmation authority is not inferred from history; the closed mutation
    // paths will supply actual owner-verified evidence references when wired.
    const result = budgetHistory(messages, [], countTokens);
    if (result.kind !== 'ready') return result;
    const business = (await directory.findNames([tenantId])).find(
      (entry) => entry.tenantId === tenantId,
    );
    signal.throwIfAborted();
    return business
      ? {
          ...result,
          business: toAgentBusinessContext(
            business.name,
            loaded.timezone,
            now(),
          ),
        }
      : { kind: 'unusable', reason: 'missing_evidence' };
  };
}
import { toAgentBusinessContext } from '../../modules/agent/runtime/business-clock.js';
