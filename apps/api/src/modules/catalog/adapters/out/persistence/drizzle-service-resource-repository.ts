import { resources, serviceResources, services } from '@agendoxa/database';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ServiceResourceSelectionFacts,
  ServiceResourceSelectionReader,
} from '../../../application/ports/service-resource-selection-reader.js';
import type {
  CatalogAvailability,
  CatalogAvailabilityReader,
} from '../../../contracts/catalog-availability-reader.js';
import type { ServiceResourceSelection } from '../../../contracts/service-resource-compatibility.js';

export class DrizzleServiceResourceRepository
  implements ServiceResourceSelectionReader, CatalogAvailabilityReader
{
  async readAvailability(
    scope: TransactionScope,
    {
      tenantId,
      serviceId,
      resourceIds,
    }: Parameters<CatalogAvailabilityReader['readAvailability']>[1],
  ): Promise<CatalogAvailability> {
    const transaction = tenantTransactionOf(scope, tenantId);
    const [service] = await transaction
      .select({
        active: services.isActive,
        durationMinutes: services.duration,
        price: services.price,
      })
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)));
    if (!service) return { kind: 'refused', reason: 'not_found' };
    if (!service.active) return { kind: 'refused', reason: 'inactive_service' };

    const candidates =
      resourceIds?.length === 0
        ? []
        : await transaction
            .select({ id: resources.id })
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
                eq(serviceResources.serviceId, serviceId),
                eq(resources.isActive, true),
                resourceIds ? inArray(resources.id, resourceIds) : undefined,
              ),
            )
            .orderBy(asc(resources.preferenceOrder), asc(resources.id));
    return {
      kind: 'found',
      durationMinutes: service.durationMinutes,
      price: service.price,
      resourceIds: candidates.map(({ id }) => id),
    };
  }

  async read(
    scope: TransactionScope,
    { tenantId, serviceId, resourceId }: ServiceResourceSelection,
  ): Promise<ServiceResourceSelectionFacts> {
    const transaction = tenantTransactionOf(scope, tenantId);
    const [service] = await transaction
      .select({
        active: services.isActive,
        linkedResource: serviceResources.resourceId,
      })
      .from(services)
      .leftJoin(
        serviceResources,
        and(
          eq(serviceResources.tenantId, tenantId),
          eq(serviceResources.serviceId, services.id),
          eq(serviceResources.resourceId, resourceId),
        ),
      )
      .where(and(eq(services.tenantId, tenantId), eq(services.id, serviceId)));
    const [resource] = await transaction
      .select({ active: resources.isActive })
      .from(resources)
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)),
      );

    return {
      serviceActive: service?.active ?? null,
      resourceActive: resource?.active ?? null,
      linked: Boolean(service?.linkedResource),
    };
  }
}
