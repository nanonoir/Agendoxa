import type { DatabaseConnection } from '@agendoxa/database';
import type {
  PublicTenantBase,
  PublicTenantProfileReader,
} from '../../../contracts/public-tenant-profile.js';

/**
 * Reads only the allowlisted public columns of `tenants` by slug. Only
 * `tenants` reads that table (MOD-DM-02).
 */
export class DrizzlePublicTenantProfileReader implements PublicTenantProfileReader {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async findBaseBySlug(slug: string): Promise<PublicTenantBase | null> {
    const tenant = await this.db.query.tenants.findFirst({
      columns: {
        id: true,
        name: true,
        slug: true,
        timezone: true,
        branding: true,
      },
      where: (tenants, { eq }) => eq(tenants.slug, slug),
    });
    return tenant
      ? {
          tenantId: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          timezone: tenant.timezone,
          branding: tenant.branding,
        }
      : null;
  }
}
