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

/**
 * The requester's WhatsApp name: untrusted text for addressing, never identity.
 * `PUSH_NAME` is their own profile name ("apodo"); `ADDRESS_BOOK` is the name
 * saved on the business phone ("agendado").
 */
export interface AgentSenderDisplayName {
  readonly name: string;
  readonly source: 'ADDRESS_BOOK' | 'PUSH_NAME';
}

export interface AgentHistoryReader {
  readInScope(
    scope: TransactionScope,
    input: AgentHistoryQuery,
  ): Promise<readonly AgentHistoryMessage[] | null>;

  /**
   * The name of this conversation's sender, only when the conversation belongs
   * to the requester and its customer's data was not erased.
   */
  readSenderDisplayNameInScope(
    scope: TransactionScope,
    input: Pick<
      AgentHistoryQuery,
      'tenantId' | 'connectionId' | 'conversationId' | 'requesterId'
    >,
  ): Promise<AgentSenderDisplayName | null>;
}
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const AGENT_HISTORY_READER = Symbol('AGENT_HISTORY_READER');
