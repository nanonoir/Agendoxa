import type {
  CreateResourceRequest,
  CreateServiceRequest,
  Resource,
  Service,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';

export interface CatalogAdminRepository {
  listServices(tenantId: string, includeInactive: boolean): Promise<Service[]>;
  getService(tenantId: string, serviceId: string): Promise<Service | undefined>;
  createService(
    tenantId: string,
    input: CreateServiceRequest,
  ): Promise<Service>;
  updateService(
    tenantId: string,
    serviceId: string,
    patch: UpdateServiceRequest,
  ): Promise<Service | undefined>;

  listResources(
    tenantId: string,
    includeInactive: boolean,
  ): Promise<Resource[]>;
  getResource(
    tenantId: string,
    resourceId: string,
  ): Promise<Resource | undefined>;
  createResource(
    tenantId: string,
    input: CreateResourceRequest,
  ): Promise<Resource>;
  updateResource(
    tenantId: string,
    resourceId: string,
    patch: UpdateResourceRequest,
  ): Promise<Resource | undefined>;

  // Undefined means the service does not exist in this tenant.
  listServiceResources(
    tenantId: string,
    serviceId: string,
  ): Promise<Resource[] | undefined>;
  // False means an endpoint of the association does not exist in this tenant.
  linkServiceResource(
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ): Promise<boolean>;
  unlinkServiceResource(
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ): Promise<boolean>;
}
