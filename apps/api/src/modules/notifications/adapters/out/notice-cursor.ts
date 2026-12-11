import {
  instantSchema,
  uuidSchema,
  type AutomaticBookingOperation,
} from '@agendoxa/shared';
import { InvalidNoticeCursorError } from '../../application/ports/internal-notice-store.js';

// Page cursor shared by the `InternalNoticeStore` adapters. It is bound to the
// filters it was issued for.

export interface NoticeCursorPosition {
  readonly confirmedAt: string;
  readonly id: string;
}

interface NoticeFilters {
  readonly operation?: AutomaticBookingOperation;
  readonly bookingId?: string;
}

function filterKeyOf({ operation, bookingId }: NoticeFilters): string {
  return `${operation ?? '*'}|${bookingId ?? '*'}`;
}

export function encodeNoticeCursor(
  { confirmedAt, id }: NoticeCursorPosition,
  filters: NoticeFilters,
): string {
  return Buffer.from(
    JSON.stringify({ confirmedAt, id, filterKey: filterKeyOf(filters) }),
    'utf8',
  ).toString('base64url');
}

export function decodeNoticeCursor(
  raw: string,
  filters: NoticeFilters,
): NoticeCursorPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidNoticeCursorError();
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new InvalidNoticeCursorError();
  }
  const { confirmedAt, id, filterKey } = parsed as Record<string, unknown>;
  const instant = instantSchema.safeParse(confirmedAt);
  const noticeId = uuidSchema.safeParse(id);
  if (
    !instant.success ||
    !noticeId.success ||
    filterKey !== filterKeyOf(filters)
  ) {
    throw new InvalidNoticeCursorError();
  }
  return { confirmedAt: instant.data, id: noticeId.data };
}
