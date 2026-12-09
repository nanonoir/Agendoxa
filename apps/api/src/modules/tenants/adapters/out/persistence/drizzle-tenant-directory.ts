import { tenants, type DatabaseConnection } from '@agendoxa/database';
import { inArray } from 'drizzle-orm';
import type {
  TenantDirectory,
  TenantName,
} from '../../../contracts/tenant-directory.js';

/** Reads `tenants`, the table this module owns (MOD-DM-02). */
export class DrizzleTenantDirectory implements TenantDirectory {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async findNames(tenantIds: readonly string[]): Promise<TenantName[]> {
    if (tenantIds.length === 0) return [];
    return this.db
      .select({ tenantId: tenants.id, name: tenants.name, slug: tenants.slug })
      .from(tenants)
      .where(inArray(tenants.id, [...tenantIds]));
  }
}
