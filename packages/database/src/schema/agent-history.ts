import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  uuid,
} from 'drizzle-orm/pg-core';
import { conversationBatches } from './messaging.js';

/** Frozen model-facing projection; never retained independently of its batch. */
export const agentBatchHistories = pgTable(
  'agent_batch_histories',
  {
    tenantId: uuid('tenant_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    requesterId: uuid('requester_id').notNull(),
    projection: jsonb('projection').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.batchId] }),
    foreignKey({
      name: 'agent_batch_histories_batch_same_tenant_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [conversationBatches.tenantId, conversationBatches.id],
    }).onDelete('cascade'),
    check(
      'agent_batch_histories_projection_nonempty',
      sql`CASE WHEN jsonb_typeof(${t.projection}) = 'array' THEN jsonb_array_length(${t.projection}) > 0 ELSE false END`,
    ),
  ],
);
