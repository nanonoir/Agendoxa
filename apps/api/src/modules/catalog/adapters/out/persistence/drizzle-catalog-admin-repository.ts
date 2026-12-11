import {
  availabilityCalendars,
  availabilityExceptions,
  type DatabaseConnection,
  resources,
  serviceResources,
  services,
} from '@agendoxa/database';
import type {
  CreateResourceRequest,
  CreateServiceRequest,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';
import { calendarListSchema } from '@agendoxa/shared';
import { and, asc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { transactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { CatalogAdminRepository } from '../../../application/ports/catalog-admin-repository.js';

import type { AgendaCatalogReader } from '../../../contracts/agenda-catalog-reader.js';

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

export class DrizzleCatalogAdminRepository
  implements CatalogAdminRepository, AgendaCatalogReader
{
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

  async createService(
    scope: TransactionScope,
    tenantId: string,
    input: CreateServiceRequest,
  ) {
    const [service] = await transactionOf(scope)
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

  async lockServicePrice(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
  ) {
    const [row] = await transactionOf(scope)
      .select({ price: services.price })
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)))
      .for('update');
    return row?.price;
  }

  async updateService(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    patch: UpdateServiceRequest,
  ) {
    const [service] = await transactionOf(scope)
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

  async listResources(
    tenantId: string,
    includeInactive: boolean,
    resourceIds?: readonly string[],
  ) {
    return this.connection.db
      .select(resourceFields)
      .from(resources)
      .where(
        and(
          eq(resources.tenantId, tenantId),
          includeInactive ? undefined : eq(resources.isActive, true),
          resourceIds ? inArray(resources.id, resourceIds) : undefined,
        ),
      )
      .orderBy(...resourceOrder);
  }

  async listCalendars(tenantId: string) {
    const items = await this.connection.db
      .select({
        id: availabilityCalendars.id,
        scope: availabilityCalendars.scope,
        resourceId: availabilityCalendars.resourceId,
      })
      .from(availabilityCalendars)
      .where(
        and(
          eq(availabilityCalendars.tenantId, tenantId),
          isNull(availabilityCalendars.archivedAt),
        ),
      )
      .orderBy(asc(availabilityCalendars.scope), asc(availabilityCalendars.id));
    return calendarListSchema.parse({ items }).items;
  }

  async listAgendaExceptions(
    tenantId: string,
    {
      from,
      to,
      resourceIds,
    }: { from: Date; to: Date; resourceIds: readonly string[] },
  ) {
    const rows = await this.connection.db
      .select({
        id: availabilityExceptions.id,
        calendarId: availabilityExceptions.calendarId,
        kind: availabilityExceptions.kind,
        startAt: availabilityExceptions.startAt,
        endAt: availabilityExceptions.endAt,
        reason: availabilityExceptions.reason,
        createdByMembershipId: availabilityExceptions.createdByMembershipId,
        resourceId: availabilityCalendars.resourceId,
      })
      .from(availabilityExceptions)
      .innerJoin(
        availabilityCalendars,
        and(
          eq(availabilityCalendars.tenantId, availabilityExceptions.tenantId),
          eq(availabilityCalendars.id, availabilityExceptions.calendarId),
        ),
      )
      .where(
        and(
          eq(availabilityExceptions.tenantId, tenantId),
          isNull(availabilityCalendars.archivedAt),
          isNull(availabilityExceptions.removedAt),
          lt(availabilityExceptions.startAt, to),
          gt(availabilityExceptions.endAt, from),
          or(
            eq(availabilityCalendars.scope, 'TENANT'),
            inArray(availabilityCalendars.resourceId, resourceIds),
          ),
        ),
      )
      .orderBy(
        asc(availabilityExceptions.startAt),
        asc(availabilityExceptions.id),
      );
    return rows.map(({ startAt, endAt, ...exception }) => ({
      ...exception,
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
    }));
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

  async createResource(
    scope: TransactionScope,
    tenantId: string,
    input: CreateResourceRequest,
  ) {
    const [resource] = await transactionOf(scope)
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
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
    patch: UpdateResourceRequest,
  ) {
    const [resource] = await transactionOf(scope)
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

  linkServiceResource(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ) {
    return this.changeResourceLink(
      scope,
      tenantId,
      serviceId,
      resourceId,
      'link',
    );
  }

  unlinkServiceResource(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ) {
    return this.changeResourceLink(
      scope,
      tenantId,
      serviceId,
      resourceId,
      'unlink',
    );
  }

  private async changeResourceLink(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    resourceId: string,
    operation: 'link' | 'unlink',
  ) {
    const transaction = transactionOf(scope);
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
  }
}
