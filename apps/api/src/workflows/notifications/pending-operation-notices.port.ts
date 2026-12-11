// Narrow view of the durable commercial results that still lack their internal
// CRM notice (NOT-01, AGT-03b). It is structurally compatible with the
// `PendingBookingNotices` contract proposed by `bookings` (PR #254), which is
// not merged: no implementation is wired yet.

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

/** Bound to `null` until a commercial result source exists. */
export const PENDING_OPERATION_NOTICES = Symbol('PENDING_OPERATION_NOTICES');
