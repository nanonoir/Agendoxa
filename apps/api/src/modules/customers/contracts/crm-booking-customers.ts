import type { RemainderWalkInRequest } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export type BookingCustomerRestriction = 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT';

export interface CrmBookingCustomers {
  resolve(
    scope: TransactionScope,
    tenantId: string,
    customer: RemainderWalkInRequest['customer'],
  ): Promise<{
    customerId: string;
    restriction: BookingCustomerRestriction;
  }>;
}

export class BookingCustomerRefused extends Error {
  constructor(
    readonly reason: 'not_found' | 'phone_already_registered' | 'invalid_name',
  ) {
    super(reason);
  }
}
