// PostgreSQL implementation of `ReplyQueueRepository` (design msg-waha §B).

import {
  channelConnections,
  connectionPacing,
  connectionReplyActivity,
  connectionReplyContacts,
  conversationAdmissions,
  conversationBatches,
  conversationConfirmations,
  conversationReplyWaits,
  conversations,
  messages,
  outboundDispatches,
  type DatabaseConnection,
} from '@agendoxa/database';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  min,
  sql,
} from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { ConfirmationAction } from '../../../contracts/confirmation-reply.js';
import type {
  PacingContact,
  PacingStart,
} from '../../../application/ports/reply-pacing-policy.port.js';
import type {
  ConnectionRef,
  DueDispatch,
  PacingRecord,
  QueueConnectionState,
  QueuedReply,
  ReplyQueueRepository,
  ReplySendActivity,
  ReplyWaitRecord,
} from '../../../application/ports/reply-queue.repository.js';

export class DrizzleReplyQueueRepository implements ReplyQueueRepository {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async upsertWait(
    scope: TransactionScope,
    input: Parameters<ReplyQueueRepository['upsertWait']>[1],
  ): Promise<void> {
    await tenantTransactionOf(scope, input.tenantId)
      .insert(conversationReplyWaits)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        conversationId: input.conversationId,
        queuedAt: input.queuedAt,
        inboundGeneration: input.inboundGeneration,
        controlRevision: input.controlRevision,
        quietUntil: input.quietUntil,
        regenerationPriority: input.regeneration ?? false,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          conversationReplyWaits.tenantId,
          conversationReplyWaits.connectionId,
          conversationReplyWaits.conversationId,
        ],
        set: {
          queuedAt: sql`LEAST(${conversationReplyWaits.queuedAt}, EXCLUDED.queued_at)`,
          inboundGeneration: input.inboundGeneration,
          controlRevision: input.controlRevision,
          quietUntil: input.quietUntil,
          regenerationPriority: sql`${conversationReplyWaits.regenerationPriority} OR EXCLUDED.regeneration_priority`,
          updatedAt: input.now,
        },
      });
  }

  async findWaitForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    conversationId: string,
  ): Promise<ReplyWaitRecord | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(conversationReplyWaits)
      .where(
        and(
          eq(conversationReplyWaits.tenantId, tenantId),
          eq(conversationReplyWaits.connectionId, connectionId),
          eq(conversationReplyWaits.conversationId, conversationId),
        ),
      )
      .for('update');
    return row ?? null;
  }

  async deleteWait(
    scope: TransactionScope,
    tenantId: string,
    waitId: string,
  ): Promise<void> {
    await tenantTransactionOf(scope, tenantId)
      .delete(conversationReplyWaits)
      .where(
        and(
          eq(conversationReplyWaits.tenantId, tenantId),
          eq(conversationReplyWaits.id, waitId),
        ),
      );
  }

  async hasWaits(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, ref.tenantId)
      .select({ id: conversationReplyWaits.id })
      .from(conversationReplyWaits)
      .where(
        and(
          eq(conversationReplyWaits.tenantId, ref.tenantId),
          eq(conversationReplyWaits.connectionId, ref.connectionId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async listQueued(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<QueuedReply[]> {
    const rows = await tenantTransactionOf(scope, ref.tenantId)
      .select({
        id: conversationReplyWaits.id,
        conversationId: conversationReplyWaits.conversationId,
        externalIdentityId: conversations.externalIdentityId,
        customerId: conversations.customerId,
        queuedAt: conversationReplyWaits.queuedAt,
        quietUntil: conversationReplyWaits.quietUntil,
        urgentUntil: conversationReplyWaits.urgentUntil,
        regeneration: conversationReplyWaits.regenerationPriority,
        knownIdentity: connectionReplyContacts.externalIdentityId,
        suspended: conversations.ambiguitySuspended,
      })
      .from(conversationReplyWaits)
      .innerJoin(
        conversations,
        and(
          eq(conversations.tenantId, conversationReplyWaits.tenantId),
          eq(conversations.id, conversationReplyWaits.conversationId),
        ),
      )
      .leftJoin(
        connectionReplyContacts,
        and(
          eq(connectionReplyContacts.tenantId, conversations.tenantId),
          eq(connectionReplyContacts.connectionId, conversations.connectionId),
          eq(
            connectionReplyContacts.externalIdentityId,
            conversations.externalIdentityId,
          ),
        ),
      )
      .where(
        and(
          eq(conversationReplyWaits.tenantId, ref.tenantId),
          eq(conversationReplyWaits.connectionId, ref.connectionId),
          // Busy: a run in progress, a turn already admitted or an automatic
          // reply still to be sent.
          isNull(conversations.activeBatchId),
          sql`NOT EXISTS (
            SELECT 1 FROM conversation_batches b
            WHERE b.tenant_id = ${conversations.tenantId}
              AND b.conversation_id = ${conversations.id}
              AND b.status = 'READY'
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM outbound_dispatches d
            WHERE d.tenant_id = ${conversations.tenantId}
              AND d.conversation_id = ${conversations.id}
              AND d.source_kind = 'AI_REPLY'
              AND d.dispatch_status = 'PENDING_SEND'
          )`,
          // A newer message whose grouping has not run yet: not quiet.
          eq(
            conversationReplyWaits.inboundGeneration,
            conversations.inboundGeneration,
          ),
        ),
      )
      .orderBy(
        asc(conversationReplyWaits.queuedAt),
        asc(conversationReplyWaits.id),
      );
    return rows.map(({ knownIdentity, ...row }) => ({
      ...row,
      known: knownIdentity !== null,
    }));
  }

  async setUrgency(
    scope: TransactionScope,
    ref: ConnectionRef,
    hints: ReadonlyMap<string, Date | null>,
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, ref.tenantId);
    for (const [conversationId, urgentUntil] of hints) {
      await tx
        .update(conversationReplyWaits)
        .set({ urgentUntil })
        .where(
          and(
            eq(conversationReplyWaits.tenantId, ref.tenantId),
            eq(conversationReplyWaits.connectionId, ref.connectionId),
            eq(conversationReplyWaits.conversationId, conversationId),
          ),
        );
    }
  }

  async listPendingConfirmationExpiries(
    scope: TransactionScope,
    tenantId: string,
    conversationIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, Date>> {
    if (conversationIds.length === 0) return new Map();
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({
        conversationId: conversationConfirmations.conversationId,
        expiresAt: min(conversationConfirmations.expiresAt),
      })
      .from(conversationConfirmations)
      .where(
        and(
          eq(conversationConfirmations.tenantId, tenantId),
          inArray(conversationConfirmations.conversationId, [
            ...conversationIds,
          ]),
          sql`${conversationConfirmations.dispatchId} IS NOT NULL`,
          isNull(conversationConfirmations.consumedAt),
          isNull(conversationConfirmations.supersededAt),
          gt(conversationConfirmations.expiresAt, now),
        ),
      )
      .groupBy(conversationConfirmations.conversationId);
    return new Map(
      rows.flatMap((row) =>
        row.expiresAt
          ? [[row.conversationId, new Date(row.expiresAt)] as const]
          : [],
      ),
    );
  }

  async readConnectionState(
    scope: TransactionScope,
    ref: ConnectionRef,
    lock?: 'share',
  ): Promise<QueueConnectionState | null> {
    const query = tenantTransactionOf(scope, ref.tenantId)
      .select({
        lifecycle: channelConnections.lifecycle,
        status: channelConnections.connectionStatus,
        aiEnabled: channelConnections.aiEnabled,
        restrictedAt: channelConnections.restrictedAt,
        newContactsCapped: channelConnections.newContactsCapped,
        slowStartUntil: channelConnections.slowStartUntil,
      })
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.tenantId, ref.tenantId),
          eq(channelConnections.id, ref.connectionId),
        ),
      );
    const [row] = await (lock ? query.for(lock) : query);
    if (!row) return null;
    const { restrictedAt, ...rest } = row;
    return { ...rest, restricted: restrictedAt !== null };
  }

  async lockPacing(
    scope: TransactionScope,
    ref: ConnectionRef,
    now: Date,
  ): Promise<PacingRecord> {
    const tx = tenantTransactionOf(scope, ref.tenantId);
    await tx
      .insert(connectionPacing)
      .values({
        tenantId: ref.tenantId,
        connectionId: ref.connectionId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(connectionPacing)
      .where(
        and(
          eq(connectionPacing.tenantId, ref.tenantId),
          eq(connectionPacing.connectionId, ref.connectionId),
        ),
      )
      .for('update');
    if (!row) throw new Error('Could not persist connection pacing');
    return row;
  }

  async readPacing(
    scope: TransactionScope,
    ref: ConnectionRef,
  ): Promise<PacingRecord | null> {
    const [row] = await tenantTransactionOf(scope, ref.tenantId)
      .select()
      .from(connectionPacing)
      .where(
        and(
          eq(connectionPacing.tenantId, ref.tenantId),
          eq(connectionPacing.connectionId, ref.connectionId),
        ),
      );
    return row ?? null;
  }

  async updatePacing(
    scope: TransactionScope,
    ref: ConnectionRef,
    patch: Parameters<ReplyQueueRepository['updatePacing']>[2],
  ): Promise<void> {
    const { now, ...values } = patch;
    await tenantTransactionOf(scope, ref.tenantId)
      .update(connectionPacing)
      .set({ ...values, updatedAt: now })
      .where(
        and(
          eq(connectionPacing.tenantId, ref.tenantId),
          eq(connectionPacing.connectionId, ref.connectionId),
        ),
      );
  }

  async listStarts(
    scope: TransactionScope,
    ref: ConnectionRef,
    since: Date,
  ): Promise<PacingStart[]> {
    return tenantTransactionOf(scope, ref.tenantId)
      .select({
        externalIdentityId: connectionReplyActivity.externalIdentityId,
        occurredAt: connectionReplyActivity.occurredAt,
        firstContact: connectionReplyActivity.firstContact,
        immediate: connectionReplyActivity.immediate,
        gapMs: connectionReplyActivity.gapMs,
      })
      .from(connectionReplyActivity)
      .where(
        and(
          eq(connectionReplyActivity.tenantId, ref.tenantId),
          eq(connectionReplyActivity.connectionId, ref.connectionId),
          eq(connectionReplyActivity.kind, 'ADMISSION'),
          gt(connectionReplyActivity.occurredAt, since),
        ),
      )
      .orderBy(
        asc(connectionReplyActivity.occurredAt),
        // Same instant: the spaced start is the latest one.
        sql`${connectionReplyActivity.immediate} DESC`,
      );
  }

  async recordAdmission(
    scope: TransactionScope,
    input: Parameters<ReplyQueueRepository['recordAdmission']>[1],
  ): Promise<void> {
    await tenantTransactionOf(scope, input.tenantId)
      .insert(connectionReplyActivity)
      .values({ ...input, kind: 'ADMISSION' });
  }

  async deleteAdmission(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<{ readonly queuedAt: Date | null } | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .delete(connectionReplyActivity)
      .where(
        and(
          eq(connectionReplyActivity.tenantId, tenantId),
          eq(connectionReplyActivity.batchId, batchId),
          eq(connectionReplyActivity.kind, 'ADMISSION'),
        ),
      )
      .returning({ queuedAt: connectionReplyActivity.queuedAt });
    return row ?? null;
  }

  async findTurnQueuedAt(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<Date | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select({
        queuedAt: connectionReplyActivity.queuedAt,
        createdAt: conversationBatches.createdAt,
      })
      .from(conversationBatches)
      .leftJoin(
        connectionReplyActivity,
        and(
          eq(connectionReplyActivity.tenantId, conversationBatches.tenantId),
          eq(connectionReplyActivity.batchId, conversationBatches.id),
          eq(connectionReplyActivity.kind, 'ADMISSION'),
        ),
      )
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.id, batchId),
        ),
      );
    return row ? (row.queuedAt ?? row.createdAt) : null;
  }

  async reopenBatchMessages(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .update(messages)
      .set({ batchId: null })
      .where(
        and(
          eq(messages.tenantId, tenantId),
          eq(messages.batchId, batchId),
          eq(messages.eligibleForAi, true),
        ),
      )
      .returning({ id: messages.id });
    return rows.length > 0;
  }

  async hasAdmittedCommand(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({ command: conversationAdmissions.command })
      .from(conversationAdmissions)
      .where(
        and(
          eq(conversationAdmissions.tenantId, tenantId),
          eq(conversationAdmissions.batchId, batchId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async countSuppressedReplies(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    reasons: readonly string[],
  ): Promise<number> {
    return tenantTransactionOf(scope, tenantId).$count(
      outboundDispatches,
      and(
        eq(outboundDispatches.tenantId, tenantId),
        eq(outboundDispatches.conversationId, conversationId),
        eq(outboundDispatches.sourceKind, 'AI_REPLY'),
        eq(outboundDispatches.dispatchStatus, 'SUPPRESSED'),
        inArray(outboundDispatches.suppressionReason, [...reasons]),
        sql`${outboundDispatches.createdAt} >= COALESCE((
          SELECT max(m.received_at) FROM messages m
          WHERE m.tenant_id = ${tenantId}
            AND m.conversation_id = ${conversationId}
            AND m.direction = 'INBOUND'
            AND m.author_kind = 'CUSTOMER'
        ), '-infinity')`,
      ),
    );
  }

  async flagLastSuppressedReply(
    scope: TransactionScope,
    input: Parameters<ReplyQueueRepository['flagLastSuppressedReply']>[1],
    reasons: readonly string[],
    now: Date,
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    const [last] = await tx
      .select({ id: outboundDispatches.id })
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, input.tenantId),
          eq(outboundDispatches.conversationId, input.conversationId),
          eq(outboundDispatches.sourceKind, 'AI_REPLY'),
        ),
      )
      .orderBy(desc(outboundDispatches.createdAt), desc(outboundDispatches.id))
      .limit(1);
    if (!last) return;
    await tx
      .update(outboundDispatches)
      .set({ needsAttention: true, updatedAt: now })
      .where(
        and(
          eq(outboundDispatches.tenantId, input.tenantId),
          eq(outboundDispatches.id, last.id),
          eq(outboundDispatches.dispatchStatus, 'SUPPRESSED'),
          inArray(outboundDispatches.suppressionReason, [...reasons]),
          eq(outboundDispatches.authorizationRevision, input.controlRevision),
        ),
      );
  }

  async dissolveBatch(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, tenantId);
    await tx
      .update(messages)
      .set({ batchId: null })
      .where(
        and(eq(messages.tenantId, tenantId), eq(messages.batchId, batchId)),
      );
    await tx
      .delete(conversationBatches)
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.id, batchId),
          isNull(conversationBatches.startedAt),
        ),
      );
  }

  async listFirstContactSends(
    scope: TransactionScope,
    ref: ConnectionRef,
    since: Date,
  ): Promise<PacingContact[]> {
    return tenantTransactionOf(scope, ref.tenantId)
      .select({
        externalIdentityId: connectionReplyActivity.externalIdentityId,
        occurredAt: connectionReplyActivity.occurredAt,
      })
      .from(connectionReplyActivity)
      .where(
        and(
          eq(connectionReplyActivity.tenantId, ref.tenantId),
          eq(connectionReplyActivity.connectionId, ref.connectionId),
          inArray(connectionReplyActivity.kind, ['SUBMISSION', 'NATIVE']),
          eq(connectionReplyActivity.firstContact, true),
          sql`${connectionReplyActivity.outcome} IS DISTINCT FROM 'REJECTED'`,
          gt(connectionReplyActivity.occurredAt, since),
        ),
      );
  }

  async recordSend(
    scope: TransactionScope,
    input: ReplySendActivity,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, input.tenantId)
      .insert(connectionReplyActivity)
      .values(input)
      .onConflictDoNothing()
      .returning({ id: connectionReplyActivity.id });
    return rows.length > 0;
  }

  async markSendRejected(
    scope: TransactionScope,
    tenantId: string,
    attemptId: string,
  ): Promise<void> {
    await tenantTransactionOf(scope, tenantId)
      .update(connectionReplyActivity)
      .set({ outcome: 'REJECTED' })
      .where(
        and(
          eq(connectionReplyActivity.tenantId, tenantId),
          eq(connectionReplyActivity.attemptId, attemptId),
          eq(connectionReplyActivity.kind, 'SUBMISSION'),
        ),
      );
  }

  async listRecentReplyBodies(
    scope: TransactionScope,
    ref: ConnectionRef,
    since: Date,
    limit: number,
  ): Promise<string[]> {
    const tx = tenantTransactionOf(scope, ref.tenantId);
    const newest = (
      statuses: ReadonlyArray<'SUBMITTING' | 'ACCEPTED' | 'DELIVERED' | 'READ'>,
    ) =>
      tx
        .select({
          body: outboundDispatches.body,
          submittedAt: outboundDispatches.submittedAt,
        })
        .from(outboundDispatches)
        .where(
          and(
            eq(outboundDispatches.tenantId, ref.tenantId),
            eq(outboundDispatches.connectionId, ref.connectionId),
            eq(outboundDispatches.sourceKind, 'AI_REPLY'),
            inArray(outboundDispatches.dispatchStatus, [...statuses]),
            gt(outboundDispatches.submittedAt, since),
          ),
        )
        .orderBy(desc(outboundDispatches.submittedAt))
        .limit(limit);
    // Apart, so that each part uses its own index. One statement, so that a
    // reply accepted meanwhile is neither missed nor counted twice.
    const recent = unionAll(
      newest(['ACCEPTED', 'DELIVERED', 'READ']),
      newest(['SUBMITTING']),
    ).as('recent');
    const rows = await tx
      .select({ body: recent.body })
      .from(recent)
      .orderBy(desc(recent.submittedAt))
      .limit(limit);
    return rows.map((row) => row.body);
  }

  async recordSimilarityCheck(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
    check: { readonly checkedAt: Date; readonly extraDelayMs: number },
  ): Promise<void> {
    await tenantTransactionOf(scope, tenantId)
      .update(outboundDispatches)
      .set({
        similarityCheckedAt: check.checkedAt,
        extraDelayMs: check.extraDelayMs,
      })
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.id, dispatchId),
        ),
      );
  }

  async findLiveConfirmation(
    scope: TransactionScope,
    tenantId: string,
    confirmationId: string,
    now: Date,
  ) {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select({ action: conversationConfirmations.action })
      .from(conversationConfirmations)
      .where(
        and(
          eq(conversationConfirmations.tenantId, tenantId),
          eq(conversationConfirmations.confirmationId, confirmationId),
          isNull(conversationConfirmations.consumedAt),
          isNull(conversationConfirmations.supersededAt),
          gt(conversationConfirmations.expiresAt, now),
        ),
      );
    return row ? { action: row.action as ConfirmationAction } : null;
  }

  async listDueDispatches(before: Date, limit = 50): Promise<DueDispatch[]> {
    return this.db
      .select({
        tenantId: outboundDispatches.tenantId,
        dispatchId: outboundDispatches.id,
      })
      .from(outboundDispatches)
      .innerJoin(
        channelConnections,
        and(
          eq(channelConnections.tenantId, outboundDispatches.tenantId),
          eq(channelConnections.id, outboundDispatches.connectionId),
        ),
      )
      .where(
        and(
          eq(outboundDispatches.dispatchStatus, 'PENDING_SEND'),
          eq(outboundDispatches.sourceKind, 'AI_REPLY'),
          sql`COALESCE(${outboundDispatches.notBefore}, ${outboundDispatches.createdAt}) <= ${before.toISOString()}::timestamptz`,
          lte(outboundDispatches.updatedAt, before),
          // A paused or retired number is claimed too, to suppress the reply.
          sql`(${channelConnections.lifecycle} <> 'ACTIVE' OR (${channelConnections.restrictedAt} IS NULL AND ${channelConnections.connectionStatus} = 'CONNECTED'))`,
          // A first contact held by a provider cap waits for the cap to clear.
          sql`(${channelConnections.lifecycle} <> 'ACTIVE' OR NOT ${channelConnections.newContactsCapped} OR EXISTS (
            SELECT 1 FROM connection_reply_contacts r
            JOIN conversations c ON c.tenant_id = r.tenant_id
              AND c.connection_id = r.connection_id
              AND c.external_identity_id = r.external_identity_id
            WHERE c.tenant_id = ${outboundDispatches.tenantId}
              AND c.id = ${outboundDispatches.conversationId}
          ))`,
        ),
      )
      .orderBy(asc(outboundDispatches.createdAt))
      .limit(limit);
  }

  async listStalledQueues(
    overdueBefore: Date,
    limit = 100,
  ): Promise<ConnectionRef[]> {
    return this.db
      .selectDistinct({
        tenantId: conversationReplyWaits.tenantId,
        connectionId: conversationReplyWaits.connectionId,
      })
      .from(conversationReplyWaits)
      .leftJoin(
        connectionPacing,
        and(
          eq(connectionPacing.tenantId, conversationReplyWaits.tenantId),
          eq(
            connectionPacing.connectionId,
            conversationReplyWaits.connectionId,
          ),
        ),
      )
      .where(
        sql`${connectionPacing.wakeDueAt} IS NULL OR ${connectionPacing.wakeDueAt} < ${overdueBefore.toISOString()}::timestamptz`,
      )
      .limit(limit);
  }

  async listUnclaimedReadyBatches(
    updatedBefore: Date,
    limit = 50,
  ): Promise<
    ReadonlyArray<{ readonly tenantId: string; readonly batchId: string }>
  > {
    return this.db
      .select({
        tenantId: conversationBatches.tenantId,
        batchId: conversationBatches.id,
      })
      .from(conversationBatches)
      .innerJoin(
        conversations,
        and(
          eq(conversations.tenantId, conversationBatches.tenantId),
          eq(conversations.id, conversationBatches.conversationId),
        ),
      )
      .innerJoin(
        channelConnections,
        and(
          eq(channelConnections.tenantId, conversationBatches.tenantId),
          eq(channelConnections.id, conversationBatches.connectionId),
        ),
      )
      .where(
        and(
          eq(conversationBatches.status, 'READY'),
          sql`${conversationBatches.updatedAt} <= ${updatedBefore.toISOString()}::timestamptz`,
          isNull(conversations.activeBatchId),
          // A restricted number only gives back turns it never started.
          sql`(${channelConnections.restrictedAt} IS NULL OR (${conversationBatches.admissionId} IS NOT NULL AND ${conversationBatches.startedAt} IS NULL))`,
        ),
      )
      .orderBy(asc(conversationBatches.updatedAt))
      .limit(limit);
  }
}
