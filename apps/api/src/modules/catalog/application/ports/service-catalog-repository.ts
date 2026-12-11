// Outbound persistence port of `catalog`. Plain TypeScript: the application
// layer depends on this contract, never on Drizzle or Nest.

import type { ActiveService } from '../../contracts/active-services-reader.js';
export type { ActiveService } from '../../contracts/active-services-reader.js';

export interface ServiceCatalogRepository {
  /** Active services of one tenant, ordered by name. Never another tenant's. */
  listActiveServices(
    tenantId: string,
    resourceIds?: readonly string[],
  ): Promise<ActiveService[]>;
}

export const SERVICE_CATALOG_REPOSITORY = Symbol('SERVICE_CATALOG_REPOSITORY');
