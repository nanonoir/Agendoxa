import {
  resources,
  serviceResources,
  type DatabaseConnection,
} from '@agendoxa/database';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  ActiveService,
  ServiceCatalogRepository,
} from '../../../application/ports/service-catalog-repository.js';

/**
 * Reads `services`, a table `catalog` owns (MOD-DM-02). Every query is scoped
 * by `tenant_id`; constraints do not filter reads and RLS is not active.
 */
export class DrizzleServiceCatalogRepository implements ServiceCatalogRepository {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async listActiveServices(
    tenantId: string,
    resourceIds?: readonly string[],
  ): Promise<ActiveService[]> {
    if (resourceIds?.length === 0) return [];
    const rows = await this.db.query.services.findMany({
      columns: {
        id: true,
        name: true,
        description: true,
        duration: true,
        price: true,
      },
      where: (services) => {
        const allowed = resourceIds
          ? this.db
              .select({ id: serviceResources.serviceId })
              .from(serviceResources)
              .innerJoin(
                resources,
                and(
                  eq(resources.tenantId, serviceResources.tenantId),
                  eq(resources.id, serviceResources.resourceId),
                ),
              )
              .where(
                and(
                  eq(serviceResources.tenantId, tenantId),
                  eq(serviceResources.serviceId, services.id),
                  eq(resources.isActive, true),
                  inArray(resources.id, resourceIds),
                ),
              )
          : undefined;
        return and(
          eq(services.tenantId, tenantId),
          eq(services.isActive, true),
          allowed ? sql<boolean>`exists (${allowed})` : undefined,
        );
      },
      orderBy: (services, { asc }) => [asc(services.name), asc(services.id)],
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      durationMinutes: row.duration,
      price: row.price,
    }));
  }
}
