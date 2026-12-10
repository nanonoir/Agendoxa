import type { BookingStatus, LateChangeNotice } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export interface CancellationTarget {
  readonly id: string;
  readonly customerId: string;
  readonly serviceId: string;
  readonly agreedPrice: string;
  readonly depositException: boolean;
  readonly status: BookingStatus;
  readonly holdExpiresAt: Date | null;
  readonly requiredDeposit: string | null;
  readonly noticeMinutes: number;
  readonly depositRefundPolicy: LateChangeNotice['depositRefundPolicy'];
  readonly claim: {
    readonly id: string;
    readonly resourceId: string;
    readonly startAt: Date;
    readonly endAt: Date;
    readonly status: 'ACTIVE' | 'CLOSED';
  } | null;
}

export interface CancelBookingWrite {
  readonly tenantId: string;
  readonly target: CancellationTarget & {
    claim: NonNullable<CancellationTarget['claim']>;
  };
  readonly now: Date;
  readonly cause: 'CUSTOMER_REQUEST' | 'BUSINESS_OPERATIONAL';
  readonly reason: string | null;
  readonly memberId: string | null;
  readonly late: boolean;
  readonly adminExceptionReason: string | null;
}

export interface BookingCancellation {
  lock(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ): Promise<CancellationTarget | null>;
  cancel(scope: TransactionScope, input: CancelBookingWrite): Promise<void>;
}

export interface LateBookingChangeFact {
  readonly id: string;
  readonly bookingId: string;
  readonly occurredAt: Date;
  readonly kind: 'LATE_CANCELLATION' | 'LATE_RESCHEDULE';
}

export interface LateBookingChangeReader {
  listLateChanges(
    tenantId: string,
    requesterId: string,
  ): Promise<readonly LateBookingChangeFact[]>;
}
