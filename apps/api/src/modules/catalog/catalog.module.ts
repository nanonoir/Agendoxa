import { Module, type FactoryProvider } from '@nestjs/common';
import type { DatabaseConnection } from '@agendoxa/database';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import { DrizzleTenantAuditTrail } from '../../platform/audit/drizzle-audit-trail.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../platform/context/tenant-context.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import { TenantsModule } from '../tenants/index.js';
import { PublicServicesController } from './adapters/in/http/public-services.controller.js';
import { DrizzleCatalogAdminRepository } from './adapters/out/persistence/drizzle-catalog-admin-repository.js';
import { DrizzleServiceCatalogRepository } from './adapters/out/persistence/drizzle-service-catalog-repository.js';
import { DrizzleServiceResourceRepository } from './adapters/out/persistence/drizzle-service-resource-repository.js';
import {
  SERVICE_CATALOG_REPOSITORY,
  type ServiceCatalogRepository,
} from './application/ports/service-catalog-repository.js';
import type { ServiceResourceSelectionReader } from './application/ports/service-resource-selection-reader.js';
import { CheckServiceResourceCompatibility } from './application/use-cases/check-service-resource-compatibility.js';
import { CatalogAdminService } from './application/use-cases/catalog-admin.service.js';
import { ListActiveServices } from './application/use-cases/list-active-services.js';
import { SERVICE_RESOURCE_COMPATIBILITY } from './contracts/service-resource-compatibility.js';

// Not registered here: the explicit composition binds `PERMISSION_CHECKER` and
// `CATALOG_REQUEST_CONTEXT` from `identity` (IAM-02), adds the opt-in
// `httpIdempotencyProvider` (PLT-01) that the creation POSTs need, and picks the
// routes.
export const catalogAdminServiceProvider: FactoryProvider<CatalogAdminService> =
  {
    provide: CatalogAdminService,
    useFactory: (
      connection: DatabaseConnection,
      permissions: PermissionChecker,
      transactions: TransactionRunner,
    ) =>
      new CatalogAdminService(
        new DrizzleCatalogAdminRepository(connection),
        permissions,
        transactions,
        new DrizzleTenantAuditTrail(),
      ),
    inject: [DATABASE_CONNECTION, PERMISSION_CHECKER, TRANSACTION_RUNNER],
  };

// Composition root of `catalog`: the only place that knows which adapter
// implements each port. Use cases stay free of Nest decorators.
@Module({
  imports: [DatabaseModule, TenantsModule],
  controllers: [PublicServicesController],
  providers: [
    DrizzleServiceResourceRepository,
    {
      provide: SERVICE_CATALOG_REPOSITORY,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleServiceCatalogRepository(connection.db),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: ListActiveServices,
      useFactory: (services: ServiceCatalogRepository) =>
        new ListActiveServices(services),
      inject: [SERVICE_CATALOG_REPOSITORY],
    },
    {
      provide: SERVICE_RESOURCE_COMPATIBILITY,
      useFactory: (selection: ServiceResourceSelectionReader) =>
        new CheckServiceResourceCompatibility(selection),
      inject: [DrizzleServiceResourceRepository],
    },
  ],
  exports: [SERVICE_RESOURCE_COMPATIBILITY],
})
export class CatalogModule {}
