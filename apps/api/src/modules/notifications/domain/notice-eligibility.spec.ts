import { describe, expect, it } from 'vitest';
import {
  INTERNAL_OPERATION_NOTICE_VERSION,
  type InternalOperationNotice,
} from '../contracts/internal-operation-notices.js';
import {
  evaluateNoticeEligibility,
  InvalidInternalNoticeError,
  validateInternalOperationNotice,
} from './notice-eligibility.js';

const TENANT_ID = '2D4C6E8A-1B3D-4F5A-9C7E-0A2B4C6D8E01';
const OPERATION_ID = '9F1B2C3D-4E5F-4A6B-8C7D-1E2F3A4B5C6D';
const BOOKING_ID = '3A4B5C6D-7E8F-4A9B-8C1D-2E3F4A5B6C7D';
const CONFIRMED_AT = '2026-04-20T14:15:00Z';

describe('notice-eligibility domain policy (BR-NOT-12 / INV-NOT-09)', () => {
  it('maps committed automatic CREATE, CANCEL, and RESCHEDULE and normalizes UUID casing', () => {
    const created = evaluateNoticeEligibility({
      kind: 'automatic_confirmed',
      tenantId: TENANT_ID,
      operationId: OPERATION_ID,
      bookingId: BOOKING_ID,
      confirmedAt: CONFIRMED_AT,
    });
    expect(created).toEqual({
      eligible: true,
      notice: {
        version: INTERNAL_OPERATION_NOTICE_VERSION,
        tenantId: TENANT_ID.toLowerCase(),
        operationId: OPERATION_ID.toLowerCase(),
        bookingId: BOOKING_ID.toLowerCase(),
        operation: 'CREATE',
        confirmedAt: CONFIRMED_AT,
      },
    });

    const cancelled = evaluateNoticeEligibility({
      kind: 'automatic_cancelled',
      tenantId: TENANT_ID,
      operationId: OPERATION_ID,
      bookingId: BOOKING_ID,
      confirmedAt: CONFIRMED_AT,
    });
    expect(cancelled.eligible && cancelled.notice.operation).toBe('CANCEL');

    const rescheduled = evaluateNoticeEligibility({
      kind: 'automatic_rescheduled',
      tenantId: TENANT_ID,
      operationId: OPERATION_ID,
      bookingId: BOOKING_ID,
      confirmedAt: CONFIRMED_AT,
    });
    expect(rescheduled.eligible && rescheduled.notice.operation).toBe(
      'RESCHEDULE',
    );
  });

  it('rejects hold lifecycle, manual CRM actions, and failed operations', () => {
    expect(
      evaluateNoticeEligibility({
        kind: 'hold_acquired',
        tenantId: TENANT_ID,
        operationId: OPERATION_ID,
        bookingId: BOOKING_ID,
      }),
    ).toEqual({
      eligible: false,
      reason: 'hold_lifecycle',
    });
    expect(
      evaluateNoticeEligibility({
        kind: 'hold_expired',
        tenantId: TENANT_ID,
        operationId: OPERATION_ID,
        bookingId: BOOKING_ID,
      }),
    ).toEqual({
      eligible: false,
      reason: 'hold_lifecycle',
    });
    expect(
      evaluateNoticeEligibility({
        kind: 'hold_abandoned',
        tenantId: TENANT_ID,
        operationId: OPERATION_ID,
        bookingId: BOOKING_ID,
      }),
    ).toEqual({
      eligible: false,
      reason: 'hold_lifecycle',
    });
    expect(
      evaluateNoticeEligibility({
        kind: 'manual_booking_action',
        tenantId: TENANT_ID,
        bookingId: BOOKING_ID,
        operation: 'CREATE',
      }),
    ).toEqual({
      eligible: false,
      reason: 'manual_action',
    });
    expect(
      evaluateNoticeEligibility({
        kind: 'failed_operation',
        tenantId: TENANT_ID,
        operationId: OPERATION_ID,
        operation: 'CREATE',
        code: 'slot_unavailable',
      }),
    ).toEqual({
      eligible: false,
      reason: 'failed_operation',
    });
  });

  it('validates schema invariants for version, UUIDs, operation, and UTC instant', () => {
    const valid: InternalOperationNotice = {
      version: INTERNAL_OPERATION_NOTICE_VERSION,
      tenantId: TENANT_ID.toLowerCase(),
      operationId: OPERATION_ID.toLowerCase(),
      bookingId: BOOKING_ID.toLowerCase(),
      operation: 'CREATE',
      confirmedAt: CONFIRMED_AT,
    };

    expect(validateInternalOperationNotice(valid)).toEqual(valid);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        version: '2.0' as unknown as '1.0',
      }),
    ).toThrow(InvalidInternalNoticeError);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        tenantId: 'not-a-uuid',
      }),
    ).toThrow(InvalidInternalNoticeError);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        operationId: 'not-a-uuid',
      }),
    ).toThrow(InvalidInternalNoticeError);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        bookingId: 'not-a-uuid',
      }),
    ).toThrow(InvalidInternalNoticeError);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        operation: 'HOLD' as unknown as 'CREATE',
      }),
    ).toThrow(InvalidInternalNoticeError);

    expect(() =>
      validateInternalOperationNotice({
        ...valid,
        confirmedAt: '2026-04-20T14:15:00-03:00',
      }),
    ).toThrow(InvalidInternalNoticeError);
  });
});
