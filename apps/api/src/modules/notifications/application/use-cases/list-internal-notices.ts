import {
  INTERNAL_NOTICE_PAGE_DEFAULT_LIMIT,
  type AutomaticBookingOperation,
  type InternalNoticePage,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type { InternalNoticeStore } from '../ports/internal-notice-store.js';

export interface ListInternalNoticesInput {
  readonly limit?: number;
  readonly cursor?: string;
  readonly operation?: AutomaticBookingOperation;
  readonly bookingId?: string;
}

/**
 * Authorized CRM query for internal booking notices (NOT-01 #117, API-DM-07/08).
 * Enforces `schedule.view` via `PermissionChecker` and scopes strictly to
 * `context.tenantId`, omitting `tenantId` from the returned API view.
 */
export class ListInternalNotices {
  constructor(
    private readonly store: InternalNoticeStore,
    private readonly permissions: PermissionChecker,
  ) {}

  async execute(
    context: TenantContext,
    input: ListInternalNoticesInput = {},
  ): Promise<InternalNoticePage> {
    await this.permissions.require(context, 'schedule.view');
    const page = await this.store.listByTenant({
      tenantId: context.tenantId.toLowerCase(),
      limit: input.limit ?? INTERNAL_NOTICE_PAGE_DEFAULT_LIMIT,
      cursor: input.cursor,
      operation: input.operation,
      bookingId: input.bookingId?.toLowerCase(),
    });
    return {
      items: page.items.map(
        ({
          id,
          operationId,
          bookingId,
          operation,
          confirmedAt,
          recordedAt,
        }) => ({
          id,
          operationId,
          bookingId,
          operation,
          confirmedAt,
          recordedAt,
        }),
      ),
      nextCursor: page.nextCursor,
    };
  }
}
