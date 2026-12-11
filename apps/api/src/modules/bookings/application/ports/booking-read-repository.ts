import type { BookingEvent, BookingListQuery } from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  AgendaBookingSelection,
  BookingReadRecord,
} from '../../contracts/booking-reads.js';

import type {
  OwnBooking,
  OwnBookingsQuery,
} from '../../contracts/own-bookings.js';

export type OwnBookingRow = Pick<
  BookingReadRecord,
  'id' | 'serviceId' | 'resourceId' | 'startAt' | 'endAt' | 'attendeeName'
> & { readonly status: OwnBooking['status'] };

export interface CompletedVisitGroup {
  readonly serviceId: string;
  readonly resourceId: string;
  readonly count: number;
  readonly lastVisitAt: string;
}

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
  find(
    tenantId: string,
    id: string,
    scope?: TransactionScope,
  ): Promise<BookingReadRecord | null>;
  findForAgenda(
    tenantId: string,
    selection: AgendaBookingSelection,
  ): Promise<readonly BookingReadRecord[]>;
  findOwnBookings(
    query: OwnBookingsQuery,
    now: Date,
  ): Promise<readonly OwnBookingRow[]>;
  findCompletedVisitGroups(
    query: OwnBookingsQuery & { readonly resourceIds: readonly string[] },
  ): Promise<readonly CompletedVisitGroup[]>;
  findEvents(
    tenantId: string,
    id: string,
  ): Promise<readonly BookingEvent[] | null>;
}
