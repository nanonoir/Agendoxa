import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const PENDING_BOOKING_NOTICES = Symbol('PENDING_BOOKING_NOTICES');

export interface PendingBookingNotice {
  readonly version: '1.0';
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
  readonly operation: 'CREATE' | 'CANCEL' | 'RESCHEDULE';
  readonly confirmedAt: string;
}

export interface PendingBookingNotices {
  /** Oldest first, breaking ties by operation ID. Defaults to 100, capped at 500. */
  listPending(
    scope: TransactionScope,
    input: { readonly tenantId: string; readonly limit?: number },
  ): Promise<readonly PendingBookingNotice[]>;

  /** Acknowledge only durable projections. Repeated or unknown IDs have no effect. */
  markProjected(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly operationIds: readonly string[];
    },
  ): Promise<void>;
}
