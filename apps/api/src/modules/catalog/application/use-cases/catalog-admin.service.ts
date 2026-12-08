import type {
  CreateResourceRequest,
  CreateServiceRequest,
  ResourceList,
  ServiceList,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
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

  async createService(context: TenantContext, input: CreateServiceRequest) {
    await this.permissions.require(context, 'catalog.manage');
    return this.repository.createService(context.tenantId, input);
  }

  async updateService(
    context: TenantContext,
    serviceId: string,
    patch: UpdateServiceRequest,
  ) {
    await this.permissions.require(context, 'catalog.manage');
    return requireItem(
      await this.repository.updateService(context.tenantId, serviceId, patch),
    );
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

  async createResource(context: TenantContext, input: CreateResourceRequest) {
    await this.permissions.require(context, 'catalog.manage');
    return this.repository.createResource(context.tenantId, input);
  }

  async updateResource(
    context: TenantContext,
    resourceId: string,
    patch: UpdateResourceRequest,
  ) {
    await this.permissions.require(context, 'catalog.manage');
    return requireItem(
      await this.repository.updateResource(context.tenantId, resourceId, patch),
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
    await this.permissions.require(context, 'catalog.manage');
    const linked = await this.repository.linkServiceResource(
      context.tenantId,
      serviceId,
      resourceId,
    );
    if (!linked) throw new CatalogItemNotFoundError();
  }

  async unlinkServiceResource(
    context: TenantContext,
    serviceId: string,
    resourceId: string,
  ) {
    await this.permissions.require(context, 'catalog.manage');
    const unlinked = await this.repository.unlinkServiceResource(
      context.tenantId,
      serviceId,
      resourceId,
    );
    if (!unlinked) throw new CatalogItemNotFoundError();
  }
}
