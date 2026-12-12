import {
  bookingEvents,
  bookings,
  slotClaims,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  BookingCancellation,
  CancelBookingWrite,
  LateBookingChangeFact,
  LateBookingChangeReader,
} from '../../../contracts/booking-cancellation.js';

export class DrizzleBookingCancellationRepository implements BookingCancellation, LateBookingChangeReader {
  constructor(private readonly connection: DatabaseConnection) {}

  async lock(scope: TransactionScope, tenantId: string, bookingId: string) {
    const tx = tenantTransactionOf(scope, tenantId);
    const [booking] = await tx
      .select({
        id: bookings.id,
        customerId: bookings.customerId,
        serviceId: bookings.serviceId,
        agreedPrice: bookings.agreedPrice,
        depositException: bookings.depositException,
        status: bookings.status,
        origin: bookings.origin,
        holdExpiresAt: bookings.holdExpiresAt,
        holdReleaseDueAt: bookings.holdReleaseDueAt,
        requiredDeposit: bookings.requiredDeposit,
        noticeMinutes: bookings.noticeSnapshot,
        depositRefundPolicy: bookings.depositRefundPolicySnapshot,
      })
      .from(bookings)
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId)))
      .for('update');
    if (!booking) return null;

    const [claim] = await tx
      .select({
        id: slotClaims.id,
        resourceId: slotClaims.resourceId,
        startAt: slotClaims.startAt,
        endAt: slotClaims.endAt,
        status: slotClaims.status,
      })
      .from(slotClaims)
      .where(and(
        eq(slotClaims.tenantId, tenantId),
        eq(slotClaims.bookingId, bookingId),
        eq(slotClaims.kind, 'BOOKING'),
      ))
      .orderBy(sql`${slotClaims.closedAt} DESC NULLS FIRST`, desc(slotClaims.createdAt), desc(slotClaims.id))
      .limit(1)
      .for('update');
    return { ...booking, claim: claim ?? null };
  }

  async transitionHold(
    scope: TransactionScope,
    input: { tenantId: string; bookingId: string; claimId: string; now: Date; status: 'CONFIRMED' | 'EXPIRED' },
  ) {
    const { tenantId, bookingId, claimId, now, status } = input;
    const tx = tenantTransactionOf(scope, tenantId);
    if (status === 'EXPIRED') {
      await closeBookingClaim(tx, tenantId, bookingId, claimId, now, 'HOLD_EXPIRED');
    }
    const [updated] = await tx.update(bookings)
      .set({ status, updatedAt: now })
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId), eq(bookings.status, 'HOLD')))
      .returning({ id: bookings.id });
    if (!updated) throw new Error('HOLD transition requires the locked HOLD');
    await tx.insert(bookingEvents).values({
      tenantId, bookingId, eventType: status, fromStatus: 'HOLD', toStatus: status,
      actorKind: status === 'CONFIRMED' ? 'CUSTOMER' : 'SYSTEM', occurredAt: now,
    });
  }

  async cancel(scope: TransactionScope, input: CancelBookingWrite) {
    const { tenantId, target, now, cause, reason, memberId, late, adminExceptionReason } = input;
    const tx = tenantTransactionOf(scope, tenantId);
    await closeBookingClaim(tx, tenantId, target.id, target.claim.id, now, cause);

    const [cancelled] = await tx.update(bookings)
      .set({ status: 'CANCELLED', updatedAt: now, cancelReason: reason })
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, target.id), eq(bookings.status, target.status)))
      .returning({ id: bookings.id });
    if (!cancelled) throw new Error('Cancellation requires the locked booking status');

    await tx.insert(bookingEvents).values({
      tenantId,
      bookingId: target.id,
      eventType: 'CANCELLED',
      fromStatus: target.status,
      toStatus: 'CANCELLED',
      actorKind: memberId ? 'MEMBER' : 'CUSTOMER',
      actorMembershipId: memberId,
      reason: reason ?? cause,
      lateChangeKind: late ? 'LATE_CANCELLATION' : null,
      occurredAt: now,
    });
    if (adminExceptionReason && memberId) {
      await tx.insert(bookingEvents).values({
        tenantId,
        bookingId: target.id,
        eventType: 'LATE_CHANGE_ADMIN_EXCEPTION',
        actorKind: 'MEMBER',
        actorMembershipId: memberId,
        reason: adminExceptionReason,
        occurredAt: now,
      });
    }
  }

  async listLateChanges(tenantId: string, requesterId: string): Promise<readonly LateBookingChangeFact[]> {
    const rows = await this.connection.db
      .select({
        id: bookingEvents.id,
        bookingId: bookingEvents.bookingId,
        occurredAt: bookingEvents.occurredAt,
        kind: bookingEvents.lateChangeKind,
      })
      .from(bookingEvents)
      .innerJoin(bookings, and(eq(bookings.tenantId, bookingEvents.tenantId), eq(bookings.id, bookingEvents.bookingId)))
      .where(and(
        eq(bookingEvents.tenantId, tenantId),
        eq(bookings.customerId, requesterId),
        isNotNull(bookingEvents.lateChangeKind),
      ))
      .orderBy(desc(bookingEvents.occurredAt), desc(bookingEvents.id));
    return rows.flatMap(({ kind, ...row }) => kind === null ? [] : [{ ...row, kind }]);
  }
}

export async function closeBookingClaim(tx: DatabaseTransaction, tenantId: string, bookingId: string, claimId: string, now: Date, closeReason: string) {
    const [closed] = await tx.update(slotClaims)
      .set({ status: 'CLOSED', closedAt: now, closeReason })
      .where(and(
        eq(slotClaims.tenantId, tenantId),
        eq(slotClaims.id, claimId),
        eq(slotClaims.bookingId, bookingId),
        eq(slotClaims.kind, 'BOOKING'),
        eq(slotClaims.status, 'ACTIVE'),
      ))
      .returning({ id: slotClaims.id });
    if (!closed) throw new Error('The booking change requires the locked active booking claim');
}
