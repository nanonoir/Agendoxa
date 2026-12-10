import type {
  CreateResourceRequest,
  CreateServiceRequest,
  Resource,
  Service,
  UpdateResourceRequest,
  UpdateServiceRequest,
} from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export interface CatalogAdminRepository {
  listServices(tenantId: string, includeInactive: boolean): Promise<Service[]>;
  getService(tenantId: string, serviceId: string): Promise<Service | undefined>;
  createService(
    scope: TransactionScope,
    tenantId: string,
    input: CreateServiceRequest,
  ): Promise<Service>;
  // Locks the row and returns its stored price; undefined if not in the tenant.
  lockServicePrice(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
  ): Promise<string | undefined>;
  updateService(
    scope: TransactionScope,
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
    scope: TransactionScope,
    tenantId: string,
    input: CreateResourceRequest,
  ): Promise<Resource>;
  updateResource(
    scope: TransactionScope,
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
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ): Promise<boolean>;
  unlinkServiceResource(
    scope: TransactionScope,
    tenantId: string,
    serviceId: string,
    resourceId: string,
  ): Promise<boolean>;
}
