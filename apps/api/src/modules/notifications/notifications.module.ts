import { type FactoryProvider, Module } from '@nestjs/common';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../platform/context/tenant-context.js';
import { InMemoryInternalNoticeStore } from './adapters/out/memory/in-memory-internal-notice-store.js';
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
 * Uses `InMemoryInternalNoticeStore` until the PostgreSQL table migration is
 * coordinated with the open Drizzle migration chain. No I/O happens at startup.
 */
@Module({
  providers: [
    {
      provide: INTERNAL_NOTICE_STORE,
      useFactory: () => new InMemoryInternalNoticeStore(),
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
