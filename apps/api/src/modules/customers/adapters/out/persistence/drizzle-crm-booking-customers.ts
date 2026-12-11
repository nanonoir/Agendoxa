import { customers } from '@agendoxa/database';
import { and, eq, isNotNull } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  BookingCustomerRefused,
  type BookingCustomerRestriction,
  type CrmBookingCustomers,
} from '../../../contracts/crm-booking-customers.js';

export class DrizzleCrmBookingCustomers implements CrmBookingCustomers {
  constructor(
    private readonly restriction: (
      scope: TransactionScope,
      tenantId: string,
      customerId: string,
    ) => Promise<BookingCustomerRestriction>,
  ) {}

  async resolve(
    scope: TransactionScope,
    tenantId: string,
    input: Parameters<CrmBookingCustomers['resolve']>[2],
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    if ('customerId' in input) {
      const [customer] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, tenantId),
            eq(customers.id, input.customerId),
          ),
        );
      if (!customer) throw new BookingCustomerRefused('not_found');
      return {
        customerId: customer.id,
        restriction: await this.restriction(scope, tenantId, customer.id),
      };
    }

    const { fullName, phone } = input.newCustomer;
    if (!fullName.trim() || fullName.includes('\u0000')) {
      throw new BookingCustomerRefused('invalid_name');
    }
    const [customer] = await tx
      .insert(customers)
      .values({ tenantId, fullName, phone })
      .onConflictDoNothing({
        target: [customers.tenantId, customers.phone],
        where: isNotNull(customers.phone),
      })
      .returning({ id: customers.id });
    if (!customer) throw new BookingCustomerRefused('phone_already_registered');
    return { customerId: customer.id, restriction: 'NONE' as const };
  }
}
