import type { AutomaticBookingOperation } from '@agendoxa/shared';

// Public contract of `notifications` for internal CRM booking notices
// (NOT-01 #117, ADR-0003, UC-03 BR-NOT-12 / INV-NOT-09, CON-03 §4.4).
// Plain TypeScript: no NestJS, HTTP, Drizzle, or provider imports.

export const INTERNAL_OPERATION_NOTICE_VERSION = '1.0' as const;

export type NoticeContractVersion = typeof INTERNAL_OPERATION_NOTICE_VERSION;

/** Committed automatic booking operation projected to CRM personnel (CON-03 §4.4). */
export interface InternalOperationNotice {
  readonly version: NoticeContractVersion;
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
  readonly operation: AutomaticBookingOperation;
  readonly confirmedAt: string;
}

export type InternalNoticeProjection =
  | { readonly kind: 'visible'; readonly noticeId: string }
  | { readonly kind: 'already_visible'; readonly noticeId: string };

export type NoticeIneligibilityReason =
  'hold_lifecycle' | 'manual_action' | 'failed_operation';

export type BookingOutcomeForNotice =
  | {
      readonly kind: 'automatic_confirmed';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
      readonly confirmedAt: string;
      readonly replySuppressed?: boolean;
      readonly providerAvailable?: boolean;
    }
  | {
      readonly kind: 'automatic_cancelled';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
      readonly confirmedAt: string;
      readonly replySuppressed?: boolean;
      readonly providerAvailable?: boolean;
    }
  | {
      readonly kind: 'automatic_rescheduled';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
      readonly confirmedAt: string;
      readonly replySuppressed?: boolean;
      readonly providerAvailable?: boolean;
    }
  | {
      readonly kind: 'hold_acquired' | 'hold_expired' | 'hold_abandoned';
      readonly tenantId: string;
      readonly operationId: string;
      readonly bookingId: string;
    }
  | {
      readonly kind: 'manual_booking_action';
      readonly tenantId: string;
      readonly bookingId: string;
      readonly operation: AutomaticBookingOperation;
    }
  | {
      readonly kind: 'failed_operation';
      readonly tenantId: string;
      readonly operationId?: string;
      readonly operation: AutomaticBookingOperation;
      readonly code: string;
    };

export type SafeInternalNoticeProjection =
  | InternalNoticeProjection
  | { readonly kind: 'skipped'; readonly reason: NoticeIneligibilityReason }
  | { readonly kind: 'deferred_for_recovery' };

export interface InternalNoticeRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly operationId: string;
  readonly bookingId: string;
  readonly operation: AutomaticBookingOperation;
  readonly confirmedAt: string;
  readonly recordedAt: string;
}

export interface NoticePublicationFailure {
  readonly tenantId: string;
  readonly operationId: string;
}

export interface InternalNoticeProjector {
  project(notice: InternalOperationNotice): Promise<InternalNoticeProjection>;
  projectFromBookingOutcome(
    outcome: BookingOutcomeForNotice,
  ): Promise<
    | InternalNoticeProjection
    | { readonly kind: 'skipped'; readonly reason: NoticeIneligibilityReason }
  >;
  /**
   * Projects a notice without ever throwing or reverting the committed booking
   * when publication fails temporarily (BR-NOT-12, INV-NOT-09, INT-E34).
   */
  tryProjectSafely(
    outcome: BookingOutcomeForNotice,
    onPublicationFailure?: (failure: NoticePublicationFailure) => void,
  ): Promise<SafeInternalNoticeProjection>;
}

export const INTERNAL_NOTICE_PROJECTOR = Symbol('INTERNAL_NOTICE_PROJECTOR');
