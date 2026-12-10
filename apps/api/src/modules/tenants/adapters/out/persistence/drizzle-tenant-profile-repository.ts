import { tenants, type DatabaseConnection } from '@agendoxa/database';
import type {
  TenantProfile,
  UpdateTenantProfileRequest,
} from '@agendoxa/shared';
import { eq } from 'drizzle-orm';
import { transactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { TenantProfileRepository } from '../../../application/ports/tenant-profile-repository.js';

// An explicit projection: nothing else of the tenant row can reach a response.
const profileFields = {
  id: tenants.id,
  name: tenants.name,
  slug: tenants.slug,
  timezone: tenants.timezone,
  currency: tenants.currency,
  branding: tenants.branding,
};

export class DrizzleTenantProfileRepository implements TenantProfileRepository {
  constructor(private readonly connection: DatabaseConnection) {}

  async find(tenantId: string): Promise<TenantProfile | undefined> {
    const [profile] = await this.connection.db
      .select(profileFields)
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return profile;
  }

  async update(
    scope: TransactionScope,
    tenantId: string,
    patch: UpdateTenantProfileRequest,
  ): Promise<TenantProfile | undefined> {
    const [profile] = await transactionOf(scope)
      .update(tenants)
      .set({
        name: patch.name,
        branding: patch.branding,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, tenantId))
      .returning(profileFields);
    return profile;
  }
}
