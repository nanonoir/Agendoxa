import type { CreateCustomerRequest, RestrictionKind } from '@agendoxa/shared';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';

export const CRM_BOOKING_CUSTOMERS = Symbol('CRM_BOOKING_CUSTOMERS');

export type BookingCustomerRestriction = RestrictionKind | 'NONE';

export interface CrmBookingCustomers {
  resolve(
    scope: TransactionScope,
    tenantId: string,
    customer: { customerId: string } | { newCustomer: CreateCustomerRequest },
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
