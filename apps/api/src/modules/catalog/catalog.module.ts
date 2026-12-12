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
import {
  TENANT_TIMEZONE_READER,
  type TenantTimezoneReader,
} from '../tenants/contracts/tenant-timezone-reader.js';
import { PublicServicesController } from './adapters/in/http/public-services.controller.js';
import { DrizzleBookingCatalogNamesReader } from './adapters/out/persistence/drizzle-booking-catalog-names-reader.js';
import { DrizzleBookingPolicyRepository } from './adapters/out/persistence/drizzle-booking-policy-repository.js';
import { DrizzleCatalogAdminRepository } from './adapters/out/persistence/drizzle-catalog-admin-repository.js';
import { DrizzlePublicRegularHoursReader } from './adapters/out/persistence/drizzle-public-regular-hours-reader.js';
import { DrizzleResourceScheduleReader } from './adapters/out/persistence/drizzle-resource-schedule-reader.js';
import { DrizzleServiceCatalogRepository } from './adapters/out/persistence/drizzle-service-catalog-repository.js';
import { DrizzleServiceResourceRepository } from './adapters/out/persistence/drizzle-service-resource-repository.js';
import type { BookingPolicyRepository } from './application/ports/booking-policy-repository.js';
import {
  SERVICE_CATALOG_REPOSITORY,
  type ServiceCatalogRepository,
} from './application/ports/service-catalog-repository.js';
import type { ServiceResourceSelectionReader } from './application/ports/service-resource-selection-reader.js';
import { CheckServiceResourceCompatibility } from './application/use-cases/check-service-resource-compatibility.js';
import { CatalogAdminService } from './application/use-cases/catalog-admin.service.js';
import { ListActiveServices } from './application/use-cases/list-active-services.js';
import { ACTIVE_SERVICES_READER } from './contracts/active-services-reader.js';
import { AGENDA_CATALOG_READER } from './contracts/agenda-catalog-reader.js';
import { BookingPolicyAdmin } from './application/use-cases/booking-policy-admin.js';
import { ReadEffectiveBookingPolicy } from './application/use-cases/read-effective-booking-policy.js';
import { ReadEffectiveResourceWindows } from './application/use-cases/read-effective-resource-windows.js';
import { BOOKING_CATALOG_NAMES_READER } from './contracts/booking-catalog-names-reader.js';
import { CATALOG_AVAILABILITY_READER } from './contracts/catalog-availability-reader.js';
import {
  BOOKED_PAIR_POLICY_READER,
  EFFECTIVE_BOOKING_POLICY_READER,
} from './contracts/effective-booking-policy-reader.js';
import {
  EFFECTIVE_RESOURCE_WINDOWS_READER,
  LOCAL_DATE_RESOURCE_WINDOWS_READER,
} from './contracts/effective-resource-windows-reader.js';
import { PUBLIC_REGULAR_HOURS_SOURCE } from './contracts/public-regular-hours.js';
import {
  SERVICE_RESOURCE_COMPATIBILITY,
  type ServiceResourceCompatibility,
} from './contracts/service-resource-compatibility.js';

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
    {
      provide: AGENDA_CATALOG_READER,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleCatalogAdminRepository(connection),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: BOOKED_PAIR_POLICY_READER,
      useExisting: EFFECTIVE_BOOKING_POLICY_READER,
    },
    {
      provide: BOOKING_CATALOG_NAMES_READER,
      useClass: DrizzleBookingCatalogNamesReader,
    },
    DrizzleBookingPolicyRepository,
    {
      provide: BookingPolicyAdmin,
      useFactory: (
        repository: DrizzleBookingPolicyRepository,
        effective: ReadEffectiveBookingPolicy,
      ) => new BookingPolicyAdmin(repository, effective),
      inject: [DrizzleBookingPolicyRepository, EFFECTIVE_BOOKING_POLICY_READER],
    },
    DrizzleResourceScheduleReader,
    DrizzleServiceResourceRepository,
    {
      provide: CATALOG_AVAILABILITY_READER,
      useExisting: DrizzleServiceResourceRepository,
    },
    {
      provide: EFFECTIVE_RESOURCE_WINDOWS_READER,
      useFactory: (
        schedules: DrizzleResourceScheduleReader,
        timezones: TenantTimezoneReader,
      ) => new ReadEffectiveResourceWindows(schedules, timezones),
      inject: [DrizzleResourceScheduleReader, TENANT_TIMEZONE_READER],
    },
    {
      provide: EFFECTIVE_BOOKING_POLICY_READER,
      useFactory: (
        policies: BookingPolicyRepository,
        compatibility: ServiceResourceCompatibility,
      ) => new ReadEffectiveBookingPolicy(policies, compatibility),
      inject: [DrizzleBookingPolicyRepository, SERVICE_RESOURCE_COMPATIBILITY],
    },
    {
      provide: LOCAL_DATE_RESOURCE_WINDOWS_READER,
      useExisting: EFFECTIVE_RESOURCE_WINDOWS_READER,
    },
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
    { provide: ACTIVE_SERVICES_READER, useExisting: ListActiveServices },
    {
      provide: SERVICE_RESOURCE_COMPATIBILITY,
      useFactory: (selection: ServiceResourceSelectionReader) =>
        new CheckServiceResourceCompatibility(selection),
      inject: [DrizzleServiceResourceRepository],
    },
    {
      provide: PUBLIC_REGULAR_HOURS_SOURCE,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzlePublicRegularHoursReader(connection.db),
      inject: [DATABASE_CONNECTION],
    },
  ],
  exports: [
    BookingPolicyAdmin,
    AGENDA_CATALOG_READER,
    ACTIVE_SERVICES_READER,
    BOOKED_PAIR_POLICY_READER,
    BOOKING_CATALOG_NAMES_READER,
    CATALOG_AVAILABILITY_READER,
    EFFECTIVE_BOOKING_POLICY_READER,
    SERVICE_RESOURCE_COMPATIBILITY,
    EFFECTIVE_RESOURCE_WINDOWS_READER,
    LOCAL_DATE_RESOURCE_WINDOWS_READER,
    PUBLIC_REGULAR_HOURS_SOURCE,
  ],
})
export class CatalogModule {}
