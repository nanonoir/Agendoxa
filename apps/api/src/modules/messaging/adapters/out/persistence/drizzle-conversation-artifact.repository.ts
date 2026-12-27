// PostgreSQL / Drizzle implementation of `ConversationArtifactRepository`.

import { and, eq } from 'drizzle-orm';
import { conversationArtifacts } from '@agendoxa/database';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ReplyPurpose,
  ReplyValidity,
} from '../../../contracts/reply-validity.js';
import type {
  ConversationArtifactAttempt,
  ConversationArtifactRecord,
  ConversationArtifactRepository,
  NewConversationArtifact,
} from '../../../application/ports/conversation-artifact.repository.js';

function mapArtifact(
  row: typeof conversationArtifacts.$inferSelect,
): ConversationArtifactRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    conversationId: row.conversationId,
    batchId: row.batchId,
    kind: row.kind,
    controlRevision: row.controlRevision,
    batchFingerprint: row.batchFingerprint,
    content: row.content,
    ...(row.validity ? { validity: row.validity as ReplyValidity } : {}),
    ...(row.replyPurpose
      ? { replyPurpose: row.replyPurpose as ReplyPurpose }
      : {}),
  };
}

export class DrizzleConversationArtifactRepository implements ConversationArtifactRepository {
  async insertIfAbsent(
    scope: TransactionScope,
    artifact: NewConversationArtifact,
  ): Promise<ConversationArtifactRecord> {
    await tenantTransactionOf(scope, artifact.tenantId)
      .insert(conversationArtifacts)
      .values(artifact)
      .onConflictDoNothing({
        target: [
          conversationArtifacts.tenantId,
          conversationArtifacts.conversationId,
          conversationArtifacts.batchId,
          conversationArtifacts.kind,
          conversationArtifacts.controlRevision,
        ],
      });
    const stored = (await this.listForAttempt(scope, artifact)).find(
      (row) => row.kind === artifact.kind,
    );
    if (!stored) throw new Error('Conversation artifact was not stored');
    return stored;
  }

  async listForAttempt(
    scope: TransactionScope,
    attempt: ConversationArtifactAttempt,
  ): Promise<ConversationArtifactRecord[]> {
    const rows = await tenantTransactionOf(scope, attempt.tenantId)
      .select()
      .from(conversationArtifacts)
      .where(
        and(
          eq(conversationArtifacts.tenantId, attempt.tenantId),
          eq(conversationArtifacts.conversationId, attempt.conversationId),
          eq(conversationArtifacts.batchId, attempt.batchId),
          eq(conversationArtifacts.controlRevision, attempt.controlRevision),
        ),
      );
    return rows.map(mapArtifact);
  }
}
