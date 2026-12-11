import type {
  BookingDetail,
  BookingEvent,
  BookingListQuery,
  BookingStatus,
  BookingSummary,
} from '@agendoxa/shared';
import type { TenantContext } from '../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const BOOKING_NO_SHOW_COUNTS = Symbol('BOOKING_NO_SHOW_COUNTS');

export interface BookingNoShowCounts {
  countNoShows(tenantId: string, requesterId: string): Promise<number>;
}

export const BOOKING_READS = Symbol('BOOKING_READS');

export interface BookingReadRecord {
  readonly id: string;
  readonly customerId: string;
  readonly serviceId: string;
  readonly resourceId: string;
  readonly status: BookingStatus;
  readonly origin: BookingSummary['origin'];
  readonly attendeeName: string | null;
  readonly attendeePhone: string | null;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly agreedPrice: string;
  readonly requiredDeposit: string | null;
  readonly holdExpiresAt: Date | null;
  readonly noticeMinutes: number;
  readonly depositRefundPolicy: BookingDetail['depositRefundPolicy'];
  readonly blockedException: boolean;
  readonly depositException: boolean;
  readonly createdByMembershipId: string | null;
  readonly cancelReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AgendaBookingSelection {
  readonly resourceIds: readonly string[];
  readonly from: Date;
  readonly to: Date;
}

export interface BookingReads {
  list(
    context: TenantContext,
    query: BookingListQuery,
  ): Promise<{
    items: readonly BookingReadRecord[];
    nextCursor: string | null;
  }>;
  get(context: TenantContext, id: string): Promise<BookingReadRecord | null>;
  getInScope(
    scope: TransactionScope,
    tenantId: string,
    id: string,
  ): Promise<BookingReadRecord | null>;
  listForAgenda(
    context: TenantContext,
    selection: AgendaBookingSelection,
  ): Promise<readonly BookingReadRecord[]>;
  listEvents(
    context: TenantContext,
    id: string,
  ): Promise<readonly BookingEvent[] | null>;
}

export class InvalidBookingCursorError extends Error {
  constructor() {
    super('Invalid booking cursor for this search');
    this.name = 'InvalidBookingCursorError';
  }
}
