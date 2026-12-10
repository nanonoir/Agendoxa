import type { BookingEvent, BookingListQuery } from '@agendoxa/shared';
import type {
  AgendaBookingSelection,
  BookingReadRecord,
} from '../../contracts/booking-reads.js';

export type BookingFilters = Omit<BookingListQuery, 'cursor' | 'limit'>;

export interface BookingPosition {
  readonly startAt: string;
  readonly id: string;
}

export interface BookingSearchRow {
  readonly record: BookingReadRecord;
  readonly cursorStartAt: string;
}

export interface BookingReadRepository {
  findPage(
    tenantId: string,
    filters: BookingFilters,
    limit: number,
    after: BookingPosition | null,
  ): Promise<readonly BookingSearchRow[]>;
  find(tenantId: string, id: string): Promise<BookingReadRecord | null>;
  findForAgenda(
    tenantId: string,
    selection: AgendaBookingSelection,
  ): Promise<readonly BookingReadRecord[]>;
  findEvents(
    tenantId: string,
    id: string,
  ): Promise<readonly BookingEvent[] | null>;
}
