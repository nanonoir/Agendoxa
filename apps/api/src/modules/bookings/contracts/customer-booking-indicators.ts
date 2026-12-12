import type { CustomerIndicators } from '@agendoxa/shared';

export const CUSTOMER_BOOKING_INDICATORS = Symbol(
  'CUSTOMER_BOOKING_INDICATORS',
);

export interface CustomerBookingIndicators {
  readIndicators(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerIndicators>;
  readProblematicCustomerIds(
    tenantId: string,
    customerIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
}
