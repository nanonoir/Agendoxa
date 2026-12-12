import { customers } from '@agendoxa/database';
import { and, eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  CustomerIdentity,
  ResolvedCustomerIdentity,
} from '../../../contracts/customer-identity.js';
import { insertCustomerInScope } from './drizzle-customer-writes.js';

export class DrizzleCustomerIdentity implements CustomerIdentity {
  async resolveOrCreateForSender(
    scope: TransactionScope,
    {
      tenantId,
      existingCustomerId,
      verifiedPhoneE164,
      now,
    }: Parameters<CustomerIdentity['resolveOrCreateForSender']>[1],
  ): Promise<ResolvedCustomerIdentity> {
    const tx = tenantTransactionOf(scope, tenantId);
    const tenant = eq(customers.tenantId, tenantId);
    const fields = {
      customerId: customers.id,
      phone: customers.phone,
      deletionStatus: customers.deletionStatus,
    };

    const findByPhone = async (phone: string) => {
      const [customer] = await tx
        .select(fields)
        .from(customers)
        .where(and(tenant, eq(customers.phone, phone)));
      return customer;
    };

    if (existingCustomerId) {
      const linked = and(tenant, eq(customers.id, existingCustomerId));
      const [customer] = await tx.select(fields).from(customers).where(linked);
      if (!customer) throw new Error('Linked customer is missing from tenant');

      const { customerId, deletionStatus, phone } = customer;
      const result = { customerId, deletionStatus, phoneConflict: false };
      if (!verifiedPhoneE164 || phone === verifiedPhoneE164) return result;
      if (phone !== null || (await findByPhone(verifiedPhoneE164))) {
        return { ...result, phoneConflict: true };
      }
      if (deletionStatus !== 'EXECUTED') {
        await tx
          .update(customers)
          .set({ phone: verifiedPhoneE164, updatedAt: now })
          .where(linked);
      }
      return result;
    }

    if (verifiedPhoneE164) {
      const customer = await findByPhone(verifiedPhoneE164);
      if (customer) {
        return {
          customerId: customer.customerId,
          deletionStatus: customer.deletionStatus,
          phoneConflict: false,
        };
      }
    }

    const customerId = await insertCustomerInScope(scope, tenantId, {
      fullName: null,
      phone: verifiedPhoneE164 ?? null,
      createdAt: now,
      updatedAt: now,
    });
    if (customerId)
      return { customerId, deletionStatus: 'NONE', phoneConflict: false };

    const concurrent =
      verifiedPhoneE164 && (await findByPhone(verifiedPhoneE164));
    if (!concurrent)
      throw new Error('Could not resolve concurrent customer insert');
    return {
      customerId: concurrent.customerId,
      deletionStatus: concurrent.deletionStatus,
      phoneConflict: false,
    };
  }
}
