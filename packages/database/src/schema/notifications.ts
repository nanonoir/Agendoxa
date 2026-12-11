import {
  foreignKey,
  index,
  pgEnum,
  pgTable,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { bookings } from './bookings.js';
import { tenants } from './identity.js';

export const internalNoticeOperation = pgEnum('internal_notice_operation', [
  'CREATE',
  'CANCEL',
  'RESCHEDULE',
]);

// Internal CRM notice of a committed automatic booking operation (NOT-01,
// CON-03 §4.4). Identity is `(tenant_id, operation_id)`. It is not a provider
// `NotificationAttempt`: no phone, connection, transport or read state.
// Millisecond precision matches the `Instant` contract and the page cursor.
export const internalNotices = pgTable(
  'internal_notices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'restrict' }),
    operationId: uuid('operation_id').notNull(),
    bookingId: uuid('booking_id').notNull(),
    operation: internalNoticeOperation('operation').notNull(),
    confirmedAt: timestamp('confirmed_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    recordedAt: timestamp('recorded_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
  },
  (t) => [
    unique('internal_notices_tenant_operation_key').on(
      t.tenantId,
      t.operationId,
    ),
    foreignKey({
      name: 'internal_notices_booking_same_tenant_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }).onDelete('restrict'),
    index('internal_notices_tenant_confirmed_idx').on(
      t.tenantId,
      t.confirmedAt,
      t.id,
    ),
  ],
);
