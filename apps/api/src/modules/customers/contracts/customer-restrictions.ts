import type {
  ApplyRestrictionRequest,
  RemoveRestrictionRequest,
  Restriction,
  RestrictionKind,
} from '@agendoxa/shared';
import type { TenantContext } from '../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CUSTOMER_RESTRICTIONS = Symbol('CUSTOMER_RESTRICTIONS');

/** Scoped persistence for callers that have already authorized the command. */
export interface CustomerRestrictions {
  readActiveKind(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
  ): Promise<RestrictionKind | 'NONE'>;
  applyInScope(
    scope: TransactionScope,
    context: TenantContext,
    customerId: string,
    input: ApplyRestrictionRequest,
  ): Promise<Restriction>;
  removeInScope(
    scope: TransactionScope,
    context: TenantContext,
    customerId: string,
    input: RemoveRestrictionRequest,
  ): Promise<Restriction>;
}

export class CustomerRestrictionRefused extends Error {
  constructor(readonly reason: 'not_found' | 'no_active_restriction') {
    super(reason);
  }
}
