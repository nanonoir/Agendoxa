// PostgreSQL / Drizzle implementation of `ConversationAdmissionRepository`.

import { and, eq, inArray } from 'drizzle-orm';
import { conversationAdmissions, messages } from '@agendoxa/database';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ConversationAdmissionKey,
  ConversationAdmissionRecord,
  ConversationAdmissionRepository,
  NewConversationAdmission,
} from '../../../application/ports/conversation-admission.repository.js';

function mapAdmission(
  row: typeof conversationAdmissions.$inferSelect,
): ConversationAdmissionRecord {
  return {
    tenantId: row.tenantId,
    requesterId: row.requesterId,
    command: row.command as ConversationAdmissionRecord['command'],
    operationId: row.operationId,
    connectionId: row.connectionId,
    conversationId: row.conversationId,
    batchId: row.batchId,
    sourceMessageIds: row.sourceMessageIds,
    controlRevision: row.controlRevision,
    inputFingerprint: row.inputFingerprint,
    confirmationId: row.confirmationId,
    admissionId: row.admissionId,
  };
}

export class DrizzleConversationAdmissionRepository implements ConversationAdmissionRepository {
  async findByKey(
    scope: TransactionScope,
    key: ConversationAdmissionKey,
  ): Promise<ConversationAdmissionRecord | null> {
    const [row] = await tenantTransactionOf(scope, key.tenantId)
      .select()
      .from(conversationAdmissions)
      .where(
        and(
          eq(conversationAdmissions.tenantId, key.tenantId),
          eq(conversationAdmissions.operationId, key.operationId),
        ),
      )
      .limit(1);
    return row ? mapAdmission(row) : null;
  }

  async hasIntent(
    scope: TransactionScope,
    record: NewConversationAdmission,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, record.tenantId)
      .select({ operationId: conversationAdmissions.operationId })
      .from(conversationAdmissions)
      .where(
        and(
          eq(conversationAdmissions.tenantId, record.tenantId),
          eq(conversationAdmissions.conversationId, record.conversationId),
          eq(conversationAdmissions.batchId, record.batchId),
          eq(conversationAdmissions.command, record.command),
          eq(conversationAdmissions.inputFingerprint, record.inputFingerprint),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async areBatchCustomerMessages(
    scope: TransactionScope,
    record: NewConversationAdmission,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, record.tenantId)
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, record.tenantId),
          eq(messages.connectionId, record.connectionId),
          eq(messages.conversationId, record.conversationId),
          eq(messages.batchId, record.batchId),
          eq(messages.direction, 'INBOUND'),
          eq(messages.authorKind, 'CUSTOMER'),
          inArray(messages.id, [...record.sourceMessageIds]),
        ),
      );
    return rows.length === record.sourceMessageIds.length;
  }

  async insert(
    scope: TransactionScope,
    record: NewConversationAdmission,
  ): Promise<ConversationAdmissionRecord> {
    const [row] = await tenantTransactionOf(scope, record.tenantId)
      .insert(conversationAdmissions)
      .values({
        ...record,
        sourceMessageIds: [...record.sourceMessageIds],
      })
      .returning();
    return mapAdmission(row!);
  }
}
