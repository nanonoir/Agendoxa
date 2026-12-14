import { type DynamicModule, Module } from '@nestjs/common';
import {
  IdentityModule,
  TENANT_REQUEST_CONTEXT,
} from '../modules/identity/index.js';
import {
  INTERNAL_NOTICES_REQUEST_CONTEXT,
  InternalNoticesController,
} from '../modules/notifications/adapters/in/http/internal-notices.controller.js';
import {
  INTERNAL_NOTICE_STORE,
  type InternalNoticeStore,
} from '../modules/notifications/application/ports/internal-notice-store.js';
import { ListInternalNotices } from '../modules/notifications/application/use-cases/list-internal-notices.js';
import { NotificationsModule } from '../modules/notifications/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import { OperationNoticeConnector } from '../workflows/notifications/operation-notice-connector.js';
import { OperationNoticesModule } from '../workflows/notifications/operation-notices.module.js';

/**
 * A process may stop between a commercial commit and its projection, and the
 * next conversation of that tenant may be far away. Reading the notices
 * therefore projects what is still pending first, after authorization; the
 * connector is idempotent and never rejects.
 */
function recoveringStore(
  store: InternalNoticeStore,
  connector: OperationNoticeConnector,
): InternalNoticeStore {
  return {
    upsert: (notice, recordedAt) => store.upsert(notice, recordedAt),
    listByTenant: async (query) => {
      await connector.projectPending(query.tenantId);
      return store.listByTenant(query);
    },
  };
}

@Module({
  imports: [NotificationsModule, OperationNoticesModule],
  controllers: [InternalNoticesController],
  providers: [
    {
      provide: INTERNAL_NOTICES_REQUEST_CONTEXT,
      useExisting: TENANT_REQUEST_CONTEXT,
    },
    {
      provide: ListInternalNotices,
      useFactory: (
        store: InternalNoticeStore,
        permissions: PermissionChecker,
        connector: OperationNoticeConnector,
      ) =>
        new ListInternalNotices(recoveringStore(store, connector), permissions),
      inject: [
        INTERNAL_NOTICE_STORE,
        PERMISSION_CHECKER,
        OperationNoticeConnector,
      ],
    },
  ],
})
export class PrivateNoticesModule {
  /** `identity` is `IdentityModule.register(...)` with `http` configured. */
  static register(identity: DynamicModule): DynamicModule {
    if (identity.module !== IdentityModule) {
      throw new Error('PrivateNoticesModule needs IdentityModule.register()');
    }
    const exported = identity.exports ?? [];
    for (const token of [TENANT_REQUEST_CONTEXT, PERMISSION_CHECKER]) {
      if (!exported.includes(token)) {
        throw new Error(
          `The identity composition must export ${token.description} (configure its http settings)`,
        );
      }
    }
    return { module: PrivateNoticesModule, imports: [identity] };
  }
}
