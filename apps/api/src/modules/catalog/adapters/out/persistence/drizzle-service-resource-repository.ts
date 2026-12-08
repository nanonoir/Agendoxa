import { resources, serviceResources, services } from '@agendoxa/database';
import { and, eq } from 'drizzle-orm';
import { transactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ServiceResourceSelectionFacts,
  ServiceResourceUnlinkRepository,
} from '../../../application/ports/service-resource-selection-reader.js';
import type { ServiceResourceSelection } from '../../../contracts/service-resource-compatibility.js';

export class DrizzleServiceResourceRepository implements ServiceResourceUnlinkRepository {
  async read(
    scope: TransactionScope,
    { tenantId, serviceId, resourceId }: ServiceResourceSelection,
  ): Promise<ServiceResourceSelectionFacts> {
    const transaction = transactionOf(scope);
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
      .where(and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)));

    return {
      serviceActive: service?.active ?? null,
      resourceActive: resource?.active ?? null,
      linked: Boolean(service?.linkedResource),
    };
  }

  async unlink(
    scope: TransactionScope,
    { tenantId, serviceId, resourceId }: ServiceResourceSelection,
  ): Promise<void> {
    await transactionOf(scope)
      .delete(serviceResources)
      .where(
        and(
          eq(serviceResources.tenantId, tenantId),
          eq(serviceResources.serviceId, serviceId),
          eq(serviceResources.resourceId, resourceId),
        ),
      );
  }
}
