import type { BookingDetail, EffectiveBookingPolicy } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import type { BookingCancellation } from './booking-cancellation.js';

export interface RescheduleWrite {
  readonly tenantId: string;
  readonly bookingId: string;
  readonly claimId: string;
  readonly serviceId: string;
  readonly agreedPrice: string;
  readonly noticeMinutes: number;
  readonly depositRefundPolicy: EffectiveBookingPolicy['depositRefundPolicy'];
  readonly at: Date;
}

export interface BookingReschedule extends Pick<BookingCancellation, 'lock'> {
  countMoves(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ): Promise<number>;
  stageMove(scope: TransactionScope, write: RescheduleWrite): Promise<void>;
  appendMove(
    scope: TransactionScope,
    input: {
      tenantId: string;
      bookingId: string;
      at: Date;
      memberId: string | null;
      cause: 'CUSTOMER_REQUEST' | 'BUSINESS_OPERATIONAL';
      late: boolean;
      exception?: { reason: string; limit: boolean; late: boolean };
    },
  ): Promise<void>;
}

/** Compose customer, catalog and financial read facts above their owners, on the write scope. */
export interface RescheduleBookingDetail {
  read(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ): Promise<{ booking: BookingDetail; currency: string }>;
}
