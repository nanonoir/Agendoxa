// PostgreSQL / Drizzle implementation of `InternalNoticeStore` (NOT-01,
// CON-03 §4.4). It runs outside the booking transaction on purpose: a
// publication failure never blocks or reverts the committed booking.

import { internalNotices, type DatabaseConnection } from '@agendoxa/database';
import { and, desc, eq, lt, or } from 'drizzle-orm';
import { DependencyUnavailableError } from '../../../../../platform/errors/dependency-unavailable.js';
import type {
  InternalNoticeStore,
  ListInternalNoticesStorePage,
  ListInternalNoticesStoreQuery,
  UpsertInternalNoticeResult,
} from '../../../application/ports/internal-notice-store.js';
import type {
  InternalNoticeRecord,
  InternalOperationNotice,
} from '../../../contracts/internal-operation-notices.js';
import { decodeNoticeCursor, encodeNoticeCursor } from '../notice-cursor.js';

/** Keeps no `cause`: the driver error carries SQL and parameters. */
export class InternalNoticeStoreError extends DependencyUnavailableError {
  override readonly name = 'InternalNoticeStoreError';

  constructor() {
    super('Internal notice store operation did not complete');
  }
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new InternalNoticeStoreError();
  }
}

function toRecord(
  row: typeof internalNotices.$inferSelect,
): InternalNoticeRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    operationId: row.operationId,
    bookingId: row.bookingId,
    operation: row.operation,
    confirmedAt: row.confirmedAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
  };
}

export class DrizzleInternalNoticeStore implements InternalNoticeStore {
  constructor(private readonly connection: DatabaseConnection) {}

  upsert(
    notice: InternalOperationNotice,
    recordedAt: string,
  ): Promise<UpsertInternalNoticeResult> {
    return guarded(async () => {
      const { db } = this.connection;
      const [created] = await db
        .insert(internalNotices)
        .values({
          tenantId: notice.tenantId,
          operationId: notice.operationId,
          bookingId: notice.bookingId,
          operation: notice.operation,
          confirmedAt: new Date(notice.confirmedAt),
          recordedAt: new Date(recordedAt),
        })
        .onConflictDoNothing({
          target: [internalNotices.tenantId, internalNotices.operationId],
        })
        .returning();
      if (created) return { kind: 'created', record: toRecord(created) };

      // A conflicting insert has committed by now and notices are not deleted.
      const [existing] = await db
        .select()
        .from(internalNotices)
        .where(
          and(
            eq(internalNotices.tenantId, notice.tenantId),
            eq(internalNotices.operationId, notice.operationId),
          ),
        );
      if (!existing) throw new Error('Internal notice was not stored');
      return { kind: 'existing', record: toRecord(existing) };
    });
  }

  async listByTenant(
    query: ListInternalNoticesStoreQuery,
  ): Promise<ListInternalNoticesStorePage> {
    const after = query.cursor
      ? decodeNoticeCursor(query.cursor, query)
      : undefined;
    const afterAt = after ? new Date(after.confirmedAt) : undefined;

    const rows = await guarded(() =>
      this.connection.db
        .select()
        .from(internalNotices)
        .where(
          and(
            eq(internalNotices.tenantId, query.tenantId),
            query.operation
              ? eq(internalNotices.operation, query.operation)
              : undefined,
            query.bookingId
              ? eq(internalNotices.bookingId, query.bookingId)
              : undefined,
            after && afterAt
              ? or(
                  lt(internalNotices.confirmedAt, afterAt),
                  and(
                    eq(internalNotices.confirmedAt, afterAt),
                    lt(internalNotices.id, after.id),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(desc(internalNotices.confirmedAt), desc(internalNotices.id))
        .limit(query.limit + 1),
    );

    const items = rows.slice(0, query.limit).map(toRecord);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > query.limit && last
          ? encodeNoticeCursor(last, query)
          : null,
    };
  }
}
