import type {
  CreateResourceRequest,
  CreateServiceRequest,
  ResourceList,
  ServiceList,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';
import type { TenantAuditTrail } from '../../../../platform/audit/audit-event.js';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../../../platform/transactions/transaction-runner.js';
import type { CatalogAdminRepository } from '../ports/catalog-admin-repository.js';

export class CatalogItemNotFoundError extends Error {
  constructor() {
    super('Catalog item not found');
    this.name = 'CatalogItemNotFoundError';
  }
}

function requireItem<T>(item: T | undefined): T {
  if (item === undefined) throw new CatalogItemNotFoundError();
  return item;
}

export class CatalogAdminService {
  constructor(
    private readonly repository: CatalogAdminRepository,
    private readonly permissions: PermissionChecker,
    private readonly transactions: TransactionRunner,
    private readonly audit: TenantAuditTrail,
  ) {}

  async listServices(
    context: TenantContext,
    includeInactive: boolean,
  ): Promise<ServiceList> {
    await this.permissions.require(context, 'schedule.view');
    return {
      items: await this.repository.listServices(
        context.tenantId,
        includeInactive,
      ),
    };
  }

  async getService(context: TenantContext, serviceId: string) {
    await this.permissions.require(context, 'schedule.view');
    return requireItem(
      await this.repository.getService(context.tenantId, serviceId),
    );
  }

  /** Checked before and again inside the transaction of an initiating command. */
  requireManage(context: TenantContext): Promise<void> {
    return this.permissions.require(context, 'catalog.manage');
  }

  requireManageInScope(
    scope: TransactionScope,
    context: TenantContext,
  ): Promise<void> {
    return this.permissions.requireInScope(scope, context, 'catalog.manage');
  }

  // Creation joins the transaction of its initiator (the idempotent HTTP
  // command, PLT-01): it opens none and assumes `requireManage*` already ran.
  createServiceInScope(
    scope: TransactionScope,
    context: TenantContext,
    input: CreateServiceRequest,
  ) {
    return this.repository.createService(scope, context.tenantId, input);
  }

  async updateService(
    context: TenantContext,
    serviceId: string,
    patch: UpdateServiceRequest,
  ) {
    return this.write(context, async (scope) => {
      // Only a price patch reads the stored price, under the row lock.
      const previous =
        patch.price === undefined
          ? undefined
          : await this.repository.lockServicePrice(
              scope,
              context.tenantId,
              serviceId,
            );
      const service = requireItem(
        await this.repository.updateService(
          scope,
          context.tenantId,
          serviceId,
          patch,
        ),
      );
      // An actual change only: a repeated or equal price emits nothing. A
      // failed append rejects here and rolls the price back with it.
      if (previous !== undefined && previous !== service.price) {
        await this.audit.append(scope, {
          tenantId: context.tenantId,
          action: 'service.price_changed',
          actor: { kind: 'MEMBER', membershipId: context.actor.membershipId },
          target: { type: 'SERVICE', id: service.id },
          channel: 'CRM',
        });
      }
      return service;
    });
  }

  async listResources(
    context: TenantContext,
    includeInactive: boolean,
  ): Promise<ResourceList> {
    await this.permissions.require(context, 'schedule.view');
    return {
      items: await this.repository.listResources(
        context.tenantId,
        includeInactive,
      ),
    };
  }

  async getResource(context: TenantContext, resourceId: string) {
    await this.permissions.require(context, 'schedule.view');
    return requireItem(
      await this.repository.getResource(context.tenantId, resourceId),
    );
  }

  createResourceInScope(
    scope: TransactionScope,
    context: TenantContext,
    input: CreateResourceRequest,
  ) {
    return this.repository.createResource(scope, context.tenantId, input);
  }

  async updateResource(
    context: TenantContext,
    resourceId: string,
    patch: UpdateResourceRequest,
  ) {
    return this.write(context, async (scope) =>
      requireItem(
        await this.repository.updateResource(
          scope,
          context.tenantId,
          resourceId,
          patch,
        ),
      ),
    );
  }

  async listServiceResources(
    context: TenantContext,
    serviceId: string,
  ): Promise<ResourceList> {
    await this.permissions.require(context, 'schedule.view');
    return {
      items: requireItem(
        await this.repository.listServiceResources(context.tenantId, serviceId),
      ),
    };
  }

  async linkServiceResource(
    context: TenantContext,
    serviceId: string,
    resourceId: string,
  ) {
    return this.write(context, async (scope) => {
      const linked = await this.repository.linkServiceResource(
        scope,
        context.tenantId,
        serviceId,
        resourceId,
      );
      if (!linked) throw new CatalogItemNotFoundError();
    });
  }

  async unlinkServiceResource(
    context: TenantContext,
    serviceId: string,
    resourceId: string,
  ) {
    return this.write(context, async (scope) => {
      const unlinked = await this.repository.unlinkServiceResource(
        scope,
        context.tenantId,
        serviceId,
        resourceId,
      );
      if (!unlinked) throw new CatalogItemNotFoundError();
    });
  }

  private async write<T>(
    context: TenantContext,
    work: (scope: TransactionScope) => Promise<T>,
  ): Promise<T> {
    await this.requireManage(context);
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      // Authority can change while the guard is awaited: read it again here.
      await this.requireManageInScope(scope, context);
      return work(scope);
    });
  }
}
