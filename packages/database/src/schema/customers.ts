import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenantMemberships, tenants } from './identity.js';

export const contactPreference = pgEnum('contact_preference', [
  'UNSET',
  'ACCEPTED',
  'REFUSED',
]);
export const deletionStatus = pgEnum('deletion_status', [
  'NONE',
  'REQUESTED',
  'EXECUTED',
]);

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    fullName: text('full_name'),
    phone: text('phone'),
    reminderPreference: contactPreference('reminder_preference')
      .notNull()
      .default('UNSET'),
    waitlistPreference: contactPreference('waitlist_preference')
      .notNull()
      .default('UNSET'),
    deletionStatus: deletionStatus('deletion_status').notNull().default('NONE'),
    deletionRequestedAt: timestamp('deletion_requested_at', {
      withTimezone: true,
    }),
    deletionDueAt: timestamp('deletion_due_at', { withTimezone: true }),
    anonymizedAt: timestamp('anonymized_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('customers_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('customers_tenant_phone_key')
      .on(t.tenantId, t.phone)
      .where(sql`${t.phone} IS NOT NULL`),
    check(
      'customers_phone_e164',
      sql`${t.phone} IS NULL OR ${t.phone} ~ '^[+][1-9][0-9]{1,14}$'`,
    ),
    check(
      'customers_deletion_dates_required',
      sql`${t.deletionStatus} = 'NONE' OR (${t.deletionRequestedAt} IS NOT NULL AND ${t.deletionDueAt} IS NOT NULL AND ${t.deletionDueAt} >= ${t.deletionRequestedAt})`,
    ),
    check(
      'customers_anonymization_recorded',
      sql`${t.deletionStatus} <> 'EXECUTED' OR (${t.anonymizedAt} IS NOT NULL AND ${t.phone} IS NULL)`,
    ),
  ],
);

export const customerRestrictionKind = pgEnum('customer_restriction_kind', [
  'BLOCKED',
  'FULL_PREPAYMENT',
]);

export const customerRestrictions = pgTable(
  'customer_restrictions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    kind: customerRestrictionKind('kind').notNull(),
    reason: text('reason').notNull(),
    appliedByMembershipId: uuid('applied_by_membership_id').notNull(),
    effectiveFrom: timestamp('effective_from', { withTimezone: true })
      .notNull()
      .defaultNow(),
    effectiveTo: timestamp('effective_to', { withTimezone: true }),
    removedByMembershipId: uuid('removed_by_membership_id'),
    removalReason: text('removal_reason'),
  },
  (t) => [
    foreignKey({
      name: 'customer_restrictions_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'customer_restrictions_applied_by_fk',
      columns: [t.tenantId, t.appliedByMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'customer_restrictions_removed_by_fk',
      columns: [t.tenantId, t.removedByMembershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('restrict'),
    uniqueIndex('customer_restrictions_active_key')
      .on(t.tenantId, t.customerId)
      .where(sql`${t.effectiveTo} IS NULL`),
    index('customer_restrictions_history_idx').on(
      t.tenantId,
      t.customerId,
      t.effectiveFrom.desc(),
      t.id.desc(),
    ),
    check('customer_restrictions_reason', sql`${t.reason} ~ '[^[:space:]]'`),
    check(
      'customer_restrictions_closure',
      sql`(
        ${t.effectiveTo} IS NULL AND ${t.removedByMembershipId} IS NULL AND ${t.removalReason} IS NULL
      ) OR (
        ${t.effectiveTo} IS NOT NULL AND ${t.effectiveTo} >= ${t.effectiveFrom}
        AND ${t.removedByMembershipId} IS NOT NULL
        AND ${t.removalReason} IS NOT NULL AND ${t.removalReason} ~ '[^[:space:]]'
      )`,
    ),
  ],
);
