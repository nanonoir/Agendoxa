import { tenants } from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import { transactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TenantGuard } from '../../../../../platform/transactions/tenant-guard.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';

/**
 * The tenant-first guard of MOD-DM-08, on the table `tenants` owns. `FOR NO KEY
 * UPDATE` serializes writers of one tenant while foreign-key checks, which take
 * `FOR KEY SHARE`, keep working.
 */
export class DrizzleTenantGuard implements TenantGuard {
  async lock(scope: TransactionScope, tenantId: string): Promise<boolean> {
    const rows = await transactionOf(scope)
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .for('no key update');
    return rows.length > 0;
  }
}
