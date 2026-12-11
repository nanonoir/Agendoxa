/** Internal, owner-scoped read. The first successful read pins the batch projection. */
export interface AgentHistoryQuery {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly conversationId: string;
  readonly requesterId: string;
  readonly batchId: string;
}

/** No provider identities, media or personnel IDs. */
export interface AgentHistoryMessage {
  readonly messageId: string;
  readonly author: 'CUSTOMER' | 'HUMAN' | 'AI';
  readonly text: string | null;
  readonly currentBatch: boolean;
}

export interface AgentHistoryReader {
  readInScope(
    scope: TransactionScope,
    input: AgentHistoryQuery,
  ): Promise<readonly AgentHistoryMessage[] | null>;
}
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const AGENT_HISTORY_READER = Symbol('AGENT_HISTORY_READER');
