import type { DatabaseConnection } from '@agendoxa/database';
import { type FactoryProvider, Module } from '@nestjs/common';
import {
  DATABASE_CONNECTION,
  DatabaseModule,
} from '../../database/database.module.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../platform/context/tenant-context.js';
import { DrizzleInternalNoticeStore } from './adapters/out/persistence/drizzle-internal-notice-store.js';
import {
  INTERNAL_NOTICE_CLOCK,
  INTERNAL_NOTICE_STORE,
  type InternalNoticeClock,
  type InternalNoticeStore,
} from './application/ports/internal-notice-store.js';
import { ListInternalNotices } from './application/use-cases/list-internal-notices.js';
import { ProjectInternalNotice } from './application/use-cases/project-internal-notice.js';
import { INTERNAL_NOTICE_PROJECTOR } from './contracts/internal-operation-notices.js';

const systemClock: InternalNoticeClock = { now: () => new Date() };

// Opt-in provider for explicit HTTP/composition suites that supply
// `PERMISSION_CHECKER` and `INTERNAL_NOTICES_REQUEST_CONTEXT`.
export const listInternalNoticesProvider: FactoryProvider<ListInternalNotices> =
  {
    provide: ListInternalNotices,
    useFactory: (store: InternalNoticeStore, permissions: PermissionChecker) =>
      new ListInternalNotices(store, permissions),
    inject: [INTERNAL_NOTICE_STORE, PERMISSION_CHECKER],
  };

/**
 * Composition root of `notifications` (NOT-01 #117).
 * Uses the durable store. Importing this module does not publish historical
 * outcomes, register a worker, or mount an HTTP route.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: INTERNAL_NOTICE_STORE,
      useFactory: (connection: DatabaseConnection) =>
        new DrizzleInternalNoticeStore(connection),
      inject: [DATABASE_CONNECTION],
    },
    {
      provide: INTERNAL_NOTICE_CLOCK,
      useValue: systemClock,
    },
    {
      provide: ProjectInternalNotice,
      useFactory: (store: InternalNoticeStore, clock: InternalNoticeClock) =>
        new ProjectInternalNotice(store, clock),
      inject: [INTERNAL_NOTICE_STORE, INTERNAL_NOTICE_CLOCK],
    },
    {
      provide: INTERNAL_NOTICE_PROJECTOR,
      useExisting: ProjectInternalNotice,
    },
  ],
  exports: [
    INTERNAL_NOTICE_PROJECTOR,
    INTERNAL_NOTICE_STORE,
    ProjectInternalNotice,
  ],
})
export class NotificationsModule {}
