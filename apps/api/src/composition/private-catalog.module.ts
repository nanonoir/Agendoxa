import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import {
  CATALOG_REQUEST_CONTEXT,
  CatalogAdminController,
} from '../modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { CalendarsReadController } from '../modules/catalog/adapters/in/http/calendars-read.controller.js';
import { ResourceWindowsController } from '../modules/catalog/adapters/in/http/resource-windows.controller.js';
import { catalogAdminServiceProvider } from '../modules/catalog/catalog.module.js';
import { CatalogModule } from '../modules/catalog/index.js';
import {
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../modules/identity/index.js';
import { TenantsModule } from '../modules/tenants/index.js';
import { PERMISSION_CHECKER } from '../platform/context/tenant-context.js';
import { httpIdempotencyProvider } from '../platform/http/idempotency/index.js';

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
  imports: [CatalogModule, DatabaseModule, TenantsModule],
  controllers: [
    CatalogAdminController,
    CalendarsReadController,
    ResourceWindowsController,
  ],
  providers: [
    catalogAdminServiceProvider,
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
