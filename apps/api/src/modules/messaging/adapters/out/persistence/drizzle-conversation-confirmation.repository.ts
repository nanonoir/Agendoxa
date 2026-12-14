// PostgreSQL / Drizzle implementation of `ConfirmationRepository` and
// `ConfirmationChallengePort`.

import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { conversationConfirmations } from '@agendoxa/database';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ConfirmationChallenge,
  ConfirmationChallengePort,
  ConfirmationConversationKey,
  ConfirmationRecord,
  ConfirmationRepository,
  NewConfirmationRecord,
} from '../../../application/ports/confirmation-reply.ports.js';
import type { ConfirmationAction } from '../../../contracts/confirmation-reply.js';

const table = conversationConfirmations;

interface Key {
  readonly tenantId: string;
  readonly confirmationId: string;
}

const byKey = (key: Key) =>
  and(
    eq(table.tenantId, key.tenantId),
    eq(table.confirmationId, key.confirmationId),
  );

function mapRecord(row: typeof table.$inferSelect): ConfirmationRecord {
  return {
    tenantId: row.tenantId,
    confirmationId: row.confirmationId,
    connectionId: row.connectionId,
    conversationId: row.conversationId,
    requesterId: row.requesterId,
    batchId: row.batchId,
    action: row.action as ConfirmationAction,
    termsFingerprint: row.termsFingerprint,
    lateAcceptanceId: row.lateAcceptanceId,
    lateNotice: row.lateNotice,
    expiresAt: row.expiresAt,
    artifactId: row.artifactId,
    presentedText: row.presentedText,
    dispatchId: row.dispatchId,
    supersededAt: row.supersededAt,
    consumedAt: row.consumedAt,
  };
}

export class DrizzleConversationConfirmationRepository
  implements ConfirmationRepository, ConfirmationChallengePort
{
  async findById(
    scope: TransactionScope,
    key: Key,
  ): Promise<ConfirmationRecord | null> {
    const [row] = await tenantTransactionOf(scope, key.tenantId)
      .select()
      .from(table)
      .where(byKey(key))
      .limit(1);
    return row ? mapRecord(row) : null;
  }

  async findInScope(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly challengeId: string },
  ): Promise<ConfirmationChallenge | null> {
    const record = await this.findById(scope, {
      tenantId: key.tenantId,
      confirmationId: key.challengeId,
    });
    if (!record) return null;
    return {
      challengeId: record.confirmationId,
      tenantId: record.tenantId,
      connectionId: record.connectionId,
      conversationId: record.conversationId,
      requesterId: record.requesterId,
      batchId: record.batchId,
      action: record.action,
      termsFingerprint: record.termsFingerprint,
      presentedText: record.presentedText,
      dispatchId: record.dispatchId,
      expiresAt: record.expiresAt,
      consumed: record.consumedAt !== null,
      superseded: record.supersededAt !== null,
      lateAcceptanceId: record.lateAcceptanceId,
    };
  }

  async isLateAcceptanceUsed(
    scope: TransactionScope,
    key: { readonly tenantId: string; readonly lateAcceptanceId: string },
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, key.tenantId)
      .select({ confirmationId: table.confirmationId })
      .from(table)
      .where(
        and(
          eq(table.tenantId, key.tenantId),
          eq(table.lateAcceptanceId, key.lateAcceptanceId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async insert(
    scope: TransactionScope,
    record: NewConfirmationRecord,
  ): Promise<void> {
    await tenantTransactionOf(scope, record.tenantId)
      .insert(table)
      .values({ ...record, command: record.action.command });
  }

  async supersedePending(
    scope: TransactionScope,
    key: ConfirmationConversationKey,
    at: Date,
  ): Promise<void> {
    await tenantTransactionOf(scope, key.tenantId)
      .update(table)
      .set({ supersededAt: at })
      .where(
        and(
          eq(table.tenantId, key.tenantId),
          eq(table.conversationId, key.conversationId),
          isNull(table.consumedAt),
          isNull(table.supersededAt),
        ),
      );
  }

  async bindPresentation(
    scope: TransactionScope,
    key: Key,
    presentation: {
      readonly artifactId: string;
      readonly presentedText: string;
    },
  ): Promise<void> {
    await tenantTransactionOf(scope, key.tenantId)
      .update(table)
      .set({
        artifactId: presentation.artifactId,
        presentedText: presentation.presentedText,
      })
      .where(and(byKey(key), isNull(table.artifactId)));
  }

  async findUndispatched(
    scope: TransactionScope,
    key: ConfirmationConversationKey & { readonly batchId: string },
  ): Promise<ConfirmationRecord | null> {
    const [row] = await tenantTransactionOf(scope, key.tenantId)
      .select()
      .from(table)
      .where(
        and(
          eq(table.tenantId, key.tenantId),
          eq(table.conversationId, key.conversationId),
          eq(table.batchId, key.batchId),
          isNull(table.supersededAt),
          isNotNull(table.artifactId),
          isNull(table.dispatchId),
        ),
      )
      .limit(1);
    return row ? mapRecord(row) : null;
  }

  async bindDispatch(
    scope: TransactionScope,
    key: Key,
    dispatchId: string,
  ): Promise<void> {
    await tenantTransactionOf(scope, key.tenantId)
      .update(table)
      .set({ dispatchId })
      .where(and(byKey(key), isNull(table.dispatchId)));
  }

  async consume(
    scope: TransactionScope,
    key: Key,
    consumption: {
      readonly operationId: string;
      readonly messageId: string;
      readonly at: Date;
    },
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, key.tenantId)
      .update(table)
      .set({
        consumedAt: consumption.at,
        consumedOperationId: consumption.operationId,
        consumedMessageId: consumption.messageId,
      })
      .where(
        and(byKey(key), isNull(table.consumedAt), isNull(table.supersededAt)),
      )
      .returning({ confirmationId: table.confirmationId });
    return rows.length === 1;
  }
}
