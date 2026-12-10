import { tenants } from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import {
  TenantNotFoundError,
  type TransactionScope,
} from '../../../../../platform/transactions/transaction-runner.js';
import type { TenantTimezoneReader } from '../../../contracts/tenant-timezone-reader.js';

export class DrizzleTenantTimezoneReader implements TenantTimezoneReader {
  async read(scope: TransactionScope, tenantId: string): Promise<string> {
    const tx = tenantTransactionOf(scope, tenantId);
    const [tenant] = await tx
      .select({ timezone: tenants.timezone })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new TenantNotFoundError(tenantId);
    return tenant.timezone;
  }
}
