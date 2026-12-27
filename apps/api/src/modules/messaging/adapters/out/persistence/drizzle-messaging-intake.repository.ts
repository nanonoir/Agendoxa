// PostgreSQL 18 / Drizzle implementation of `MessagingIntakeRepository`
// (MSG-05/07, ADR-0002, ADR-0003, CON-03 §§3–5).

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  sql,
} from 'drizzle-orm';
import {
  channelConnections,
  connectionReplyContacts,
  conversationBatches,
  conversationReplyWaits,
  conversations,
  messages,
  outboundDispatches,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { HandoffPresetMinutes } from '@agendoxa/shared';
import type {
  ReplyPurpose,
  ReplyValidity,
} from '../../../contracts/reply-validity.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ClaimDispatchResult,
  ConversationBatchRecord,
  ConversationRowState,
  DueBatchRecoveryTarget,
  DueConversationGroupTarget,
  DueHandoffExpiryTarget,
  DueRecoveryTarget,
  InsertMessageOutcome,
  MessagingIntakeRepository,
  OutboundDispatchRecord,
  SubmissionGate,
  TenantAiState,
} from '../../../application/ports/messaging-intake.repository.js';
import type {
  DeliveryState,
  FailureEvidence,
} from '../../../application/ports/messaging-transport.port.js';
import { reconcileDeliveryTransition } from '../../../domain/delivery-state.js';

const MAX_READ_RECEIPT_MESSAGES = 50;

function toPreset(value: number): HandoffPresetMinutes {
  if (value === 15 || value === 30 || value === 60) {
    return value;
  }
  return 30;
}

function mapConversation(
  row: typeof conversations.$inferSelect,
): ConversationRowState {
  return {
    id: row.id,
    tenantId: row.tenantId,
    connectionId: row.connectionId,
    externalIdentityId: row.externalIdentityId,
    externalSenderId: row.externalSenderId,
    customerId: row.customerId,
    controlMode: row.controlMode,
    handoffKind: row.handoffKind,
    handoffExpiresAt: row.handoffExpiresAt,
    handoffGeneration: row.handoffGeneration,
    takenOverByMembershipId: row.takenOverByMembershipId,
    lastHumanReplyAt: row.lastHumanReplyAt,
    lastHandbackAt: row.lastHandbackAt,
    ambiguitySuspended: row.ambiguitySuspended,
    ambiguitySuspendedAt: row.ambiguitySuspendedAt,
    ambiguityReason: row.ambiguityReason,
    escalationReason: row.escalationReason,
    escalationSummary: row.escalationSummary,
    controlRevision: row.controlRevision,
    inboundGeneration: row.inboundGeneration,
    groupJobId: row.groupJobId,
    aiReturnJobId: row.aiReturnJobId,
    activeBatchId: row.activeBatchId,
    lastMessageAt: row.lastMessageAt,
  };
}

function mapDispatch(
  row: typeof outboundDispatches.$inferSelect,
): OutboundDispatchRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    connectionId: row.connectionId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    batchId: row.batchId,
    sourceKind: row.sourceKind,
    authorMembershipId: row.authorMembershipId,
    recipientExternalId: row.recipientExternalId,
    body: row.body,
    attemptId: row.attemptId,
    correlationRef: row.correlationRef,
    authorizationRevision: row.authorizationRevision,
    dispatchStatus: row.dispatchStatus,
    suppressionReason: row.suppressionReason,
    rejectionCode: row.rejectionCode,
    providerMessageId: row.providerMessageId,
    needsAttention: row.needsAttention,
    deliveryContradiction: row.deliveryContradiction,
    idempotencyKey: row.idempotencyKey,
    submittedAt: row.submittedAt,
    lastStatusAt: row.lastStatusAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sendGeneration: row.sendGeneration,
    notBefore: row.notBefore,
    replyPurpose: row.replyPurpose as ReplyPurpose | null,
    validityRef: row.validityRef as ReplyValidity | null,
    similarityCheckedAt: row.similarityCheckedAt,
    extraDelayMs: row.extraDelayMs,
  };
}

function maxDate(a: Date | null, b: Date): Date {
  return a && a.getTime() > b.getTime() ? a : b;
}

function mapBatch(
  row: typeof conversationBatches.$inferSelect,
): ConversationBatchRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    connectionId: row.connectionId,
    conversationId: row.conversationId,
    inboundGeneration: row.inboundGeneration,
    controlRevision: row.controlRevision,
    messageIds: Array.isArray(row.messageIds) ? row.messageIds : [],
    status: row.status,
    claimId: row.claimId,
    draftId: row.draftId,
    draftText: row.draftText,
    summaryId: row.summaryId,
    failureCode: row.failureCode,
    deadlineAt: row.deadlineAt,
    startedAt: row.startedAt,
    admissionId: row.admissionId,
  };
}

function isTenantAiActive(state: TenantAiState, now: Date): boolean {
  if (!state.aiEnabled) {
    return false;
  }
  if (
    state.aiDisabledUntil &&
    state.aiDisabledUntil.getTime() > now.getTime()
  ) {
    return false;
  }
  return true;
}

export class DrizzleMessagingIntakeRepository implements MessagingIntakeRepository {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async readTenantAiState(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<TenantAiState> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select({
        aiEnabled: tenants.aiEnabled,
        aiDisabledUntil: tenants.aiDisabledUntil,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const row = rows[0];
    return {
      aiEnabled: row?.aiEnabled ?? false,
      aiDisabledUntil: row?.aiDisabledUntil ?? null,
    };
  }

  async updateTenantAiEnabled(
    scope: TransactionScope,
    tenantId: string,
    enabled: boolean,
    now: Date,
  ): Promise<TenantAiState> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updated = await tx
      .update(tenants)
      .set({
        aiEnabled: enabled,
        ...(enabled ? { aiDisabledUntil: null } : {}),
        updatedAt: now,
      })
      .where(eq(tenants.id, tenantId))
      .returning({
        aiEnabled: tenants.aiEnabled,
        aiDisabledUntil: tenants.aiDisabledUntil,
      });
    const row = updated[0];
    return {
      aiEnabled: row?.aiEnabled ?? enabled,
      aiDisabledUntil: row?.aiDisabledUntil ?? null,
    };
  }

  async readConnectionRuntimeControl(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    lock?: 'share',
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    const query = tx
      .select({
        id: channelConnections.id,
        providerInstanceKey: channelConnections.providerInstanceKey,
        lifecycle: channelConnections.lifecycle,
        status: channelConnections.connectionStatus,
        aiEnabled: channelConnections.aiEnabled,
        handoffPresetMinutes: channelConnections.handoffPresetMinutes,
        ambiguitySuspensionEnabled:
          channelConnections.ambiguitySuspensionEnabled,
        restrictedAt: channelConnections.restrictedAt,
        newContactsCapped: channelConnections.newContactsCapped,
      })
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .limit(1);
    const rows = await (lock ? query.for(lock) : query);
    const row = rows[0];
    if (!row) {
      return null;
    }
    const { restrictedAt, ...rest } = row;
    return {
      ...rest,
      handoffPresetMinutes: toPreset(row.handoffPresetMinutes),
      restricted: restrictedAt !== null,
    };
  }

  async isReplyContactKnown(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalIdentityId: string,
  ): Promise<boolean> {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({ id: connectionReplyContacts.externalIdentityId })
      .from(connectionReplyContacts)
      .where(
        and(
          eq(connectionReplyContacts.tenantId, tenantId),
          eq(connectionReplyContacts.connectionId, connectionId),
          eq(connectionReplyContacts.externalIdentityId, externalIdentityId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async recordKnownReplyContact(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly externalIdentityId: string;
      readonly at: Date;
      readonly source: 'ACCEPTED_SEND' | 'NATIVE_REPLY';
    },
  ): Promise<void> {
    await tenantTransactionOf(scope, input.tenantId)
      .insert(connectionReplyContacts)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        externalIdentityId: input.externalIdentityId,
        firstOutboundAt: input.at,
        source: input.source,
      })
      .onConflictDoUpdate({
        target: [
          connectionReplyContacts.connectionId,
          connectionReplyContacts.externalIdentityId,
        ],
        set: {
          firstOutboundAt: sql`LEAST(${connectionReplyContacts.firstOutboundAt}, EXCLUDED.first_outbound_at)`,
        },
      });
  }

  /** An accepted send makes the contact "known" for the provider cap (BR-CH-12). */
  private async recordAcceptedReplyContact(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    at: Date,
  ): Promise<void> {
    await tenantTransactionOf(scope, tenantId).execute(sql`
      INSERT INTO connection_reply_contacts
        (tenant_id, connection_id, external_identity_id, first_outbound_at, source)
      SELECT c.tenant_id, c.connection_id, c.external_identity_id,
             ${at.toISOString()}::timestamptz, 'ACCEPTED_SEND'
      FROM conversations c
      WHERE c.tenant_id = ${tenantId} AND c.id = ${conversationId}
      ON CONFLICT (connection_id, external_identity_id) DO UPDATE
        SET first_outbound_at = LEAST(connection_reply_contacts.first_outbound_at, EXCLUDED.first_outbound_at)
    `);
  }

  async findConversationBySenderForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalSenderId: string,
  ): Promise<ConversationRowState | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.connectionId, connectionId),
          eq(conversations.externalSenderId, externalSenderId),
        ),
      )
      .for('update');
    return row ? mapConversation(row) : null;
  }

  async findOrCreateConversationForUpdate(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly externalIdentityId: string;
      readonly externalSenderId: string;
      readonly customerId: string | null;
      readonly now: Date;
    },
  ): Promise<ConversationRowState> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    const existing = await this.findConversationBySenderForUpdate(
      scope,
      input.tenantId,
      input.connectionId,
      input.externalSenderId,
    );
    if (existing) return existing;

    await tx
      .insert(conversations)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        externalIdentityId: input.externalIdentityId,
        externalSenderId: input.externalSenderId,
        customerId: input.customerId,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing({
        target: [conversations.connectionId, conversations.externalSenderId],
      });

    const locked = await this.findConversationBySenderForUpdate(
      scope,
      input.tenantId,
      input.connectionId,
      input.externalSenderId,
    );
    if (!locked) throw new Error('Could not persist conversation');
    return locked;
  }

  async findConversationForUpdate(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationRowState | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.id, conversationId),
        ),
      )
      .for('update')
      .limit(1);
    return rows[0] ? mapConversation(rows[0]) : null;
  }

  async findOutboundDispatchByProviderMessageId(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    providerMessageId: string,
  ): Promise<OutboundDispatchRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.connectionId, connectionId),
          eq(outboundDispatches.providerMessageId, providerMessageId),
        ),
      )
      .limit(1);
    return rows[0] ? mapDispatch(rows[0]) : null;
  }

  async findMessageIdByProviderMessageId(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    providerMessageId: string,
  ): Promise<string | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tenantId),
          eq(messages.connectionId, connectionId),
          eq(messages.providerMessageId, providerMessageId),
        ),
      );
    return row?.id ?? null;
  }

  async listInboundProviderMessageIds(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<string[]> {
    if (messageIds.length === 0) return [];
    const tx = tenantTransactionOf(scope, tenantId);
    const ofConversation = and(
      eq(messages.tenantId, tenantId),
      eq(messages.conversationId, conversationId),
    );
    const latestOfBatch = tx
      .select({ receivedAt: max(messages.receivedAt) })
      .from(messages)
      .where(and(ofConversation, inArray(messages.id, [...messageIds])));
    const rows = await tx
      .select({ providerMessageId: messages.providerMessageId })
      .from(messages)
      .where(
        and(
          ofConversation,
          eq(messages.direction, 'INBOUND'),
          isNotNull(messages.providerMessageId),
          lte(messages.receivedAt, latestOfBatch),
        ),
      )
      .orderBy(desc(messages.receivedAt), desc(messages.id))
      .limit(MAX_READ_RECEIPT_MESSAGES);
    return rows.flatMap((row) => row.providerMessageId ?? []);
  }

  async listLatestInboundProviderMessageIds(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<string[]> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select({ providerMessageId: messages.providerMessageId })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tenantId),
          eq(messages.conversationId, conversationId),
          eq(messages.direction, 'INBOUND'),
          isNotNull(messages.providerMessageId),
        ),
      )
      .orderBy(desc(messages.receivedAt), desc(messages.id))
      .limit(MAX_READ_RECEIPT_MESSAGES);
    return rows.flatMap((row) => row.providerMessageId ?? []);
  }

  async insertMessage(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly direction: 'INBOUND' | 'OUTBOUND';
      readonly authorKind:
        'CUSTOMER' | 'AI' | 'HUMAN' | 'AMBIGUOUS' | 'UNRESOLVED' | 'SYSTEM';
      readonly technicalOrigin: string;
      readonly authorshipEvidence: string;
      readonly authorMembershipId?: string | null;
      readonly providerMessageId?: string | null;
      readonly quotedProviderMessageId?: string | null;
      readonly contentKind: 'TEXT' | 'IMAGE' | 'PDF' | 'UNSUPPORTED';
      readonly body?: string | null;
      readonly mediaRef?: string | null;
      readonly declaredMimeType?: string | null;
      readonly providerContentType?: string | null;
      readonly providerSentAt?: Date | null;
      readonly receivedAt: Date;
      readonly timelinessInstant: Date;
      readonly timelinessBasis: 'PROVIDER_SENT_AT' | 'RECEIVED_AT';
      readonly occurredAt: Date;
      readonly eligibleForAi: boolean;
    },
  ): Promise<InsertMessageOutcome> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    if (input.providerMessageId) {
      const existing = await this.findMessageIdByProviderMessageId(
        scope,
        input.tenantId,
        input.connectionId,
        input.providerMessageId,
      );
      if (existing) return { kind: 'duplicate', messageId: existing };
    }

    const inserted = await tx
      .insert(messages)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        conversationId: input.conversationId,
        direction: input.direction,
        authorKind: input.authorKind,
        technicalOrigin: input.technicalOrigin,
        authorshipEvidence: input.authorshipEvidence,
        authorMembershipId: input.authorMembershipId ?? null,
        providerMessageId: input.providerMessageId ?? null,
        quotedProviderMessageId: input.quotedProviderMessageId ?? null,
        contentKind: input.contentKind,
        body: input.body ?? null,
        mediaRef: input.mediaRef ?? null,
        declaredMimeType: input.declaredMimeType ?? null,
        providerContentType: input.providerContentType ?? null,
        providerSentAt: input.providerSentAt ?? null,
        receivedAt: input.receivedAt,
        timelinessInstant: input.timelinessInstant,
        timelinessBasis: input.timelinessBasis,
        occurredAt: input.occurredAt,
        eligibleForAi: input.eligibleForAi,
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted[0]) {
      // Concurrent duplicate raced on `(connection_id, provider_message_id)`.
      if (input.providerMessageId) {
        const raced = await this.findMessageIdByProviderMessageId(
          scope,
          input.tenantId,
          input.connectionId,
          input.providerMessageId,
        );
        if (raced) return { kind: 'duplicate', messageId: raced };
      }
      throw new Error('Failed to persist message');
    }

    const row = inserted[0];
    return {
      kind: 'stored',
      message: {
        id: row.id,
        tenantId: row.tenantId,
        connectionId: row.connectionId,
        conversationId: row.conversationId,
        direction: row.direction,
        authorKind: row.authorKind,
        providerMessageId: row.providerMessageId,
        occurredAt: row.occurredAt,
        receivedAt: row.receivedAt,
      },
    };
  }

  async updateConversationState(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    patch: {
      readonly customerId?: string | null;
      readonly controlMode?: 'AI' | 'HUMAN';
      readonly handoffKind?: 'NONE' | 'TIMED' | 'INDEFINITE';
      readonly handoffExpiresAt?: Date | null;
      readonly handoffGeneration?: number;
      readonly takenOverByMembershipId?: string | null;
      readonly lastHumanReplyAt?: Date | null;
      readonly lastHandbackAt?: Date | null;
      readonly ambiguitySuspended?: boolean;
      readonly ambiguitySuspendedAt?: Date | null;
      readonly ambiguityReason?: string | null;
      readonly escalationReason?: string | null;
      readonly escalationSummary?: string | null;
      readonly controlRevision?: number;
      readonly inboundGeneration?: number;
      readonly groupJobId?: string | null;
      readonly aiReturnJobId?: string | null;
      readonly activeBatchId?: string | null;
      readonly lastMessageAt?: Date | null;
      readonly now: Date;
    },
  ): Promise<ConversationRowState> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updates: Partial<typeof conversations.$inferInsert> = {
      updatedAt: patch.now,
    };
    if (patch.customerId !== undefined) updates.customerId = patch.customerId;
    if (patch.controlMode !== undefined)
      updates.controlMode = patch.controlMode;
    if (patch.handoffKind !== undefined)
      updates.handoffKind = patch.handoffKind;
    if (patch.handoffExpiresAt !== undefined)
      updates.handoffExpiresAt = patch.handoffExpiresAt;
    if (patch.handoffGeneration !== undefined)
      updates.handoffGeneration = patch.handoffGeneration;
    if (patch.takenOverByMembershipId !== undefined)
      updates.takenOverByMembershipId = patch.takenOverByMembershipId;
    if (patch.lastHumanReplyAt !== undefined)
      updates.lastHumanReplyAt = patch.lastHumanReplyAt;
    if (patch.lastHandbackAt !== undefined)
      updates.lastHandbackAt = patch.lastHandbackAt;
    if (patch.ambiguitySuspended !== undefined)
      updates.ambiguitySuspended = patch.ambiguitySuspended;
    if (patch.ambiguitySuspendedAt !== undefined)
      updates.ambiguitySuspendedAt = patch.ambiguitySuspendedAt;
    if (patch.ambiguityReason !== undefined)
      updates.ambiguityReason = patch.ambiguityReason;
    if (patch.escalationReason !== undefined)
      updates.escalationReason = patch.escalationReason;
    if (patch.escalationSummary !== undefined)
      updates.escalationSummary = patch.escalationSummary;
    if (patch.controlRevision !== undefined)
      updates.controlRevision = patch.controlRevision;
    if (patch.inboundGeneration !== undefined)
      updates.inboundGeneration = patch.inboundGeneration;
    if (patch.groupJobId !== undefined) updates.groupJobId = patch.groupJobId;
    if (patch.aiReturnJobId !== undefined)
      updates.aiReturnJobId = patch.aiReturnJobId;
    if (patch.activeBatchId !== undefined)
      updates.activeBatchId = patch.activeBatchId;
    if (patch.lastMessageAt !== undefined)
      updates.lastMessageAt = patch.lastMessageAt;

    const updated = await tx
      .update(conversations)
      .set(updates)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.id, conversationId),
        ),
      )
      .returning();

    return mapConversation(updated[0]!);
  }

  async createReadyBatchForGeneration(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly expectedGeneration: number;
      readonly controlRevision: string;
      readonly deadlineAt?: Date;
      readonly admissionId?: string;
      readonly now: Date;
    },
  ): Promise<ConversationBatchRecord | null> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    // Check if already materialized for this generation (idempotent redelivery).
    const existing = await tx
      .select()
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.tenantId, input.tenantId),
          eq(conversationBatches.conversationId, input.conversationId),
          eq(conversationBatches.inboundGeneration, input.expectedGeneration),
        ),
      )
      .limit(1);

    if (existing[0]) {
      return mapBatch(existing[0]);
    }

    const unbatched = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, input.tenantId),
          eq(messages.conversationId, input.conversationId),
          eq(messages.eligibleForAi, true),
          isNull(messages.batchId),
        ),
      )
      .orderBy(asc(messages.occurredAt), asc(messages.id));

    if (unbatched.length === 0) {
      return null;
    }

    const messageIds = unbatched.map((m) => m.id);
    const inserted = await tx
      .insert(conversationBatches)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        conversationId: input.conversationId,
        inboundGeneration: input.expectedGeneration,
        controlRevision: input.controlRevision,
        messageIds,
        status: 'READY',
        deadlineAt: input.deadlineAt ?? null,
        admissionId: input.admissionId ?? null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();

    const batch = inserted[0]!;
    await tx
      .update(messages)
      .set({ batchId: batch.id })
      .where(
        and(
          eq(messages.tenantId, input.tenantId),
          inArray(messages.id, messageIds),
        ),
      );

    return mapBatch(batch);
  }

  async findBatchById(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
  ): Promise<ConversationBatchRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.id, batchId),
        ),
      )
      .limit(1);
    return rows[0] ? mapBatch(rows[0]) : null;
  }

  async findNextReadyBatchForConversation(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationBatchRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.conversationId, conversationId),
          eq(conversationBatches.status, 'READY'),
        ),
      )
      .orderBy(asc(conversationBatches.inboundGeneration))
      .limit(1);
    return rows[0] ? mapBatch(rows[0]) : null;
  }

  async suppressUnbatchedEligibleMessages(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly conversationId?: string;
      readonly connectionId?: string;
    },
  ): Promise<number> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    // Takeover, pause and AI off also discard the queued turn, atomically. The
    // wait goes first, matching the lock order of an admission.
    await tx
      .delete(conversationReplyWaits)
      .where(
        and(
          eq(conversationReplyWaits.tenantId, input.tenantId),
          input.conversationId
            ? eq(conversationReplyWaits.conversationId, input.conversationId)
            : undefined,
          input.connectionId
            ? eq(conversationReplyWaits.connectionId, input.connectionId)
            : undefined,
        ),
      );
    // Turning automation off for a number or the business also drops the
    // automatic replies still to be sent, whatever version prepared them, so
    // turning it on never revives them. A row being claimed right now is
    // skipped: its claim rechecks the controls.
    if (!input.conversationId) {
      await tx.execute(sql`
        UPDATE outbound_dispatches SET dispatch_status = 'SUPPRESSED',
          suppression_reason = 'automatic_replies_disabled',
          last_status_at = now(), updated_at = now()
        WHERE id IN (
          SELECT id FROM outbound_dispatches
          WHERE tenant_id = ${input.tenantId}
            AND dispatch_status = 'PENDING_SEND'
            AND source_kind = 'AI_REPLY'
            ${input.connectionId ? sql`AND connection_id = ${input.connectionId}` : sql``}
          FOR UPDATE SKIP LOCKED
        )
      `);
    }
    const conditions = [
      eq(messages.tenantId, input.tenantId),
      eq(messages.eligibleForAi, true),
      isNull(messages.batchId),
    ];
    if (input.conversationId) {
      conditions.push(eq(messages.conversationId, input.conversationId));
    }
    if (input.connectionId) {
      conditions.push(eq(messages.connectionId, input.connectionId));
    }
    const updated = await tx
      .update(messages)
      .set({ eligibleForAi: false })
      .where(and(...conditions))
      .returning({ id: messages.id });
    return updated.length;
  }

  async updateBatchStatus(
    scope: TransactionScope,
    tenantId: string,
    batchId: string,
    patch: {
      readonly status: ConversationBatchRecord['status'];
      readonly claimId?: string;
      readonly draftId?: string | null;
      readonly draftText?: string | null;
      readonly summaryId?: string | null;
      readonly failureCode?: string | null;
      readonly startedAt?: Date;
      readonly deadlineAt?: Date;
      readonly now: Date;
    },
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updates: Partial<typeof conversationBatches.$inferInsert> = {
      status: patch.status,
      claimId: patch.status === 'RUNNING' ? patch.claimId : null,
      updatedAt: patch.now,
    };
    if (patch.startedAt !== undefined) updates.startedAt = patch.startedAt;
    if (patch.deadlineAt !== undefined) updates.deadlineAt = patch.deadlineAt;
    if (patch.draftId !== undefined) updates.draftId = patch.draftId;
    if (patch.draftText !== undefined) updates.draftText = patch.draftText;
    if (patch.summaryId !== undefined) updates.summaryId = patch.summaryId;
    if (patch.failureCode !== undefined)
      updates.failureCode = patch.failureCode;

    await tx
      .update(conversationBatches)
      .set(updates)
      .where(
        and(
          eq(conversationBatches.tenantId, tenantId),
          eq(conversationBatches.id, batchId),
        ),
      );
  }

  async createOutboundDispatch(
    scope: TransactionScope,
    input: {
      readonly id: string;
      readonly tenantId: string;
      readonly connectionId: string;
      readonly conversationId: string;
      readonly messageId?: string | null;
      readonly batchId?: string | null;
      readonly sourceKind: 'AI_REPLY' | 'CRM_MANUAL';
      readonly authorMembershipId?: string | null;
      readonly recipientExternalId: string;
      readonly body: string;
      readonly attemptId: string;
      readonly correlationRef: string;
      readonly authorizationRevision: string;
      readonly idempotencyKey?: string | null;
      readonly notBefore?: Date | null;
      readonly replyPurpose?: ReplyPurpose | null;
      readonly validityRef?: ReplyValidity | null;
      readonly generationMs?: number | null;
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    const inserted = await tx
      .insert(outboundDispatches)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        conversationId: input.conversationId,
        messageId: input.messageId ?? null,
        batchId: input.batchId ?? null,
        sourceKind: input.sourceKind,
        authorMembershipId: input.authorMembershipId ?? null,
        recipientExternalId: input.recipientExternalId,
        body: input.body,
        attemptId: input.attemptId,
        correlationRef: input.correlationRef,
        authorizationRevision: input.authorizationRevision,
        dispatchStatus: 'PENDING_SEND',
        idempotencyKey: input.idempotencyKey ?? null,
        notBefore: input.notBefore ?? null,
        replyPurpose: input.replyPurpose ?? null,
        validityRef: input.validityRef ?? null,
        generationMs: input.generationMs ?? null,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();

    return mapDispatch(inserted[0]!);
  }

  async findOutboundDispatchByIdempotencyKey(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    idempotencyKey: string,
  ): Promise<OutboundDispatchRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.conversationId, conversationId),
          eq(outboundDispatches.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ? mapDispatch(rows[0]) : null;
  }

  async findOutboundDispatchById(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
  ): Promise<OutboundDispatchRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.id, dispatchId),
        ),
      )
      .limit(1);
    return rows[0] ? mapDispatch(rows[0]) : null;
  }

  async claimDispatchForSubmission(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
    now: Date,
    gate?: SubmissionGate,
  ): Promise<ClaimDispatchResult> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.id, dispatchId),
        ),
      )
      .for('update')
      .limit(1);

    const dispatch = rows[0];
    if (!dispatch) {
      return { kind: 'not_found' };
    }
    if (dispatch.dispatchStatus !== 'PENDING_SEND') {
      return {
        kind: 'already_terminal_or_inflight',
        dispatch: mapDispatch(dispatch),
      };
    }

    // Conversation first, then the connection (paced: share lock), pacing last.
    const conv = await this.findConversationForUpdate(
      scope,
      tenantId,
      dispatch.conversationId,
    );
    const conn = await this.readConnectionRuntimeControl(
      scope,
      tenantId,
      dispatch.connectionId,
      gate ? 'share' : undefined,
    );
    if (!conn || !conv) {
      return { kind: 'not_found' };
    }

    // A provider cap blocks first contacts only; a known contact continues.
    const blockedAsFirstContact =
      conn.newContactsCapped &&
      !(await this.isReplyContactKnown(
        scope,
        tenantId,
        dispatch.connectionId,
        conv.externalIdentityId,
      ));

    if (dispatch.sourceKind === 'CRM_MANUAL') {
      if (conn.lifecycle === 'PAUSED') {
        return { kind: 'blocked_manual', reason: 'connection_paused' };
      }
      if (conn.lifecycle === 'RETIRED') {
        return { kind: 'blocked_manual', reason: 'connection_retired' };
      }
      if (conn.restricted) {
        return { kind: 'blocked_manual', reason: 'connection_restricted' };
      }
      if (conn.status !== 'CONNECTED') {
        return { kind: 'blocked_manual', reason: 'connection_not_ready' };
      }
      if (blockedAsFirstContact) {
        return { kind: 'blocked_manual', reason: 'new_contacts_capped' };
      }
    } else {
      // AI_REPLY: recheck ALL independent controls at the dispatch boundary (ADR-0003).
      const tenantAi = await this.readTenantAiState(scope, tenantId);
      let suppressionReason: string | null = null;
      // A paced reply survives a temporary restriction, or a provider cap on
      // new contacts, and is rechecked when the number is released; every
      // other control stays permanent.
      const paced = gate !== undefined;
      const heldByRestriction = paced && conn.restricted;
      const held = heldByRestriction || (paced && blockedAsFirstContact);
      if (conn.lifecycle === 'RETIRED') {
        suppressionReason = 'connection_retired';
      } else if (conn.lifecycle === 'PAUSED') {
        suppressionReason = 'connection_paused';
      } else if (conn.restricted && !paced) {
        suppressionReason = 'connection_restricted';
      } else if (conn.status !== 'CONNECTED' && !heldByRestriction) {
        suppressionReason = 'connection_not_ready';
      } else if (blockedAsFirstContact && !paced) {
        suppressionReason = 'new_contacts_capped';
      } else if (!isTenantAiActive(tenantAi, now)) {
        suppressionReason = 'tenant_ai_disabled';
      } else if (!conn.aiEnabled) {
        suppressionReason = 'connection_ai_disabled';
      } else if (
        conv.controlMode === 'HUMAN' &&
        !(await this.isOwnHandoffClosing(scope, dispatch, conv))
      ) {
        suppressionReason = 'human_handoff';
      } else if (conv.ambiguitySuspended) {
        suppressionReason = 'ambiguity_suspended';
      } else if (
        `rev-${conv.controlRevision}` !== dispatch.authorizationRevision
      ) {
        suppressionReason = 'stale_control_revision';
      }

      if (suppressionReason !== null) {
        return this.suppressDispatch(scope, dispatch, suppressionReason, now);
      }
      if (held) return { kind: 'deferred', dispatch: mapDispatch(dispatch) };
    }

    if (gate) {
      const verdict = await gate({
        dispatch: mapDispatch(dispatch),
        conversation: conv,
      });
      if (verdict.kind === 'suppress') {
        return this.suppressDispatch(
          scope,
          dispatch,
          verdict.reason,
          now,
          verdict.needsAttention,
        );
      }
      if (verdict.kind === 'defer') {
        return { kind: 'deferred', dispatch: mapDispatch(dispatch) };
      }
    }

    const claimed = await tx
      .update(outboundDispatches)
      .set({
        dispatchStatus: 'SUBMITTING',
        submittedAt: now,
        updatedAt: now,
      })
      .where(eq(outboundDispatches.id, dispatch.id))
      .returning();

    return {
      kind: 'ready_to_submit',
      dispatch: mapDispatch(claimed[0]!),
      providerInstanceKey: conn.providerInstanceKey,
    };
  }

  private async suppressDispatch(
    scope: TransactionScope,
    dispatch: typeof outboundDispatches.$inferSelect,
    reason: string,
    now: Date,
    needsAttention = false,
  ): Promise<ClaimDispatchResult> {
    const suppressed = await tenantTransactionOf(scope, dispatch.tenantId)
      .update(outboundDispatches)
      .set({
        dispatchStatus: 'SUPPRESSED',
        suppressionReason: reason,
        needsAttention,
        lastStatusAt: now,
        updatedAt: now,
      })
      .where(eq(outboundDispatches.id, dispatch.id))
      .returning();
    return {
      kind: 'suppressed',
      dispatch: mapDispatch(suppressed[0]!),
      reason,
    };
  }

  async rescheduleDispatch(
    scope: TransactionScope,
    tenantId: string,
    dispatchId: string,
    input: {
      readonly sendGeneration: number;
      readonly notBefore: Date;
      readonly now: Date;
    },
  ): Promise<void> {
    await tenantTransactionOf(scope, tenantId)
      .update(outboundDispatches)
      .set({
        sendGeneration: input.sendGeneration,
        notBefore: input.notBefore,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(outboundDispatches.tenantId, tenantId),
          eq(outboundDispatches.id, dispatchId),
          eq(outboundDispatches.dispatchStatus, 'PENDING_SEND'),
        ),
      );
  }

  /**
   * The closing message of an automatic escalation is the one AI reply allowed
   * during a handoff, and only until a person takes part in it.
   */
  private async isOwnHandoffClosing(
    scope: TransactionScope,
    dispatch: typeof outboundDispatches.$inferSelect,
    conversation: ConversationRowState,
  ): Promise<boolean> {
    if (
      !dispatch.batchId ||
      conversation.handoffKind !== 'INDEFINITE' ||
      conversation.takenOverByMembershipId !== null ||
      !conversation.escalationReason ||
      `rev-${conversation.controlRevision}` !== dispatch.authorizationRevision
    )
      return false;
    const batch = await this.findBatchById(
      scope,
      dispatch.tenantId,
      dispatch.batchId,
    );
    return batch?.status === 'HANDED_OFF';
  }

  async recordSubmissionOutcome(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly dispatchId: string;
      readonly outcome:
        | {
            readonly kind: 'accepted';
            readonly providerMessageId: string;
            readonly acceptedAt: Date;
          }
        | {
            readonly kind: 'rejected';
            readonly rejectionCode: string;
            readonly occurredAt: Date;
          }
        | {
            readonly kind: 'unknown';
            readonly occurredAt: Date;
          }
        | {
            readonly kind: 'failed_definitive';
            readonly rejectionCode: string;
            readonly occurredAt: Date;
          };
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, input.tenantId),
          eq(outboundDispatches.id, input.dispatchId),
        ),
      )
      .for('update')
      .limit(1);

    const dispatch = rows[0];
    if (!dispatch) {
      throw new Error(`Outbound dispatch not found: ${input.dispatchId}`);
    }

    if (input.outcome.kind === 'accepted') {
      const messageId = await this.reconcileAcceptedMessageRow(scope, {
        dispatch,
        providerMessageId: input.outcome.providerMessageId,
        acceptedAt: input.outcome.acceptedAt,
      });

      // Preserve any higher ack (`DELIVERED`/`READ`) that may have raced in via webhook!
      const reconciled = reconcileDeliveryTransition({
        currentStatus: dispatch.dispatchStatus,
        currentNeedsAttention: dispatch.needsAttention,
        currentContradiction: dispatch.deliveryContradiction,
        incomingState: 'ACCEPTED',
      });

      const nextStatusAt = maxDate(
        dispatch.lastStatusAt,
        input.outcome.acceptedAt,
      );
      const updated = await tx
        .update(outboundDispatches)
        .set({
          messageId,
          providerMessageId: input.outcome.providerMessageId,
          dispatchStatus: reconciled.nextStatus,
          needsAttention: reconciled.needsAttention,
          deliveryContradiction: reconciled.deliveryContradiction,
          lastStatusAt: nextStatusAt,
          updatedAt: input.now,
        })
        .where(eq(outboundDispatches.id, dispatch.id))
        .returning();

      const acceptedIso = input.outcome.acceptedAt.toISOString();
      await this.recordAcceptedReplyContact(
        scope,
        input.tenantId,
        dispatch.conversationId,
        input.outcome.acceptedAt,
      );
      await tx
        .update(conversations)
        .set({
          lastMessageAt: sql`GREATEST(COALESCE(${conversations.lastMessageAt}, ${acceptedIso}::timestamptz), ${acceptedIso}::timestamptz)`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(conversations.tenantId, input.tenantId),
            eq(conversations.id, dispatch.conversationId),
          ),
        );

      return mapDispatch(updated[0]!);
    }

    if (input.outcome.kind === 'rejected') {
      const updated = await tx
        .update(outboundDispatches)
        .set({
          dispatchStatus: 'REJECTED',
          rejectionCode: input.outcome.rejectionCode,
          lastStatusAt: maxDate(
            dispatch.lastStatusAt,
            input.outcome.occurredAt,
          ),
          updatedAt: input.now,
        })
        .where(eq(outboundDispatches.id, dispatch.id))
        .returning();
      return mapDispatch(updated[0]!);
    }

    if (input.outcome.kind === 'failed_definitive') {
      const updated = await tx
        .update(outboundDispatches)
        .set({
          dispatchStatus: 'FAILED_DEFINITIVE',
          rejectionCode: input.outcome.rejectionCode,
          lastStatusAt: maxDate(
            dispatch.lastStatusAt,
            input.outcome.occurredAt,
          ),
          updatedAt: input.now,
        })
        .where(eq(outboundDispatches.id, dispatch.id))
        .returning();
      return mapDispatch(updated[0]!);
    }

    // `unknown`: mark uncertain with personnel attention; never resend blindly.
    const updated = await tx
      .update(outboundDispatches)
      .set({
        dispatchStatus: 'UNKNOWN',
        needsAttention: true,
        lastStatusAt: maxDate(dispatch.lastStatusAt, input.outcome.occurredAt),
        updatedAt: input.now,
      })
      .where(eq(outboundDispatches.id, dispatch.id))
      .returning();
    return mapDispatch(updated[0]!);
  }

  /**
   * Reconciles the persisted outbound `messages` row with `providerMessageId`
   * safely even if a fast WAHA `api_echo` webhook already claimed the unique
   * `(connection_id, provider_message_id)` index before TX2 committed.
   */
  private async reconcileAcceptedMessageRow(
    scope: TransactionScope,
    input: {
      readonly dispatch: typeof outboundDispatches.$inferSelect;
      readonly providerMessageId: string;
      readonly acceptedAt: Date;
    },
  ): Promise<string> {
    const { dispatch, providerMessageId, acceptedAt } = input;
    const tx = tenantTransactionOf(scope, dispatch.tenantId);

    // Check if an early `api_echo` webhook already inserted a row for this providerMessageId.
    const existingByProvider = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, dispatch.tenantId),
          eq(messages.connectionId, dispatch.connectionId),
          eq(messages.providerMessageId, providerMessageId),
        ),
      )
      .limit(1);

    const conflictingRowId = existingByProvider[0]?.id ?? null;

    if (dispatch.messageId) {
      if (conflictingRowId && conflictingRowId !== dispatch.messageId) {
        // Premature `api_echo` row beat CRM_MANUAL TX2: remove duplicate shell so
        // the authoritative CRM_MANUAL message row keeps HUMAN attribution.
        await tx
          .delete(messages)
          .where(
            and(
              eq(messages.tenantId, dispatch.tenantId),
              eq(messages.id, conflictingRowId),
            ),
          );
      }
      await tx
        .update(messages)
        .set({ providerMessageId })
        .where(
          and(
            eq(messages.tenantId, dispatch.tenantId),
            eq(messages.id, dispatch.messageId),
          ),
        );
      return dispatch.messageId;
    }

    if (conflictingRowId) {
      // Premature `api_echo` row beat AI_REPLY TX2: promote it in place with AI attribution.
      await tx
        .update(messages)
        .set({
          authorKind: dispatch.sourceKind === 'CRM_MANUAL' ? 'HUMAN' : 'AI',
          technicalOrigin:
            dispatch.sourceKind === 'CRM_MANUAL' ? 'crm_manual' : 'ai_dispatch',
          authorshipEvidence: 'provider_confirmed_self_echo',
          authorMembershipId: dispatch.authorMembershipId,
          body: dispatch.body,
          eligibleForAi: false,
        })
        .where(
          and(
            eq(messages.tenantId, dispatch.tenantId),
            eq(messages.id, conflictingRowId),
          ),
        );
      return conflictingRowId;
    }

    const insertedMsg = await this.insertMessage(scope, {
      tenantId: dispatch.tenantId,
      connectionId: dispatch.connectionId,
      conversationId: dispatch.conversationId,
      direction: 'OUTBOUND',
      authorKind: dispatch.sourceKind === 'CRM_MANUAL' ? 'HUMAN' : 'AI',
      technicalOrigin:
        dispatch.sourceKind === 'CRM_MANUAL' ? 'crm_manual' : 'ai_dispatch',
      authorshipEvidence: 'provider_confirmed_self_echo',
      authorMembershipId: dispatch.authorMembershipId,
      providerMessageId,
      contentKind: 'TEXT',
      body: dispatch.body,
      receivedAt: acceptedAt,
      timelinessInstant: acceptedAt,
      timelinessBasis: 'RECEIVED_AT',
      occurredAt: acceptedAt,
      eligibleForAi: false,
    });
    return insertedMsg.kind === 'stored'
      ? insertedMsg.message.id
      : insertedMsg.messageId;
  }

  async touchUnknownDispatchRecoveryAttempt(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly dispatchId: string;
      readonly now: Date;
      readonly terminalCutoff: Date;
    },
  ): Promise<OutboundDispatchRecord | null> {
    const tx = tenantTransactionOf(scope, input.tenantId);
    const rows = await tx
      .select()
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.tenantId, input.tenantId),
          eq(outboundDispatches.id, input.dispatchId),
        ),
      )
      .for('update')
      .limit(1);

    const dispatch = rows[0];
    if (!dispatch || dispatch.dispatchStatus !== 'UNKNOWN') {
      return dispatch ? mapDispatch(dispatch) : null;
    }

    const originTime = dispatch.submittedAt ?? dispatch.createdAt;
    const isExpired = originTime.getTime() <= input.terminalCutoff.getTime();
    const updated = await tx
      .update(outboundDispatches)
      .set({
        ...(isExpired ? { dispatchStatus: 'FAILED_UNCERTAIN' as const } : {}),
        needsAttention: true,
        updatedAt: input.now,
      })
      .where(eq(outboundDispatches.id, dispatch.id))
      .returning();

    return mapDispatch(updated[0]!);
  }

  async applyDeliveryUpdate(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly providerMessageId?: string;
      readonly dispatchId?: string;
      readonly state: DeliveryState;
      readonly failureEvidence?: FailureEvidence;
      readonly occurredAt: Date;
      readonly now: Date;
    },
  ): Promise<OutboundDispatchRecord | null> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    const rows = input.dispatchId
      ? await tx
          .select()
          .from(outboundDispatches)
          .where(
            and(
              eq(outboundDispatches.tenantId, input.tenantId),
              eq(outboundDispatches.id, input.dispatchId),
            ),
          )
          .for('update')
          .limit(1)
      : input.providerMessageId
        ? await tx
            .select()
            .from(outboundDispatches)
            .where(
              and(
                eq(outboundDispatches.tenantId, input.tenantId),
                eq(outboundDispatches.connectionId, input.connectionId),
                eq(
                  outboundDispatches.providerMessageId,
                  input.providerMessageId,
                ),
              ),
            )
            .for('update')
            .limit(1)
        : [];

    const dispatch = rows[0];
    if (!dispatch) {
      return null;
    }

    const reconciled = reconcileDeliveryTransition({
      currentStatus: dispatch.dispatchStatus,
      currentNeedsAttention: dispatch.needsAttention,
      currentContradiction: dispatch.deliveryContradiction,
      incomingState: input.state,
      ...(input.failureEvidence !== undefined
        ? { failureEvidence: input.failureEvidence }
        : {}),
    });

    if (!reconciled.changed && dispatch.messageId !== null) {
      return mapDispatch(dispatch);
    }

    let messageId = dispatch.messageId;
    const effectiveProviderMessageId =
      dispatch.providerMessageId ?? input.providerMessageId ?? null;
    if (
      effectiveProviderMessageId &&
      (input.state === 'ACCEPTED' ||
        input.state === 'DELIVERED' ||
        input.state === 'READ') &&
      (!dispatch.messageId || !dispatch.providerMessageId)
    ) {
      messageId = await this.reconcileAcceptedMessageRow(scope, {
        dispatch,
        providerMessageId: effectiveProviderMessageId,
        acceptedAt: input.occurredAt,
      });
    }

    // Acceptance proven later (ack, echo or status recovery) counts too.
    if (
      input.state === 'ACCEPTED' ||
      input.state === 'DELIVERED' ||
      input.state === 'READ'
    ) {
      await this.recordAcceptedReplyContact(
        scope,
        input.tenantId,
        dispatch.conversationId,
        input.occurredAt,
      );
    }

    const updated = await tx
      .update(outboundDispatches)
      .set({
        messageId,
        providerMessageId: effectiveProviderMessageId,
        dispatchStatus: reconciled.nextStatus,
        needsAttention: reconciled.needsAttention,
        deliveryContradiction: reconciled.deliveryContradiction,
        lastStatusAt: maxDate(dispatch.lastStatusAt, input.occurredAt),
        updatedAt: input.now,
      })
      .where(eq(outboundDispatches.id, dispatch.id))
      .returning();

    return mapDispatch(updated[0]!);
  }

  async listStuckSubmittingDispatches(
    cutoff: Date,
    limit = 50,
  ): Promise<DueRecoveryTarget[]> {
    const rows = await this.db
      .select({
        tenantId: outboundDispatches.tenantId,
        dispatchId: outboundDispatches.id,
      })
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.dispatchStatus, 'SUBMITTING'),
          lte(outboundDispatches.updatedAt, cutoff),
        ),
      )
      .orderBy(asc(outboundDispatches.updatedAt))
      .limit(limit);
    return rows;
  }

  async listUnknownDispatchesForRecovery(
    cooldownBefore: Date,
    limit = 50,
  ): Promise<DueRecoveryTarget[]> {
    const rows = await this.db
      .select({
        tenantId: outboundDispatches.tenantId,
        dispatchId: outboundDispatches.id,
      })
      .from(outboundDispatches)
      .where(
        and(
          eq(outboundDispatches.dispatchStatus, 'UNKNOWN'),
          lte(outboundDispatches.updatedAt, cooldownBefore),
        ),
      )
      .orderBy(asc(outboundDispatches.updatedAt))
      .limit(limit);
    return rows;
  }

  async listStaleRunningBatches(
    staleBefore: Date,
    limit = 50,
  ): Promise<DueBatchRecoveryTarget[]> {
    const rows = await this.db
      .select({
        tenantId: conversationBatches.tenantId,
        conversationId: conversationBatches.conversationId,
        batchId: conversationBatches.id,
        claimId: conversationBatches.claimId,
      })
      .from(conversationBatches)
      .where(
        and(
          eq(conversationBatches.status, 'RUNNING'),
          lte(conversationBatches.updatedAt, staleBefore),
        ),
      )
      .orderBy(asc(conversationBatches.updatedAt))
      .limit(limit);
    return rows;
  }

  async listDueHandoffExpiries(
    now: Date,
    limit = 50,
  ): Promise<DueHandoffExpiryTarget[]> {
    const rows = await this.db
      .select({
        tenantId: conversations.tenantId,
        conversationId: conversations.id,
        handoffGeneration: conversations.handoffGeneration,
        dueAt: conversations.handoffExpiresAt,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.controlMode, 'HUMAN'),
          eq(conversations.handoffKind, 'TIMED'),
          lte(conversations.handoffExpiresAt, now),
        ),
      )
      .limit(limit);

    return rows
      .filter((r): r is typeof r & { dueAt: Date } => r.dueAt !== null)
      .map((r) => ({
        tenantId: r.tenantId,
        conversationId: r.conversationId,
        handoffGeneration: r.handoffGeneration,
        dueAt: r.dueAt,
      }));
  }

  async listDueUngroupedConversations(
    quietBefore: Date,
    limit = 50,
    options: { readonly paced?: boolean } = {},
  ): Promise<DueConversationGroupTarget[]> {
    const rows = await this.db
      .select({
        tenantId: conversations.tenantId,
        conversationId: conversations.id,
        inboundGeneration: conversations.inboundGeneration,
        lastMessageAt: conversations.lastMessageAt,
      })
      .from(conversations)
      .where(
        and(
          eq(conversations.controlMode, 'AI'),
          lte(conversations.lastMessageAt, quietBefore),
          options.paced
            ? sql`NOT EXISTS (
                SELECT 1 FROM conversation_reply_waits w
                WHERE w.tenant_id = ${conversations.tenantId}
                  AND w.conversation_id = ${conversations.id}
                  AND w.inbound_generation >= ${conversations.inboundGeneration}
              )`
            : // Without a queue a restricted number retains its backlog.
              sql`NOT EXISTS (
                SELECT 1 FROM channel_connections cc
                WHERE cc.tenant_id = ${conversations.tenantId}
                  AND cc.id = ${conversations.connectionId}
                  AND cc.restricted_at IS NOT NULL
              )`,
          sql`EXISTS (
            SELECT 1 FROM messages m
            WHERE m.tenant_id = ${conversations.tenantId}
              AND m.conversation_id = ${conversations.id}
              AND m.eligible_for_ai = true
              AND m.batch_id IS NULL
          )`,
        ),
      )
      .orderBy(asc(conversations.lastMessageAt))
      .limit(limit);

    return rows
      .filter(
        (r): r is typeof r & { lastMessageAt: Date } =>
          r.lastMessageAt !== null,
      )
      .map((r) => ({
        tenantId: r.tenantId,
        conversationId: r.conversationId,
        inboundGeneration: r.inboundGeneration,
        dueAt: new Date(r.lastMessageAt.getTime() + 5_000),
      }));
  }
}
