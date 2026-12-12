import type {
  CreateCustomerRequest,
  UpdateCustomerRequest,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CUSTOMER_WRITES = Symbol('CUSTOMER_WRITES');

export interface CustomerWrites {
  createInScope(
    scope: TransactionScope,
    tenantId: string,
    input: CreateCustomerRequest,
  ): Promise<string>;
  updateInScope(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
    input: UpdateCustomerRequest,
  ): Promise<string>;
}

export class CustomerWriteRefused extends Error {
  constructor(
    readonly reason:
      'not_found' | 'phone_change_not_supported' | 'phone_already_registered',
  ) {
    super(reason);
  }
}
