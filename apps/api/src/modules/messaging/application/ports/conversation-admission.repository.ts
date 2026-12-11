// Outbound persistence port for admitted conversational mutations (AGT-02 Q3).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export interface ConversationAdmissionKey {
  readonly tenantId: string;
  readonly requesterId: string;
  readonly command: 'createHold';
  readonly operationId: string;
}

export interface ConversationAdmissionRecord extends ConversationAdmissionKey {
  readonly connectionId: string;
  readonly conversationId: string;
  readonly batchId: string;
  /** Lowercase, unique and sorted. */
  readonly sourceMessageIds: readonly string[];
  readonly controlRevision: string;
  readonly inputFingerprint: string;
}

export interface ConversationAdmissionRepository {
  findByKey(
    scope: TransactionScope,
    key: ConversationAdmissionKey,
  ): Promise<ConversationAdmissionRecord | null>;

  /** True when this batch already admitted the same command and input. */
  hasIntent(
    scope: TransactionScope,
    record: ConversationAdmissionRecord,
  ): Promise<boolean>;

  /**
   * True only if every source ID is a stored inbound customer message of the
   * record's tenant, connection, conversation and batch.
   */
  areBatchCustomerMessages(
    scope: TransactionScope,
    record: ConversationAdmissionRecord,
  ): Promise<boolean>;

  insert(
    scope: TransactionScope,
    record: ConversationAdmissionRecord,
  ): Promise<void>;
}
