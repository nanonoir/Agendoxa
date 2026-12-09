import type { AutomaticBookingOperation } from '@agendoxa/shared';
import type {
  InternalNoticeRecord,
  InternalOperationNotice,
} from '../../contracts/internal-operation-notices.js';

export class InvalidNoticeCursorError extends Error {
  constructor() {
    super('The internal notices cursor is invalid for this query');
    this.name = 'InvalidNoticeCursorError';
  }
}

export type UpsertInternalNoticeResult =
  | { readonly kind: 'created'; readonly record: InternalNoticeRecord }
  | { readonly kind: 'existing'; readonly record: InternalNoticeRecord };

export interface ListInternalNoticesStoreQuery {
  readonly tenantId: string;
  readonly limit: number;
  readonly cursor?: string;
  readonly operation?: AutomaticBookingOperation;
  readonly bookingId?: string;
}

export interface ListInternalNoticesStorePage {
  readonly items: readonly InternalNoticeRecord[];
  readonly nextCursor: string | null;
}

export interface InternalNoticeStore {
  /**
   * Inserts a notice keyed uniquely by `(tenantId, operationId)` or returns the
   * already projected record for that same tenant without duplicating it.
   */
  upsert(
    notice: InternalOperationNotice,
    recordedAt: string,
  ): Promise<UpsertInternalNoticeResult>;
  listByTenant(
    query: ListInternalNoticesStoreQuery,
  ): Promise<ListInternalNoticesStorePage>;
}

export interface InternalNoticeClock {
  now(): Date;
}

export const INTERNAL_NOTICE_STORE = Symbol('INTERNAL_NOTICE_STORE');
export const INTERNAL_NOTICE_CLOCK = Symbol('INTERNAL_NOTICE_CLOCK');
