// Narrow customer-identity outbound port for messaging (T-2, BR-CLI-01/05).
// Implemented directly against PostgreSQL `customers` until CLI-01 (#96)
// publishes its `CustomersModule` facade, keeping messaging decoupled.

import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export type CustomerDeletionState = 'NONE' | 'REQUESTED' | 'EXECUTED';

export interface ResolvedCustomerIdentity {
  readonly customerId: string;
  readonly deletionStatus: CustomerDeletionState;
}

export interface CustomerIdentityPort {
  /**
   * Resolves or creates a tenant-scoped customer for an external sender under T-2:
   * - If `verifiedPhoneE164` is provided, unifies on `(tenantId, phone)` within the tenant.
   * - If `verifiedPhoneE164` is absent (e.g. `@lid`), reuses `existingCustomerId` if
   *   already linked or creates an isolated customer with `phone = null, fullName = null`.
   * - Never matches or merges customers by display/push name (BR-CLI-05).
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

  readDeletionStatus(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
  ): Promise<CustomerDeletionState | null>;
}

export const CUSTOMER_IDENTITY_PORT = Symbol('CUSTOMER_IDENTITY_PORT');
