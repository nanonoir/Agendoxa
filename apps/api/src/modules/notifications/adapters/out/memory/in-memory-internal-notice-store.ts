import { randomUUID } from 'node:crypto';
import { DependencyUnavailableError } from '../../../../../platform/errors/dependency-unavailable.js';
import type {
  InternalNoticeRecord,
  InternalOperationNotice,
} from '../../../contracts/internal-operation-notices.js';
import type {
  InternalNoticeStore,
  ListInternalNoticesStorePage,
  ListInternalNoticesStoreQuery,
  UpsertInternalNoticeResult,
} from '../../../application/ports/internal-notice-store.js';
import { decodeNoticeCursor, encodeNoticeCursor } from '../notice-cursor.js';

/** Descending by confirmedAt (instant), then id descending for tie-breaking. */
function compareNoticesDescending(
  a: Pick<InternalNoticeRecord, 'confirmedAt' | 'id'>,
  b: Pick<InternalNoticeRecord, 'confirmedAt' | 'id'>,
): number {
  const timeDiff = Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt);
  if (timeDiff !== 0) return timeDiff;
  return b.id.localeCompare(a.id);
}

/**
 * In-memory implementation of `InternalNoticeStore` for NOT-01 unit, contract,
 * and HTTP tests before PostgreSQL persistence is coordinated.
 *
 * Enforces tenant-scoped deduplication on `(tenantId, operationId)` and
 * supports `snapshot()` / `fromSnapshot()` to verify restart + replay recovery.
 */
export class InMemoryInternalNoticeStore implements InternalNoticeStore {
  private readonly byKey = new Map<string, InternalNoticeRecord>();
  private unavailable = false;

  constructor(
    initial: readonly InternalNoticeRecord[] = [],
    private readonly generateId: () => string = randomUUID,
  ) {
    for (const record of initial) {
      this.byKey.set(this.keyOf(record.tenantId, record.operationId), {
        ...record,
      });
    }
  }

  static fromSnapshot(
    records: readonly InternalNoticeRecord[],
    generateId: () => string = randomUUID,
  ): InMemoryInternalNoticeStore {
    return new InMemoryInternalNoticeStore(records, generateId);
  }

  snapshot(): InternalNoticeRecord[] {
    return [...this.byKey.values()].map((record) => ({ ...record }));
  }

  setUnavailable(value: boolean): void {
    this.unavailable = value;
  }

  upsert(
    notice: InternalOperationNotice,
    recordedAt: string,
  ): Promise<UpsertInternalNoticeResult> {
    if (this.unavailable) {
      return Promise.reject(
        new DependencyUnavailableError(
          'Internal notice store temporarily unavailable',
        ),
      );
    }
    const key = this.keyOf(notice.tenantId, notice.operationId);
    const existing = this.byKey.get(key);
    if (existing) {
      return Promise.resolve({ kind: 'existing', record: { ...existing } });
    }
    const record: InternalNoticeRecord = {
      id: this.generateId().toLowerCase(),
      tenantId: notice.tenantId,
      operationId: notice.operationId,
      bookingId: notice.bookingId,
      operation: notice.operation,
      confirmedAt: notice.confirmedAt,
      recordedAt,
    };
    this.byKey.set(key, record);
    return Promise.resolve({ kind: 'created', record: { ...record } });
  }

  listByTenant(
    query: ListInternalNoticesStoreQuery,
  ): Promise<ListInternalNoticesStorePage> {
    if (this.unavailable) {
      return Promise.reject(
        new DependencyUnavailableError(
          'Internal notice store temporarily unavailable',
        ),
      );
    }
    const after = query.cursor
      ? decodeNoticeCursor(query.cursor, query)
      : undefined;

    const matching = [...this.byKey.values()]
      .filter((record) => {
        if (record.tenantId !== query.tenantId) return false;
        if (query.operation && record.operation !== query.operation) return false;
        if (query.bookingId && record.bookingId !== query.bookingId) return false;
        if (after && compareNoticesDescending(record, after) <= 0) return false;
        return true;
      })
      .sort(compareNoticesDescending);

    const hasMore = matching.length > query.limit;
    const pageItems = matching
      .slice(0, query.limit)
      .map((record) => ({ ...record }));
    const last = pageItems.at(-1);
    const nextCursor =
      hasMore && last ? encodeNoticeCursor(last, query) : null;

    return Promise.resolve({ items: pageItems, nextCursor });
  }

  private keyOf(tenantId: string, operationId: string): string {
    return `${tenantId}:${operationId}`;
  }
}
