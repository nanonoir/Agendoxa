import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenantMemberships, tenants, users } from './identity.js';

export const auditActorKind = pgEnum('audit_actor_kind', [
  'MEMBER',
  'CUSTOMER',
  'SYSTEM',
  'OPERATOR',
]);
export const auditChannel = pgEnum('audit_channel', [
  'WHATSAPP',
  'CRM',
  'SYSTEM',
]);

// Both audit tables persist structured event fields only, not a payload.
// Regex literals are inlined with `sql.raw`: a bound parameter is not allowed
// in a CHECK constraint.
const actionFormat = String.raw`'^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$'`;
const operatorFormat = `'^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$'`;
const targetTypeFormat = `'^[A-Z][A-Z_]{1,39}$'`;

// Tenant `AuditEvent` (AUD-01, ERD AuditEvent). Append-only: SQL triggers in
// the custom part of migration 0009 reject UPDATE, DELETE and TRUNCATE.
// `target_id` is polymorphic: the writer verifies it against the event tenant.
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    action: text('action').notNull(),
    actorKind: auditActorKind('actor_kind').notNull(),
    actorMembershipId: uuid('actor_membership_id'),
    operatorId: text('operator_id'),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    channel: auditChannel('channel'),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'audit_events_actor_same_tenant_fk',
      columns: [t.tenantId, t.actorMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    index('audit_events_tenant_occurred_idx').on(t.tenantId, t.occurredAt),
    check(
      'audit_events_action_format',
      sql`${t.action} ~ ${sql.raw(actionFormat)}`,
    ),
    check(
      'audit_events_target_type_format',
      sql`${t.targetType} ~ ${sql.raw(targetTypeFormat)}`,
    ),
    check(
      'audit_events_operator_format',
      sql`${t.operatorId} IS NULL OR ${t.operatorId} ~ ${sql.raw(operatorFormat)}`,
    ),
    check(
      'audit_events_actor_attribution',
      sql`(${t.actorKind} = 'MEMBER' AND ${t.actorMembershipId} IS NOT NULL AND ${t.operatorId} IS NULL)
        OR (${t.actorKind} = 'OPERATOR' AND ${t.actorMembershipId} IS NULL AND ${t.operatorId} IS NOT NULL)
        OR (${t.actorKind} IN ('CUSTOMER', 'SYSTEM') AND ${t.actorMembershipId} IS NULL AND ${t.operatorId} IS NULL)`,
    ),
  ],
);

// Global operator actions (TEN-Q2): no tenant, never a synthetic one. Append
// only like `audit_events`. `target_id` is polymorphic and keeps history.
export const instanceAuditEvents = pgTable(
  'instance_audit_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    action: text('action').notNull(),
    operatorId: text('operator_id').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('instance_audit_events_occurred_idx').on(t.occurredAt),
    check(
      'instance_audit_events_action_format',
      sql`${t.action} ~ ${sql.raw(actionFormat)}`,
    ),
    check(
      'instance_audit_events_operator_format',
      sql`${t.operatorId} ~ ${sql.raw(operatorFormat)}`,
    ),
    check(
      'instance_audit_events_target_type_format',
      sql`${t.targetType} ~ ${sql.raw(targetTypeFormat)}`,
    ),
  ],
);

// Login security incident (BR-IAM-12): not an `AuditEvent`. One row per
// qualifying episode; `episode_id` is the durable dedupe key. It keeps an
// internal user reference only, never the email typed or the password.
export const loginSecurityIncidents = pgTable(
  'login_security_incidents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    episodeId: text('episode_id').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('login_security_incidents_user_idx').on(t.userId, t.occurredAt),
    check(
      'login_security_incidents_episode_format',
      sql`${t.episodeId} ~ '^[0-9a-f]{32}$'`,
    ),
  ],
);
