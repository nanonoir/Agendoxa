import { customers } from '@agendoxa/database';
import type {
  CreateCustomerRequest,
  UpdateCustomerRequest,
} from '@agendoxa/shared';
import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  CustomerWriteRefused,
  type CustomerWrites,
} from '../../../contracts/customer-writes.js';

export async function insertCustomerInScope(
  scope: TransactionScope,
  tenantId: string,
  {
    fullName,
    phone,
    createdAt,
    updatedAt,
  }: Pick<
    typeof customers.$inferInsert,
    'fullName' | 'phone' | 'createdAt' | 'updatedAt'
  >,
) {
  const [customer] = await tenantTransactionOf(scope, tenantId)
    .insert(customers)
    .values({ tenantId, fullName, phone, createdAt, updatedAt })
    .onConflictDoNothing({
      target: [customers.tenantId, customers.phone],
      where: isNotNull(customers.phone),
    })
    .returning({ id: customers.id });
  return customer?.id;
}

@Injectable()
export class DrizzleCustomerWrites implements CustomerWrites {
  async createInScope(
    scope: TransactionScope,
    tenantId: string,
    input: CreateCustomerRequest,
  ) {
    const id = await insertCustomerInScope(scope, tenantId, input);
    if (!id) throw new CustomerWriteRefused('phone_already_registered');
    return id;
  }

  async updateInScope(
    scope: TransactionScope,
    tenantId: string,
    customerId: string,
    input: UpdateCustomerRequest,
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    const customer = and(
      eq(customers.tenantId, tenantId),
      eq(customers.id, customerId),
    );
    try {
      const [updated] = await tx
        .update(customers)
        .set({ ...input, updatedAt: new Date() })
        .where(
          and(
            customer,
            input.phone === undefined ? undefined : isNull(customers.phone),
          ),
        )
        .returning({ id: customers.id });
      if (updated) return updated.id;
    } catch (error) {
      type DriverError = {
        code?: unknown;
        constraint?: unknown;
        cause?: unknown;
      };
      const driverError = error as DriverError | null;
      if (
        [driverError, driverError?.cause as DriverError | undefined].some(
          (cause) =>
            cause?.code === '23505' &&
            cause.constraint === 'customers_tenant_phone_key',
        )
      ) {
        throw new CustomerWriteRefused('phone_already_registered');
      }
      throw error;
    }

    const [found] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(customer);
    throw new CustomerWriteRefused(
      found ? 'phone_change_not_supported' : 'not_found',
    );
  }
}
