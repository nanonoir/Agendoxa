import { createHash } from 'node:crypto';
import {
  instantSchema,
  uuidSchema,
  type BookingListQuery,
} from '@agendoxa/shared';
import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import {
  InvalidBookingCursorError,
  type AgendaBookingSelection,
  type BookingReads,
} from '../../contracts/booking-reads.js';
import type {
  BookingFilters,
  BookingPosition,
  BookingReadRepository,
} from '../ports/booking-read-repository.js';

// PostgreSQL timestamps retain microseconds even though the HTTP views use milliseconds.
const cursorInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

function readPosition(cursor: string, scope: string): BookingPosition {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor)
    throw new InvalidBookingCursorError();

  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InvalidBookingCursorError();
  }

  if (!Array.isArray(value) || value.length !== 3) {
    throw new InvalidBookingCursorError();
  }
  const [cursorScope, startAt, id]: unknown[] = value;
  if (
    cursorScope !== scope ||
    typeof startAt !== 'string' ||
    !cursorInstant.test(startAt) ||
    !instantSchema.safeParse(startAt.slice(0, -4) + 'Z').success ||
    typeof id !== 'string' ||
    !uuidSchema.safeParse(id).success
  ) {
    throw new InvalidBookingCursorError();
  }
  return { startAt, id };
}

export class ReadBookings implements BookingReads {
  constructor(private readonly repository: BookingReadRepository) {}

  async list(context: TenantContext, query: BookingListQuery) {
    const { tenantId } = context;
    const filters: BookingFilters = {
      customerId: query.customerId?.toLowerCase(),
      status: [...new Set(query.status)].sort(),
      from: query.from && new Date(query.from).toISOString(),
      to: query.to && new Date(query.to).toISOString(),
      sort: query.sort,
    };
    const scope = createHash('sha256')
      .update(JSON.stringify([tenantId.toLowerCase(), filters]))
      .digest('base64url');
    const after = query.cursor ? readPosition(query.cursor, scope) : null;
    const rows = await this.repository.findPage(
      tenantId,
      filters,
      query.limit + 1,
      after,
    );
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    const nextCursor =
      last && rows.length > query.limit
        ? Buffer.from(
            JSON.stringify([scope, last.cursorStartAt, last.record.id]),
          ).toString('base64url')
        : null;
    return { items: items.map(({ record }) => record), nextCursor };
  }

  get(context: TenantContext, id: string) {
    return this.repository.find(context.tenantId, id);
  }

  getInScope(scope: TransactionScope, tenantId: string, id: string) {
    return this.repository.find(tenantId, id, scope);
  }

  listForAgenda(context: TenantContext, selection: AgendaBookingSelection) {
    if (selection.resourceIds.length === 0) return Promise.resolve([]);
    return this.repository.findForAgenda(context.tenantId, selection);
  }

  async listEvents(context: TenantContext, id: string) {
    const events = await this.repository.findEvents(context.tenantId, id);
    if (events?.length === 0) throw new Error('Booking history is empty');
    return events;
  }
}
