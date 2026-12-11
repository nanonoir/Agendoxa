import { tenants, type DatabaseConnection } from '@agendoxa/database';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import { eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import {
  TenantNotFoundError,
  type TransactionScope,
} from '../../../../../platform/transactions/transaction-runner.js';
import type {
  TenantTimezoneReader,
  TenantDisplayTimezoneReader,
} from '../../../contracts/tenant-timezone-reader.js';

@Injectable()
export class DrizzleTenantTimezoneReader
  implements TenantTimezoneReader, TenantDisplayTimezoneReader
{
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  read(scope: TransactionScope, tenantId: string): Promise<string> {
    return this.findTimezone(tenantId, scope);
  }

  readForTenant(tenantId: string): Promise<string> {
    return this.findTimezone(tenantId);
  }

  private async findTimezone(tenantId: string, scope?: TransactionScope) {
    const db = scope
      ? tenantTransactionOf(scope, tenantId)
      : this.connection.db;
    const [tenant] = await db
      .select({ timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new TenantNotFoundError(tenantId);
    return tenant.timezone;
  }
}
