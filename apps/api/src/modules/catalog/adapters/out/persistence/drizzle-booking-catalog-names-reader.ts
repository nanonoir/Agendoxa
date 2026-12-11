import {
  resources,
  services,
  type DatabaseConnection,
} from '@agendoxa/database';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { BookingCatalogNamesReader } from '../../../contracts/booking-catalog-names-reader.js';

@Injectable()
export class DrizzleBookingCatalogNamesReader implements BookingCatalogNamesReader {
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  async listActiveResourceIds(tenantId: string) {
    const rows = await this.connection.db
      .select({ id: resources.id })
      .from(resources)
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.isActive, true)),
      );
    return rows.map(({ id }) => id);
  }

  async read(
    tenantId: string,
    {
      serviceIds,
      resourceIds,
    }: { serviceIds: readonly string[]; resourceIds: readonly string[] },
    scope?: TransactionScope,
  ) {
    const db = scope
      ? tenantTransactionOf(scope, tenantId)
      : this.connection.db;
    const serviceQuery = db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(
        and(eq(services.tenantId, tenantId), inArray(services.id, serviceIds)),
      );
    const resourceQuery = db
      .select({
        id: resources.id,
        name: resources.name,
        kind: resources.kind,
      })
      .from(resources)
      .where(
        and(
          eq(resources.tenantId, tenantId),
          inArray(resources.id, resourceIds),
        ),
      );
    // A guarded scope uses one PostgreSQL connection.
    const [serviceNames, resourceNames] = scope
      ? [await serviceQuery, await resourceQuery]
      : await Promise.all([serviceQuery, resourceQuery]);
    return {
      services: new Map(serviceNames.map(({ id, name }) => [id, name])),
      resources: new Map(
        resourceNames.map(({ id, name, kind }) => [id, { name, kind }]),
      ),
    };
  }
}
