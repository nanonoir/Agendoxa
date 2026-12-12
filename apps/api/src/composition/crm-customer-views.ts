import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CustomerListQuery } from '@agendoxa/shared';
import {
  CUSTOMER_BOOKING_INDICATORS,
  type CustomerBookingIndicators,
} from '../modules/bookings/contracts/customer-booking-indicators.js';
import {
  CUSTOMER_READS,
  type CustomerReads,
} from '../modules/customers/contracts/customer-reads.js';

@Injectable()
export class CrmCustomerViews {
  constructor(
    @Inject(CUSTOMER_READS) private readonly customers: CustomerReads,
    @Inject(CUSTOMER_BOOKING_INDICATORS)
    private readonly bookings: CustomerBookingIndicators,
  ) {}

  async list(tenantId: string, query: CustomerListQuery) {
    const { items, nextCursor } = await this.customers.list(tenantId, query);
    const problematic = await this.bookings.readProblematicCustomerIds(
      tenantId,
      items.map(({ id }) => id),
    );
    return {
      items: items.map((item) => ({
        ...item,
        problematic: problematic.has(item.id),
      })),
      nextCursor,
    };
  }

  async get(tenantId: string, customerId: string) {
    const customer = await this.customers.get(tenantId, customerId);
    if (!customer) throw new NotFoundException();
    const indicators = await this.bookings.readIndicators(
      tenantId,
      customer.id,
    );
    return { ...customer, indicators };
  }

  async listRestrictions(tenantId: string, customerId: string) {
    const items = await this.customers.listRestrictions(tenantId, customerId);
    if (!items) throw new NotFoundException();
    return { items };
  }
}
