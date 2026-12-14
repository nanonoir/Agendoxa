// Narrow view of the durable commercial results that still lack their internal
// CRM notice (NOT-01, AGT-03b). The `PendingBookingNotices` contract of
// `bookings` satisfies it structurally.

import type { InternalOperationNotice } from '../../modules/notifications/contracts/internal-operation-notices.js';
import type { TransactionScope } from '../../platform/transactions/transaction-runner.js';

export interface PendingOperationNotices {
  /** Oldest first. Returns only facts not yet acknowledged. */
  listPending(
    scope: TransactionScope,
    input: { readonly tenantId: string; readonly limit: number },
  ): Promise<readonly InternalOperationNotice[]>;

  /** Acknowledges durable projections. Repeated or unknown IDs have no effect. */
  markProjected(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly operationIds: readonly string[];
    },
  ): Promise<void>;
}

/** Bound to the `bookings` operation results; `null` disables projection. */
export const PENDING_OPERATION_NOTICES = Symbol('PENDING_OPERATION_NOTICES');
