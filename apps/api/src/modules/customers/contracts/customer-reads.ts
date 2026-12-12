import type {
  CustomerDetail,
  CustomerListQuery,
  CustomerSummary,
  Restriction,
} from '@agendoxa/shared';

export const CUSTOMER_READS = Symbol('CUSTOMER_READS');

export interface CustomerReads {
  list(
    tenantId: string,
    query: CustomerListQuery,
  ): Promise<{
    items: Omit<CustomerSummary, 'problematic'>[];
    nextCursor: string | null;
  }>;
  get(
    tenantId: string,
    customerId: string,
  ): Promise<Omit<CustomerDetail, 'indicators'> | null>;
  listRestrictions(
    tenantId: string,
    customerId: string,
  ): Promise<Restriction[] | null>;
}

export class InvalidCustomerCursorError extends Error {
  constructor() {
    super('Invalid customer cursor');
  }
}
