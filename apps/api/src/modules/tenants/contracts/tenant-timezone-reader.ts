import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const TENANT_TIMEZONE_READER = Symbol('TENANT_TIMEZONE_READER');

export interface TenantTimezoneReader {
  read(scope: TransactionScope, tenantId: string): Promise<string>;
}

export const TENANT_DISPLAY_TIMEZONE_READER = Symbol(
  'TENANT_DISPLAY_TIMEZONE_READER',
);

export interface TenantDisplayTimezoneReader {
  readForTenant(tenantId: string): Promise<string>;
}
