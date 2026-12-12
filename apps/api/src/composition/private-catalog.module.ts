import { type DynamicModule, Module } from '@nestjs/common';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../database/database.module.js';
import type { DatabaseConnection } from '@agendoxa/database';
import { ACTIVE_SLOT_CLAIMS_READER } from '../modules/bookings/contracts/active-slot-claims-reader.js';
import { BookingsModule } from '../modules/bookings/index.js';
import { CalendarAdminController } from '../modules/catalog/adapters/in/http/calendar-admin.controller.js';
import {
  CATALOG_REQUEST_CONTEXT,
  CatalogAdminController,
} from '../modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { ResourceWindowsController } from '../modules/catalog/adapters/in/http/resource-windows.controller.js';
import { DrizzleCalendarRepository } from '../modules/catalog/adapters/out/persistence/drizzle-calendar-repository.js';
import {
  CalendarAdminService,
  DELETE_AVAILABILITY_EXCEPTION,
} from '../modules/catalog/application/use-cases/calendar-admin.service.js';
import { catalogAdminServiceProvider } from '../modules/catalog/catalog.module.js';
import { CatalogModule } from '../modules/catalog/index.js';
import {
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../modules/identity/index.js';
import { TenantsModule } from '../modules/tenants/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import { httpIdempotencyProvider } from '../platform/http/idempotency/index.js';
import { BookingPolicyAdminController } from './booking-policy-admin.controller.js';
import { deleteAvailabilityException } from '../workflows/application/use-cases/delete-availability-exception.js';

/**
 * Explicit composition of the private catalog routes (IAM-02): the session,
 * tenant guard, permission checker, idempotency and audit that `identity`,
 * `tenants` and the platform already own, bound to the private catalog controllers.
 * It lives outside `src/modules` because it knows two business modules; both
 * depend only downwards, so no module imports back into it.
 *
 * `AppModule.register` imports it with
 * the same `IdentityModule.register(...)` result it uses for the session
 * routes, so that there is one session transport and one permission checker.
 * Public catalog routes stay in `CatalogModule`.
 */
@Module({
  imports: [CatalogModule, DatabaseModule, TenantsModule, BookingsModule],
  controllers: [
    CatalogAdminController,
    ResourceWindowsController,
    CalendarAdminController,
    BookingPolicyAdminController,
  ],
  providers: [
    catalogAdminServiceProvider,
    {
      provide: CalendarAdminService,
      inject: [DATABASE_CONNECTION, PERMISSION_CHECKER],
      useFactory: (
        connection: DatabaseConnection,
        permissions: PermissionChecker,
      ) =>
        new CalendarAdminService(
          new DrizzleCalendarRepository(connection.db),
          permissions,
        ),
    },
    {
      provide: DELETE_AVAILABILITY_EXCEPTION,
      inject: [CalendarAdminService, ACTIVE_SLOT_CLAIMS_READER],
      useFactory: deleteAvailabilityException,
    },
    httpIdempotencyProvider,
    // The catalog port is satisfied by the identity adapter, never by a fallback.
    { provide: CATALOG_REQUEST_CONTEXT, useExisting: TENANT_REQUEST_CONTEXT },
  ],
})
export class PrivateCatalogModule {
  /** `identity` is `IdentityModule.register(...)` with `http` configured. */
  static register(identity: DynamicModule): DynamicModule {
    if (identity.module !== IdentityModule) {
      throw new Error('PrivateCatalogModule needs IdentityModule.register()');
    }
    const exported = identity.exports ?? [];
    for (const token of [TENANT_REQUEST_CONTEXT, PERMISSION_CHECKER]) {
      if (!exported.includes(token)) {
        throw new Error(
          `The identity composition must export ${token.description} (configure its http settings)`,
        );
      }
    }
    return { module: PrivateCatalogModule, imports: [identity] };
  }
}
