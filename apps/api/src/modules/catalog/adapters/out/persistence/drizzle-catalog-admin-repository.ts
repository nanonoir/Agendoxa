import {
  type DatabaseConnection,
  resources,
  runTransaction,
  serviceResources,
  services,
} from '@agendoxa/database';
import type {
  CreateResourceRequest,
  CreateServiceRequest,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { CatalogAdminRepository } from '../../../application/ports/catalog-admin-repository.js';

const serviceFields = {
  id: services.id,
  name: services.name,
  description: services.description,
  durationMinutes: services.duration,
  price: services.price,
  isActive: services.isActive,
};

const resourceFields = {
  id: resources.id,
  name: resources.name,
  kind: resources.kind,
  preferenceOrder: resources.preferenceOrder,
  isActive: resources.isActive,
};

const resourceOrder = [
  asc(resources.preferenceOrder),
  asc(resources.name),
  asc(resources.id),
];

// TODO: Refs #31 — run catalog mutations under the same tenant guard as bookings.
export class DrizzleCatalogAdminRepository implements CatalogAdminRepository {
  constructor(private readonly connection: DatabaseConnection) {}

  async listServices(tenantId: string, includeInactive: boolean) {
    return this.connection.db
      .select(serviceFields)
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          includeInactive ? undefined : eq(services.isActive, true),
        ),
      )
      .orderBy(asc(services.name), asc(services.id));
  }

  async getService(tenantId: string, serviceId: string) {
    const [service] = await this.connection.db
      .select(serviceFields)
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)));
    return service;
  }

  async createService(tenantId: string, input: CreateServiceRequest) {
    const [service] = await this.connection.db
      .insert(services)
      .values({
        tenantId,
        name: input.name,
        description: input.description,
        duration: input.durationMinutes,
        price: input.price,
      })
      .returning(serviceFields);
    return service;
  }

  async updateService(
    tenantId: string,
    serviceId: string,
    patch: UpdateServiceRequest,
  ) {
    const [service] = await this.connection.db
      .update(services)
      .set({
        name: patch.name,
        description: patch.description,
        duration: patch.durationMinutes,
        price: patch.price,
        isActive: patch.isActive,
        updatedAt: new Date(),
      })
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)))
      .returning(serviceFields);
    return service;
  }

  async listResources(tenantId: string, includeInactive: boolean) {
    return this.connection.db
      .select(resourceFields)
      .from(resources)
      .where(
        and(
          eq(resources.tenantId, tenantId),
          includeInactive ? undefined : eq(resources.isActive, true),
        ),
      )
      .orderBy(...resourceOrder);
  }

  async getResource(tenantId: string, resourceId: string) {
    const [resource] = await this.connection.db
      .select(resourceFields)
      .from(resources)
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)),
      );
    return resource;
  }

  async createResource(tenantId: string, input: CreateResourceRequest) {
    const [resource] = await this.connection.db
      .insert(resources)
      .values({
        tenantId,
        name: input.name,
        kind: input.kind,
        preferenceOrder: input.preferenceOrder,
      })
      .returning(resourceFields);
    return resource;
  }

  async updateResource(
    tenantId: string,
    resourceId: string,
    patch: UpdateResourceRequest,
  ) {
    const [resource] = await this.connection.db
      .update(resources)
      .set({
        name: patch.name,
        preferenceOrder: patch.preferenceOrder,
        isActive: patch.isActive,
        updatedAt: new Date(),
      })
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)),
      )
      .returning(resourceFields);
    return resource;
  }

  async listServiceResources(tenantId: string, serviceId: string) {
    const rows = await this.connection.db
      .select({ resource: resourceFields })
      .from(services)
      .leftJoin(
        serviceResources,
        and(
          eq(serviceResources.tenantId, services.tenantId),
          eq(serviceResources.serviceId, services.id),
        ),
      )
      .leftJoin(
        resources,
        and(
          eq(resources.tenantId, serviceResources.tenantId),
          eq(resources.id, serviceResources.resourceId),
        ),
      )
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)))
      .orderBy(...resourceOrder);
    if (rows.length === 0) return undefined;
    return rows
      .map(({ resource }) => resource)
      .filter((resource) => resource !== null);
  }

  linkServiceResource(tenantId: string, serviceId: string, resourceId: string) {
    return this.changeResourceLink(tenantId, serviceId, resourceId, 'link');
  }

  unlinkServiceResource(
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ) {
    return this.changeResourceLink(tenantId, serviceId, resourceId, 'unlink');
  }

  private changeResourceLink(
    tenantId: string,
    serviceId: string,
    resourceId: string,
    operation: 'link' | 'unlink',
  ) {
    // TODO: Refs #31 — perform the pair check and mutation inside the shared guard.
    return runTransaction(this.connection.pool, async (transaction) => {
      const [pair] = await transaction
        .select({ serviceId: services.id })
        .from(services)
        .innerJoin(resources, eq(resources.tenantId, services.tenantId))
        .where(
          and(
            eq(services.tenantId, tenantId),
            eq(services.id, serviceId),
            eq(resources.id, resourceId),
          ),
        );
      if (!pair) return false;

      if (operation === 'link') {
        await transaction
          .insert(serviceResources)
          .values({ tenantId, serviceId, resourceId })
          .onConflictDoNothing({
            target: [serviceResources.serviceId, serviceResources.resourceId],
          });
      } else {
        await transaction
          .delete(serviceResources)
          .where(
            and(
              eq(serviceResources.tenantId, tenantId),
              eq(serviceResources.serviceId, serviceId),
              eq(serviceResources.resourceId, resourceId),
            ),
          );
      }
      return true;
    });
  }
}
