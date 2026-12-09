import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const SERVICE_RESOURCE_COMPATIBILITY = Symbol(
  'SERVICE_RESOURCE_COMPATIBILITY',
);

export interface ServiceResourceSelection {
  tenantId: string;
  serviceId: string;
  resourceId: string;
}

export type ServiceResourceCompatibilityResult =
  | 'compatible'
  | 'not_found'
  | 'inactive_service'
  | 'inactive_resource'
  | 'incompatible_resource';

export interface ServiceResourceCompatibility {
  /** Checks both tenant-owned records and their link under the caller's guard. */
  check(
    scope: TransactionScope,
    selection: ServiceResourceSelection,
  ): Promise<ServiceResourceCompatibilityResult>;
}
