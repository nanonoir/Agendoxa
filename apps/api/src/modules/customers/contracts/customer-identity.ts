import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export interface ResolvedCustomerIdentity {
  readonly customerId: string;
  readonly deletionStatus: 'NONE' | 'REQUESTED' | 'EXECUTED';
  readonly phoneConflict: boolean;
}

export interface CustomerIdentity {
  /**
   * Resolves the customer within the caller's tenant transaction. A stored
   * link takes precedence over a provider-verified number. The caller owns
   * the links and persists them in the same scope.
   */
  resolveOrCreateForSender(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly verifiedPhoneE164?: string;
      readonly existingCustomerId?: string | null;
      readonly now: Date;
    },
  ): Promise<ResolvedCustomerIdentity>;
}

export const CUSTOMER_IDENTITY = Symbol('CUSTOMER_IDENTITY');
