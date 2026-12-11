import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants, users } from './identity.js';

// Replay records of PLT-01 (API-DM-10): platform storage, separate from domain
// idempotency keys. A row holds only an allowlisted result (status and JSON
// body or problem issues) and a fingerprint, never a request body, a header, a
// session or a credential. It is written in the same transaction as the effect.
export const httpIdempotencyRecords = pgTable(
  'http_idempotency_records',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    operation: text('operation').notNull(),
    key: text('key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: jsonb('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({
      name: 'http_idempotency_records_pkey',
      columns: [t.tenantId, t.userId, t.operation, t.key],
    }),
    index('http_idempotency_records_expires_at_idx').on(t.expiresAt),
    check(
      'http_idempotency_records_key_format',
      sql`${t.key} ~ '^[A-Za-z0-9_-]{16,128}$'`,
    ),
    check(
      'http_idempotency_records_fingerprint_format',
      sql`${t.fingerprint} ~ '^[0-9a-f]{64}$'`,
    ),
    // Final answers only: 5xx and `resource_busy` are never stored.
    check(
      'http_idempotency_records_status_final',
      sql`${t.responseStatus} BETWEEN 200 AND 499 AND ${t.responseStatus} <> 408`,
    ),
  ],
);
