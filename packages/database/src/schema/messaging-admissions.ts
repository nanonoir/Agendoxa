import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.js';
import { conversationBatches } from './messaging.js';

/**
 * Conversational mutations admitted by Messaging (AGT-02 Q3), separate from the
 * result Bookings records. A row says a command may run and be recovered; it is
 * neither customer proof of accepted terms nor evidence that anything committed.
 */
export const conversationAdmissions = pgTable(
  'conversation_admissions',
  {
    tenantId: uuid('tenant_id').notNull(),
    requesterId: uuid('requester_id').notNull(),
    command: text('command').notNull(),
    operationId: uuid('operation_id').notNull(),
    inputFingerprint: text('input_fingerprint').notNull(),
    connectionId: uuid('connection_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    sourceMessageIds: jsonb('source_message_ids').$type<string[]>().notNull(),
    controlRevision: text('control_revision').notNull(),
    admittedAt: timestamp('admitted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'conversation_admissions_pk',
      columns: [t.tenantId, t.requesterId, t.command, t.operationId],
    }),
    unique('conversation_admissions_intent_key').on(
      t.tenantId,
      t.conversationId,
      t.batchId,
      t.command,
      t.inputFingerprint,
    ),
    foreignKey({
      name: 'conversation_admissions_batch_same_conv_fk',
      columns: [t.tenantId, t.conversationId, t.batchId],
      foreignColumns: [
        conversationBatches.tenantId,
        conversationBatches.conversationId,
        conversationBatches.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'conversation_admissions_requester_same_tenant_fk',
      columns: [t.tenantId, t.requesterId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('restrict'),
    // Widen only together with the persisted proof the other commands require.
    check(
      'conversation_admissions_command_without_proof',
      sql`${t.command} = 'createHold'`,
    ),
    check(
      'conversation_admissions_sources_nonempty',
      sql`CASE WHEN jsonb_typeof(${t.sourceMessageIds}) = 'array' THEN jsonb_array_length(${t.sourceMessageIds}) > 0 ELSE false END`,
    ),
  ],
);
