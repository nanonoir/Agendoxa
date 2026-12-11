import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CUSTOMER_DELETION_REQUEST_RECORDER = Symbol(
  'CUSTOMER_DELETION_REQUEST_RECORDER',
);

export interface CustomerDeletionRequestRecorder {
  /**
   * Records a customer's deletion request without executing deletion
   * (BR-DAT-05 / DAT-01). Idempotent once already REQUESTED or EXECUTED.
   */
  recordDeletionRequestInScope(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly customerId: string;
      readonly now: Date;
    },
  ): Promise<{ readonly recorded: boolean }>;
}
