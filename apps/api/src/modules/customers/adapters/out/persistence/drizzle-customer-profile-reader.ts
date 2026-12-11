import { customers, type DatabaseConnection } from '@agendoxa/database';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import type { CustomerProfileReader } from '../../../contracts/customer-profile-reader.js';

@Injectable()
export class DrizzleCustomerProfileReader implements CustomerProfileReader {
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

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
