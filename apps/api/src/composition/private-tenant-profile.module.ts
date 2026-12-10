import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import {
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../modules/identity/index.js';
import {
  TENANT_PROFILE_REQUEST_CONTEXT,
  TenantProfileController,
} from '../modules/tenants/adapters/in/http/tenant-profile.controller.js';
import { TenantsModule } from '../modules/tenants/index.js';
import { tenantProfilesProvider } from '../modules/tenants/tenants.module.js';
import { PERMISSION_CHECKER } from '../platform/context/tenant-context.js';

/**
 * Explicit composition of the private business profile routes (IAM-05): the
 * session, permission checker and membership resolution of `identity` bound to
 * the profile that `tenants` owns. It lives outside `src/modules` because it
 * knows two business modules, and neither imports back into it.
 *
 * `AppModule` does not register it; `AppModule.register` imports it with the
 * same `IdentityModule.register(...)` result as the session routes.
 */
@Module({
  imports: [DatabaseModule, TenantsModule],
  controllers: [TenantProfileController],
  providers: [
    tenantProfilesProvider,
    {
      provide: TENANT_PROFILE_REQUEST_CONTEXT,
      useExisting: TENANT_REQUEST_CONTEXT,
    },
  ],
})
export class PrivateTenantProfileModule {
  /** `identity` is `IdentityModule.register(...)` with `http` configured. */
  static register(identity: DynamicModule): DynamicModule {
    if (identity.module !== IdentityModule) {
      throw new Error(
        'PrivateTenantProfileModule needs IdentityModule.register()',
      );
    }
    const exported = identity.exports ?? [];
    for (const token of [TENANT_REQUEST_CONTEXT, PERMISSION_CHECKER]) {
      if (!exported.includes(token)) {
        throw new Error(
          `The identity composition must export ${token.description} (configure its http settings)`,
        );
      }
    }
    return { module: PrivateTenantProfileModule, imports: [identity] };
  }
}
