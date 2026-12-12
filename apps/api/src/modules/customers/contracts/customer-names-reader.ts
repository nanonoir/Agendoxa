import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CUSTOMER_NAMES_READER = Symbol('CUSTOMER_NAMES_READER');

export interface CustomerNamesReader {
  readNames(
    tenantId: string,
    customerIds: readonly string[],
    scope?: TransactionScope,
  ): Promise<ReadonlyMap<string, string | null>>;
}
