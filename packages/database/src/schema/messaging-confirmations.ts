import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.js';
import {
  channelConnections,
  conversationArtifacts,
  conversationBatches,
  messages,
  outboundDispatches,
} from './messaging.js';

/**
 * Confirmations Messaging asked a customer for (AGT-02 Q3, INT-Q-03): what was
 * asked, of whom, how it was presented and, at most once, which admitted
 * operation consumed the reply.
 */
export const conversationConfirmations = pgTable(
  'conversation_confirmations',
  {
    tenantId: uuid('tenant_id').notNull(),
    confirmationId: uuid('confirmation_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    requesterId: uuid('requester_id').notNull(),
    /** Batch that issued the confirmation, not the one that replies to it. */
    batchId: uuid('batch_id').notNull(),
    command: text('command').notNull(),
    action: jsonb('action').notNull(),
    termsFingerprint: text('terms_fingerprint').notNull(),
    lateAcceptanceId: uuid('late_acceptance_id'),
    lateNotice: text('late_notice'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    artifactId: uuid('artifact_id'),
    presentedText: text('presented_text'),
    dispatchId: uuid('dispatch_id'),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    consumedOperationId: uuid('consumed_operation_id'),
    consumedMessageId: uuid('consumed_message_id'),
  },
  (t) => [
    primaryKey({
      name: 'conversation_confirmations_pk',
      columns: [t.tenantId, t.confirmationId],
    }),
    unique('conversation_confirmations_late_acceptance_key').on(
      t.tenantId,
      t.lateAcceptanceId,
    ),
    index('conversation_confirmations_conv_idx').on(
      t.tenantId,
      t.conversationId,
      t.batchId,
    ),
    foreignKey({
      name: 'conversation_confirmations_batch_same_conv_fk',
      columns: [t.tenantId, t.conversationId, t.batchId],
      foreignColumns: [
        conversationBatches.tenantId,
        conversationBatches.conversationId,
        conversationBatches.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_confirmations_conn_same_tenant_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [channelConnections.tenantId, channelConnections.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_confirmations_requester_same_tenant_fk',
      columns: [t.tenantId, t.requesterId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_confirmations_artifact_same_batch_fk',
      columns: [t.tenantId, t.conversationId, t.batchId, t.artifactId],
      foreignColumns: [
        conversationArtifacts.tenantId,
        conversationArtifacts.conversationId,
        conversationArtifacts.batchId,
        conversationArtifacts.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_confirmations_dispatch_same_tenant_fk',
      columns: [t.tenantId, t.dispatchId],
      foreignColumns: [outboundDispatches.tenantId, outboundDispatches.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_confirmations_reply_same_tenant_fk',
      columns: [t.tenantId, t.consumedMessageId],
      foreignColumns: [messages.tenantId, messages.id],
    }).onDelete('restrict'),
    check(
      'conversation_confirmations_command',
      sql`${t.command} IN ('confirmHoldWithoutDeposit', 'cancelOwnBooking', 'rescheduleOwnBooking') AND ${t.action} ->> 'command' IS NOT DISTINCT FROM ${t.command}`,
    ),
    check(
      'conversation_confirmations_terms_sha256',
      sql`${t.termsFingerprint} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'conversation_confirmations_late_pair',
      sql`(${t.lateAcceptanceId} IS NULL) = (${t.lateNotice} IS NULL)`,
    ),
    check(
      'conversation_confirmations_presentation',
      sql`(${t.artifactId} IS NULL) = (${t.presentedText} IS NULL) AND (${t.dispatchId} IS NULL OR ${t.artifactId} IS NOT NULL)`,
    ),
    check(
      'conversation_confirmations_consumption',
      sql`num_nulls(${t.consumedAt}, ${t.consumedOperationId}, ${t.consumedMessageId}) IN (0, 3) AND (${t.consumedAt} IS NULL OR (${t.supersededAt} IS NULL AND ${t.dispatchId} IS NOT NULL))`,
    ),
  ],
);
