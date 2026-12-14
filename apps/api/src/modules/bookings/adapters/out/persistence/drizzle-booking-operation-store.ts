import { bookingOperationResults as records } from '@agendoxa/database';
import { and, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  AdmittedBookingOperationStore,
  BookingOperationAdmission,
  BookingOperationKey,
  BookingOperationObservation,
  BookingOperationRecovery,
  BookingOperationStore,
} from '../../../contracts/booking-operation-store.js';
import type {
  PendingBookingNotice,
  PendingBookingNotices,
} from '../../../contracts/pending-booking-notices.js';

function match(key: BookingOperationKey) {
  return and(
    eq(records.tenantId, key.tenantId),
    eq(records.requesterId, key.requesterId),
    eq(records.command, key.command),
    eq(records.operationId, key.operationId),
  );
}

const noticeOperations = {
  confirmHoldWithoutDeposit: 'CREATE',
  cancelOwnBooking: 'CANCEL',
  rescheduleOwnBooking: 'RESCHEDULE',
} as const;

const expiredMarker = {
  state: 'EXPIRED',
  inputFingerprint: null,
  admissionId: null,
  result: null,
  expiresAt: null,
} as const;

export class DrizzleBookingOperationStore
  implements
    BookingOperationStore,
    AdmittedBookingOperationStore,
    PendingBookingNotices
{
  async reserve(
    scope: TransactionScope,
    key: BookingOperationKey,
    inputFingerprint: string,
    now: Date,
  ) {
    if (await this.insertReservation(scope, key, inputFingerprint, null)) {
      return { kind: 'reserved' } as const;
    }
    const observation = await this.lookup(scope, key, now);
    if (observation.kind === 'none')
      throw new Error('Existing booking operation has no replay record');
    return observation;
  }

  async reserveAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationAdmission,
    now: Date,
  ) {
    if (
      await this.insertReservation(
        scope,
        key,
        admission.inputFingerprint,
        admission.admissionId,
      )
    ) {
      return { kind: 'reserved' } as const;
    }
    const observation = await this.lookupAdmitted(scope, key, admission, now);
    if (observation.kind === 'none')
      throw new Error('Existing booking operation has no replay record');
    return observation;
  }

  private async insertReservation(
    scope: TransactionScope,
    key: BookingOperationKey,
    inputFingerprint: string,
    admissionId: string | null,
  ): Promise<boolean> {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [inserted] = await tx
      .insert(records)
      .values({ ...key, inputFingerprint, admissionId })
      .onConflictDoNothing()
      .returning({ operationId: records.operationId });
    return inserted !== undefined;
  }

  async lookup(
    scope: TransactionScope,
    key: BookingOperationKey,
    now: Date,
  ): Promise<BookingOperationObservation> {
    return this.observe(scope, key, now);
  }

  async lookupAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationRecovery,
    now: Date,
  ): Promise<BookingOperationObservation> {
    return this.observe(scope, key, now, admission);
  }

  private async observe(
    scope: TransactionScope,
    key: BookingOperationKey,
    now: Date,
    admission?: BookingOperationRecovery,
  ): Promise<BookingOperationObservation> {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [row] = await tx
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, key.tenantId),
          eq(records.operationId, key.operationId),
        ),
      );
    if (!row) return { kind: 'none' };
    if (
      row.requesterId !== key.requesterId.toLowerCase() ||
      row.command !== key.command
    ) {
      return { kind: 'operation_id_conflict' };
    }
    if (row.state === 'EXPIRED') return { kind: 'retention_expired' };
    if (
      row.admissionId !== (admission?.admissionId.toLowerCase() ?? null) ||
      (admission?.inputFingerprint !== undefined &&
        row.inputFingerprint !== admission.inputFingerprint)
    ) {
      return { kind: 'operation_id_conflict' };
    }
    if (row.inputFingerprint === null) {
      throw new Error('Booking operation is missing its fingerprint');
    }
    if (row.state === 'RESERVED') {
      return { kind: 'uncertain', inputFingerprint: row.inputFingerprint };
    }
    if (
      row.pendingNoticeConfirmedAt === null &&
      row.expiresAt &&
      row.expiresAt <= now
    ) {
      await tx.update(records).set(expiredMarker).where(match(key));
      return { kind: 'retention_expired' };
    }
    return {
      kind: 'recorded',
      inputFingerprint: row.inputFingerprint,
      result: row.result,
    };
  }

  async record(
    scope: TransactionScope,
    key: BookingOperationKey,
    inputFingerprint: string,
    result: { readonly kind: 'ok' | 'refused' },
    expiresAt: Date,
  ): Promise<void> {
    await this.finalize(
      scope,
      key,
      { admissionId: null, inputFingerprint },
      result,
      expiresAt,
    );
  }

  async recordAdmitted(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: BookingOperationAdmission,
    result: { readonly kind: 'ok' | 'refused' },
    expiresAt: Date,
    notice?: { readonly bookingId: string; readonly confirmedAt: Date },
  ): Promise<void> {
    const announces = result.kind === 'ok' && key.command !== 'createHold';
    const requires = announces && key.command === 'confirmHoldWithoutDeposit';
    if ((requires && !notice) || (!announces && notice)) {
      throw new Error(
        'Notice fact does not match the booking operation outcome',
      );
    }
    await this.finalize(scope, key, admission, result, expiresAt, notice);
  }

  private async finalize(
    scope: TransactionScope,
    key: BookingOperationKey,
    admission: {
      readonly admissionId: string | null;
      readonly inputFingerprint: string;
    },
    result: { readonly kind: 'ok' | 'refused' },
    expiresAt: Date,
    notice?: { readonly bookingId: string; readonly confirmedAt: Date },
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [updated] = await tx
      .update(records)
      .set({
        state: 'RECORDED',
        result,
        expiresAt,
        ...(notice && {
          pendingNoticeBookingId: notice.bookingId,
          pendingNoticeConfirmedAt: notice.confirmedAt,
        }),
      })
      .where(
        and(
          match(key),
          eq(records.state, 'RESERVED'),
          eq(records.inputFingerprint, admission.inputFingerprint),
          admission.admissionId === null
            ? isNull(records.admissionId)
            : eq(records.admissionId, admission.admissionId),
        ),
      )
      .returning({ operationId: records.operationId });
    if (!updated)
      throw new Error('Booking operation has no matching reservation');
  }

  async listPending(
    scope: TransactionScope,
    {
      tenantId,
      limit = 100,
    }: Parameters<PendingBookingNotices['listPending']>[1],
  ): Promise<readonly PendingBookingNotice[]> {
    const tx = tenantTransactionOf(scope, tenantId);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError(
        'Pending booking notice limit must be a positive integer',
      );
    }
    const rows = await tx
      .select({
        operationId: records.operationId,
        command: records.command,
        bookingId: records.pendingNoticeBookingId,
        confirmedAt: records.pendingNoticeConfirmedAt,
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          isNotNull(records.pendingNoticeConfirmedAt),
        ),
      )
      .orderBy(records.pendingNoticeConfirmedAt, records.operationId)
      .limit(Math.min(limit, 500));
    return rows.map(({ operationId, command, bookingId, confirmedAt }) => {
      if (command === 'createHold' || !bookingId || !confirmedAt) {
        throw new Error('Invalid pending booking notice');
      }
      return {
        version: '1.0',
        tenantId,
        operationId,
        bookingId,
        operation: noticeOperations[command],
        confirmedAt: confirmedAt.toISOString(),
      };
    });
  }

  async markProjected(
    scope: TransactionScope,
    {
      tenantId,
      operationIds,
    }: Parameters<PendingBookingNotices['markProjected']>[1],
  ): Promise<void> {
    const tx = tenantTransactionOf(scope, tenantId);
    if (operationIds.length === 0) return;
    await tx
      .update(records)
      .set({ pendingNoticeBookingId: null, pendingNoticeConfirmedAt: null })
      .where(
        and(
          eq(records.tenantId, tenantId),
          inArray(records.operationId, operationIds),
          isNotNull(records.pendingNoticeConfirmedAt),
        ),
      );
  }

  /** Bounded tenant maintenance for expired payloads that never get another lookup. */
  async expireResults(
    scope: TransactionScope,
    tenantId: string,
    now: Date,
    limit: number,
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    const due = tx
      .select({
        requesterId: records.requesterId,
        command: records.command,
        operationId: records.operationId,
      })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.state, 'RECORDED'),
          isNull(records.pendingNoticeConfirmedAt),
          lte(records.expiresAt, now),
        ),
      )
      .orderBy(
        records.expiresAt,
        records.requesterId,
        records.command,
        records.operationId,
      )
      .limit(limit);
    const updated = await tx
      .update(records)
      .set(expiredMarker)
      .where(
        and(
          eq(records.tenantId, tenantId),
          sql`(${records.requesterId}, ${records.command}, ${records.operationId}) IN (${due})`,
        ),
      )
      .returning({ operationId: records.operationId });
    return updated.length;
  }
}
