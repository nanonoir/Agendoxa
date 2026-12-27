// PostgreSQL 18 / Drizzle implementation of `ConversationsQueryRepository`
// with deterministic keyset cursor pagination (MSG-06 #115, API-DM-05).

import { and, desc, eq, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  channelConnections,
  channelExternalIdentities,
  conversations,
  messages,
  outboundDispatches,
} from '@agendoxa/database';
import {
  uuidSchema,
  type ConversationListQuery,
  type ConversationPage,
  type ConversationSummary,
  type MessageDeliveryProjection,
  type MessageItem,
  type MessageListQuery,
  type MessagePage,
} from '@agendoxa/shared';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { ConversationsQueryRepository } from '../../../application/ports/conversations-query.repository.js';
import { InvalidCursorError } from '../../../domain/messaging-errors.js';

interface KeysetCursor {
  readonly ts: string;
  readonly id: string;
}

function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

const MIN_CURSOR_TIMESTAMP_MS = Date.UTC(1970, 0, 1, 0, 0, 0, 0);
const MAX_CURSOR_TIMESTAMP_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

function decodeCursor(raw: string): { readonly ts: Date; readonly id: string } {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as Partial<KeysetCursor>;
    if (
      typeof parsed?.ts !== 'string' ||
      typeof parsed?.id !== 'string' ||
      !uuidSchema.safeParse(parsed.id).success
    ) {
      throw new InvalidCursorError();
    }
    const ts = new Date(parsed.ts);
    const ms = ts.getTime();
    if (
      Number.isNaN(ms) ||
      ms < MIN_CURSOR_TIMESTAMP_MS ||
      ms > MAX_CURSOR_TIMESTAMP_MS
    ) {
      throw new InvalidCursorError();
    }
    return { ts, id: parsed.id };
  } catch (error) {
    if (error instanceof InvalidCursorError) {
      throw error;
    }
    throw new InvalidCursorError();
  }
}

function mapDelivery(row: {
  readonly dispatchId: string | null;
  readonly dispatchStatus: MessageDeliveryProjection['status'] | null;
  readonly suppressionReason: string | null;
  readonly rejectionCode: string | null;
  readonly needsAttention: boolean | null;
  readonly deliveryContradiction: boolean | null;
  readonly submittedAt: Date | null;
  readonly lastStatusAt: Date | null;
}): MessageDeliveryProjection | null {
  if (!row.dispatchId || !row.dispatchStatus) {
    return null;
  }
  return {
    dispatchId: row.dispatchId,
    status: row.dispatchStatus,
    suppressionReason: row.suppressionReason,
    rejectionCode: row.rejectionCode,
    needsAttention: row.needsAttention ?? false,
    deliveryContradiction: row.deliveryContradiction ?? false,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    lastStatusAt: row.lastStatusAt ? row.lastStatusAt.toISOString() : null,
  };
}

/**
 * When the conversation started to wait for its paced reply: its queue wait,
 * or the turn whose reply is still to be sent. Only while Doxa attends it.
 */
const waitingSince = sql<string | null>`CASE
  WHEN ${conversations.controlMode} = 'AI' AND NOT ${conversations.ambiguitySuspended}
  THEN LEAST(
    (SELECT min(w.queued_at) FROM conversation_reply_waits w
      WHERE w.tenant_id = ${conversations.tenantId}
        AND w.conversation_id = ${conversations.id}),
    (SELECT min(COALESCE(a.queued_at, d.created_at))
      FROM outbound_dispatches d
      LEFT JOIN connection_reply_activity a
        ON a.tenant_id = d.tenant_id
        AND a.batch_id = d.batch_id
        AND a.kind = 'ADMISSION'
      WHERE d.tenant_id = ${conversations.tenantId}
        AND d.conversation_id = ${conversations.id}
        AND d.source_kind = 'AI_REPLY'
        AND d.dispatch_status = 'PENDING_SEND'
        AND d.reply_purpose IS NOT NULL)
  )
END`;

/** Absent without a pacing policy and for conversations that are not waiting. */
export interface InboxPacingOptions {
  readonly attentionAfterMs: number;
  readonly now?: () => Date;
}

export class DrizzleConversationsQueryRepository implements ConversationsQueryRepository {
  constructor(private readonly pacing: InboxPacingOptions | null = null) {}

  private pacingOf(since: string | null) {
    if (!this.pacing || since === null) return {};
    const start = new Date(since);
    const elapsed = Math.max(
      0,
      (this.pacing.now?.() ?? new Date()).getTime() - start.getTime(),
    );
    return {
      pacing: {
        waitingSince: start.toISOString(),
        elapsedMinutes: Math.floor(elapsed / 60_000),
        requiresAttention: elapsed >= this.pacing.attentionAfterMs,
      },
    };
  }

  async listConversations(
    scope: TransactionScope,
    tenantId: string,
    query: ConversationListQuery,
  ): Promise<ConversationPage> {
    const tx = tenantTransactionOf(scope, tenantId);
    const limit = query.limit;
    const sortTs = sql<Date>`COALESCE(${conversations.lastMessageAt}, ${conversations.createdAt})`;

    const conditions: SQL[] = [eq(conversations.tenantId, tenantId)];
    if (query.connectionId !== undefined) {
      conditions.push(eq(conversations.connectionId, query.connectionId));
    }
    if (query.controlMode !== undefined) {
      conditions.push(eq(conversations.controlMode, query.controlMode));
    }
    if (query.ambiguitySuspended !== undefined) {
      conditions.push(
        eq(conversations.ambiguitySuspended, query.ambiguitySuspended),
      );
    }
    if (query.cursor !== undefined) {
      const decoded = decodeCursor(query.cursor);
      conditions.push(
        or(
          lt(sortTs, decoded.ts),
          and(eq(sortTs, decoded.ts), lt(conversations.id, decoded.id)),
        )!,
      );
    }

    const rows = await tx
      .select({
        id: conversations.id,
        connectionId: conversations.connectionId,
        connectionLabel: channelConnections.label,
        connectionLifecycle: channelConnections.lifecycle,
        connectionStatus: channelConnections.connectionStatus,
        externalSenderId: conversations.externalSenderId,
        verifiedPhoneE164: channelExternalIdentities.verifiedPhoneE164,
        displayName: channelExternalIdentities.displayName,
        displayNameSource: channelExternalIdentities.displayNameSource,
        customerId: conversations.customerId,
        controlMode: conversations.controlMode,
        handoffKind: conversations.handoffKind,
        handoffExpiresAt: conversations.handoffExpiresAt,
        takenOverByMembershipId: conversations.takenOverByMembershipId,
        ambiguitySuspended: conversations.ambiguitySuspended,
        ambiguitySuspendedAt: conversations.ambiguitySuspendedAt,
        escalationReason: conversations.escalationReason,
        escalationSummary: conversations.escalationSummary,
        controlRevision: conversations.controlRevision,
        lastMessageAt: conversations.lastMessageAt,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
        waitingSince,
      })
      .from(conversations)
      .innerJoin(
        channelConnections,
        and(
          eq(channelConnections.tenantId, conversations.tenantId),
          eq(channelConnections.id, conversations.connectionId),
        ),
      )
      .innerJoin(
        channelExternalIdentities,
        and(
          eq(channelExternalIdentities.tenantId, conversations.tenantId),
          eq(channelExternalIdentities.id, conversations.externalIdentityId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(sortTs), desc(conversations.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items: ConversationSummary[] = pageRows.map((row) => ({
      id: row.id,
      connectionId: row.connectionId,
      connectionLabel: row.connectionLabel,
      connectionLifecycle: row.connectionLifecycle,
      connectionStatus: row.connectionStatus,
      externalSenderId: row.externalSenderId,
      verifiedPhoneE164: row.verifiedPhoneE164,
      whatsappName:
        row.displayName !== null && row.displayNameSource !== null
          ? { name: row.displayName, source: row.displayNameSource }
          : null,
      customerId: row.customerId,
      control: {
        controlMode: row.controlMode,
        handoffKind: row.handoffKind,
        handoffExpiresAt: row.handoffExpiresAt
          ? row.handoffExpiresAt.toISOString()
          : null,
        takenOverByMembershipId: row.takenOverByMembershipId,
        ambiguitySuspended: row.ambiguitySuspended,
        ambiguitySuspendedAt: row.ambiguitySuspendedAt
          ? row.ambiguitySuspendedAt.toISOString()
          : null,
        escalationReason: row.escalationReason,
        escalationSummary: row.escalationSummary,
        controlRevision: `rev-${row.controlRevision}`,
      },
      lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...this.pacingOf(row.waitingSince),
    }));

    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({
            ts: (last.lastMessageAt ?? last.createdAt).toISOString(),
            id: last.id,
          })
        : null;

    return { items, nextCursor };
  }

  async getConversationById(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationSummary | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select({
        id: conversations.id,
        connectionId: conversations.connectionId,
        connectionLabel: channelConnections.label,
        connectionLifecycle: channelConnections.lifecycle,
        connectionStatus: channelConnections.connectionStatus,
        externalSenderId: conversations.externalSenderId,
        verifiedPhoneE164: channelExternalIdentities.verifiedPhoneE164,
        displayName: channelExternalIdentities.displayName,
        displayNameSource: channelExternalIdentities.displayNameSource,
        customerId: conversations.customerId,
        controlMode: conversations.controlMode,
        handoffKind: conversations.handoffKind,
        handoffExpiresAt: conversations.handoffExpiresAt,
        takenOverByMembershipId: conversations.takenOverByMembershipId,
        ambiguitySuspended: conversations.ambiguitySuspended,
        ambiguitySuspendedAt: conversations.ambiguitySuspendedAt,
        escalationReason: conversations.escalationReason,
        escalationSummary: conversations.escalationSummary,
        controlRevision: conversations.controlRevision,
        lastMessageAt: conversations.lastMessageAt,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
        waitingSince,
      })
      .from(conversations)
      .innerJoin(
        channelConnections,
        and(
          eq(channelConnections.tenantId, conversations.tenantId),
          eq(channelConnections.id, conversations.connectionId),
        ),
      )
      .innerJoin(
        channelExternalIdentities,
        and(
          eq(channelExternalIdentities.tenantId, conversations.tenantId),
          eq(channelExternalIdentities.id, conversations.externalIdentityId),
        ),
      )
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.id, conversationId),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      connectionId: row.connectionId,
      connectionLabel: row.connectionLabel,
      connectionLifecycle: row.connectionLifecycle,
      connectionStatus: row.connectionStatus,
      externalSenderId: row.externalSenderId,
      verifiedPhoneE164: row.verifiedPhoneE164,
      whatsappName:
        row.displayName !== null && row.displayNameSource !== null
          ? { name: row.displayName, source: row.displayNameSource }
          : null,
      customerId: row.customerId,
      control: {
        controlMode: row.controlMode,
        handoffKind: row.handoffKind,
        handoffExpiresAt: row.handoffExpiresAt
          ? row.handoffExpiresAt.toISOString()
          : null,
        takenOverByMembershipId: row.takenOverByMembershipId,
        ambiguitySuspended: row.ambiguitySuspended,
        ambiguitySuspendedAt: row.ambiguitySuspendedAt
          ? row.ambiguitySuspendedAt.toISOString()
          : null,
        escalationReason: row.escalationReason,
        escalationSummary: row.escalationSummary,
        controlRevision: `rev-${row.controlRevision}`,
      },
      lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...this.pacingOf(row.waitingSince),
    };
  }

  async listMessages(
    scope: TransactionScope,
    tenantId: string,
    conversationId: string,
    query: MessageListQuery,
  ): Promise<MessagePage | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const exists = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.tenantId, tenantId),
          eq(conversations.id, conversationId),
        ),
      )
      .limit(1);
    if (!exists[0]) {
      return null;
    }

    const limit = query.limit;
    const conditions: SQL[] = [
      eq(messages.tenantId, tenantId),
      eq(messages.conversationId, conversationId),
    ];
    if (query.cursor !== undefined) {
      const decoded = decodeCursor(query.cursor);
      conditions.push(
        or(
          lt(messages.occurredAt, decoded.ts),
          and(eq(messages.occurredAt, decoded.ts), lt(messages.id, decoded.id)),
        )!,
      );
    }

    const rows = await tx
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        connectionId: messages.connectionId,
        direction: messages.direction,
        authorKind: messages.authorKind,
        authorMembershipId: messages.authorMembershipId,
        contentKind: messages.contentKind,
        body: messages.body,
        declaredMimeType: messages.declaredMimeType,
        providerContentType: messages.providerContentType,
        quotedProviderMessageId: messages.quotedProviderMessageId,
        occurredAt: messages.occurredAt,
        receivedAt: messages.receivedAt,
        dispatchId: outboundDispatches.id,
        dispatchStatus: outboundDispatches.dispatchStatus,
        suppressionReason: outboundDispatches.suppressionReason,
        rejectionCode: outboundDispatches.rejectionCode,
        needsAttention: outboundDispatches.needsAttention,
        deliveryContradiction: outboundDispatches.deliveryContradiction,
        submittedAt: outboundDispatches.submittedAt,
        lastStatusAt: outboundDispatches.lastStatusAt,
      })
      .from(messages)
      .leftJoin(
        outboundDispatches,
        and(
          eq(outboundDispatches.tenantId, messages.tenantId),
          eq(outboundDispatches.messageId, messages.id),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(messages.occurredAt), desc(messages.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items: MessageItem[] = pageRows.map((row) => ({
      id: row.id,
      conversationId: row.conversationId,
      connectionId: row.connectionId,
      direction: row.direction,
      authorKind: row.authorKind,
      authorMembershipId: row.authorMembershipId,
      contentKind: row.contentKind,
      body: row.body,
      declaredMimeType: row.declaredMimeType,
      providerContentType: row.providerContentType,
      quotedProviderMessageId: row.quotedProviderMessageId,
      occurredAt: row.occurredAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      delivery: mapDelivery(row),
    }));

    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({ ts: last.occurredAt.toISOString(), id: last.id })
        : null;

    return { items, nextCursor };
  }

  async getMessageItemById(
    scope: TransactionScope,
    tenantId: string,
    messageId: string,
  ): Promise<MessageItem | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        connectionId: messages.connectionId,
        direction: messages.direction,
        authorKind: messages.authorKind,
        authorMembershipId: messages.authorMembershipId,
        contentKind: messages.contentKind,
        body: messages.body,
        declaredMimeType: messages.declaredMimeType,
        providerContentType: messages.providerContentType,
        quotedProviderMessageId: messages.quotedProviderMessageId,
        occurredAt: messages.occurredAt,
        receivedAt: messages.receivedAt,
        dispatchId: outboundDispatches.id,
        dispatchStatus: outboundDispatches.dispatchStatus,
        suppressionReason: outboundDispatches.suppressionReason,
        rejectionCode: outboundDispatches.rejectionCode,
        needsAttention: outboundDispatches.needsAttention,
        deliveryContradiction: outboundDispatches.deliveryContradiction,
        submittedAt: outboundDispatches.submittedAt,
        lastStatusAt: outboundDispatches.lastStatusAt,
      })
      .from(messages)
      .leftJoin(
        outboundDispatches,
        and(
          eq(outboundDispatches.tenantId, messages.tenantId),
          eq(outboundDispatches.messageId, messages.id),
        ),
      )
      .where(and(eq(messages.tenantId, tenantId), eq(messages.id, messageId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      conversationId: row.conversationId,
      connectionId: row.connectionId,
      direction: row.direction,
      authorKind: row.authorKind,
      authorMembershipId: row.authorMembershipId,
      contentKind: row.contentKind,
      body: row.body,
      declaredMimeType: row.declaredMimeType,
      providerContentType: row.providerContentType,
      quotedProviderMessageId: row.quotedProviderMessageId,
      occurredAt: row.occurredAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      delivery: mapDelivery(row),
    };
  }
}
