import {
  automaticBookingOperationSchema,
  instantSchema,
  uuidSchema,
} from '@agendoxa/shared';
import {
  INTERNAL_OPERATION_NOTICE_VERSION,
  type BookingOutcomeForNotice,
  type InternalOperationNotice,
  type NoticeIneligibilityReason,
} from '../contracts/internal-operation-notices.js';

export type NoticeEligibility =
  | { readonly eligible: true; readonly notice: InternalOperationNotice }
  | { readonly eligible: false; readonly reason: NoticeIneligibilityReason };

export class InvalidInternalNoticeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidInternalNoticeError';
  }
}

/**
 * Pure domain policy for internal CRM notices (BR-NOT-12, INV-NOT-09, ADR-0003).
 *
 * - Only committed automatic confirmation (`CREATE`), cancellation (`CANCEL`),
 *   and reschedule (`RESCHEDULE`) produce a notice.
 * - Acquiring, abandoning, or expiring a `HOLD` produces no notice.
 * - Manual CRM actions get visual confirmation only; no internal notice.
 * - Failed operations produce no success notice.
 * - Reply suppression or WAHA unavailability never prevents eligibility.
 */
export function evaluateNoticeEligibility(
  outcome: BookingOutcomeForNotice,
): NoticeEligibility {
  switch (outcome.kind) {
    case 'automatic_confirmed':
      return {
        eligible: true,
        notice: validateInternalOperationNotice({
          version: INTERNAL_OPERATION_NOTICE_VERSION,
          tenantId: outcome.tenantId,
          operationId: outcome.operationId,
          bookingId: outcome.bookingId,
          operation: 'CREATE',
          confirmedAt: outcome.confirmedAt,
        }),
      };
    case 'automatic_cancelled':
      return {
        eligible: true,
        notice: validateInternalOperationNotice({
          version: INTERNAL_OPERATION_NOTICE_VERSION,
          tenantId: outcome.tenantId,
          operationId: outcome.operationId,
          bookingId: outcome.bookingId,
          operation: 'CANCEL',
          confirmedAt: outcome.confirmedAt,
        }),
      };
    case 'automatic_rescheduled':
      return {
        eligible: true,
        notice: validateInternalOperationNotice({
          version: INTERNAL_OPERATION_NOTICE_VERSION,
          tenantId: outcome.tenantId,
          operationId: outcome.operationId,
          bookingId: outcome.bookingId,
          operation: 'RESCHEDULE',
          confirmedAt: outcome.confirmedAt,
        }),
      };
    case 'hold_acquired':
    case 'hold_expired':
    case 'hold_abandoned':
      return { eligible: false, reason: 'hold_lifecycle' };
    case 'manual_booking_action':
      return { eligible: false, reason: 'manual_action' };
    case 'failed_operation':
      return { eligible: false, reason: 'failed_operation' };
  }
}

export function validateInternalOperationNotice(
  notice: InternalOperationNotice,
): InternalOperationNotice {
  if (notice.version !== INTERNAL_OPERATION_NOTICE_VERSION) {
    throw new InvalidInternalNoticeError(
      'Unsupported internal operation notice version',
    );
  }
  if (!uuidSchema.safeParse(notice.tenantId).success) {
    throw new InvalidInternalNoticeError('tenantId must be a valid UUID');
  }
  if (!uuidSchema.safeParse(notice.operationId).success) {
    throw new InvalidInternalNoticeError('operationId must be a valid UUID');
  }
  if (!uuidSchema.safeParse(notice.bookingId).success) {
    throw new InvalidInternalNoticeError('bookingId must be a valid UUID');
  }
  if (!automaticBookingOperationSchema.safeParse(notice.operation).success) {
    throw new InvalidInternalNoticeError(
      'operation must be CREATE, CANCEL, or RESCHEDULE',
    );
  }
  if (!instantSchema.safeParse(notice.confirmedAt).success) {
    throw new InvalidInternalNoticeError(
      'confirmedAt must be an RFC 3339 UTC instant',
    );
  }
  return {
    version: INTERNAL_OPERATION_NOTICE_VERSION,
    tenantId: notice.tenantId.toLowerCase(),
    operationId: notice.operationId.toLowerCase(),
    bookingId: notice.bookingId.toLowerCase(),
    operation: notice.operation,
    confirmedAt: notice.confirmedAt,
  };
}
