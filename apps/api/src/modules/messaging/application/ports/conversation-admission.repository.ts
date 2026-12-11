// Outbound persistence port for admitted conversational mutations (AGT-02 Q3).
// Plain TypeScript only: zero NestJS or Drizzle imports.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type { ConversationAdmissionRequest } from '../../contracts/conversation-admission.js';

/** An operation ID identifies one admission of a tenant, whatever it runs. */
export interface ConversationAdmissionKey {
  readonly tenantId: string;
  readonly operationId: string;
}

export interface NewConversationAdmission extends ConversationAdmissionKey {
  readonly requesterId: string;
  readonly command: ConversationAdmissionRequest['command'];
  readonly connectionId: string;
  readonly conversationId: string;
  readonly batchId: string;
  /** Lowercase, unique and sorted. */
  readonly sourceMessageIds: readonly string[];
  readonly controlRevision: string;
  readonly inputFingerprint: string;
  /** Null only for `createHold`. */
  readonly confirmationId: string | null;
}

export interface ConversationAdmissionRecord extends NewConversationAdmission {
  readonly admissionId: string;
}

export interface ConversationAdmissionRepository {
  findByKey(
    scope: TransactionScope,
    key: ConversationAdmissionKey,
  ): Promise<ConversationAdmissionRecord | null>;

  /** True when this batch already admitted the same command and input. */
  hasIntent(
    scope: TransactionScope,
    admission: NewConversationAdmission,
  ): Promise<boolean>;

  /**
   * True only if every source ID is a stored inbound customer message of the
   * admission's tenant, connection, conversation and batch.
   */
  areBatchCustomerMessages(
    scope: TransactionScope,
    admission: NewConversationAdmission,
  ): Promise<boolean>;

  insert(
    scope: TransactionScope,
    admission: NewConversationAdmission,
  ): Promise<ConversationAdmissionRecord>;
}
