import { customers, type DatabaseConnection } from '@agendoxa/database';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { CustomerNamesReader } from '../../../contracts/customer-names-reader.js';
import type { CustomerProfileReader } from '../../../contracts/customer-profile-reader.js';

@Injectable()
export class DrizzleCustomerProfileReader
  implements CustomerProfileReader, CustomerNamesReader
{
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  async readNames(
    tenantId: string,
    customerIds: readonly string[],
    scope?: TransactionScope,
  ) {
    const db = scope
      ? tenantTransactionOf(scope, tenantId)
      : this.connection.db;
    const rows = await db
      .select({ id: customers.id, fullName: customers.fullName })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, tenantId),
          inArray(customers.id, customerIds),
        ),
      );
    return new Map(rows.map(({ id, fullName }) => [id, fullName]));
  }

  async readCustomerProfile(
    {
      tenantId,
      customerId,
    }: { readonly tenantId: string; readonly customerId: string },
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const [customer] = await this.connection.db
      .select({ fullName: customers.fullName, createdAt: customers.createdAt })
      .from(customers)
      .where(
        and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)),
      );
    signal?.throwIfAborted();
    return customer
      ? {
          fullName: customer.fullName,
          createdAt: customer.createdAt.toISOString(),
        }
      : null;
  }
}
