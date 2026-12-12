import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const TENANT_RESOURCE_ASSIGNMENT = Symbol('TENANT_RESOURCE_ASSIGNMENT');

export interface ResourceAssignmentState {
  readonly mode: 'PREFERENCE_ORDER' | 'ROTATION';
  readonly cursor: string | null;
}

export interface TenantResourceAssignment {
  read(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<ResourceAssignmentState>;
  setMode(
    scope: TransactionScope,
    tenantId: string,
    mode: ResourceAssignmentState['mode'],
  ): Promise<ResourceAssignmentState['mode']>;
  advanceRotation(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ): Promise<void>;
}
