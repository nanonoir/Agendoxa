import { bookingEvents, bookings } from '@agendoxa/database';
import { and, count, eq } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { BookingCancellation } from '../../../contracts/booking-cancellation.js';
import type {
  BookingReschedule,
  RescheduleWrite,
} from '../../../contracts/booking-reschedule.js';
import { closeBookingClaim } from './drizzle-booking-cancellation-repository.js';

export class DrizzleBookingRescheduleRepository implements BookingReschedule {
  constructor(private readonly source: Pick<BookingCancellation, 'lock'>) {}

  lock(scope: TransactionScope, tenantId: string, bookingId: string) {
    return this.source.lock(scope, tenantId, bookingId);
  }

  async countMoves(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
  ) {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select({ total: count() })
      .from(bookingEvents)
      .where(
        and(
          eq(bookingEvents.tenantId, tenantId),
          eq(bookingEvents.bookingId, bookingId),
          eq(bookingEvents.eventType, 'RESCHEDULED'),
        ),
      );
    return row.total;
  }

  async stageMove(scope: TransactionScope, input: RescheduleWrite) {
    const {
      tenantId,
      bookingId,
      claimId,
      at,
      serviceId,
      agreedPrice,
      noticeMinutes,
      depositRefundPolicy,
    } = input;
    const tx = tenantTransactionOf(scope, tenantId);
    await closeBookingClaim(
      tx,
      tenantId,
      bookingId,
      claimId,
      at,
      'RESCHEDULED',
    );
    const [updated] = await tx
      .update(bookings)
      .set({
        serviceId,
        agreedPrice,
        noticeSnapshot: noticeMinutes,
        depositRefundPolicySnapshot: depositRefundPolicy,
        updatedAt: at,
      })
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.id, bookingId),
          eq(bookings.status, 'CONFIRMED'),
        ),
      )
      .returning({ id: bookings.id });
    if (!updated)
      throw new Error('Reschedule requires the locked confirmed booking');
  }

  async appendMove(
    scope: TransactionScope,
    input: Parameters<BookingReschedule['appendMove']>[1],
  ) {
    const { tenantId, bookingId, at, memberId, cause, late, exception } = input;
    const tx = tenantTransactionOf(scope, tenantId);
    await tx.insert(bookingEvents).values({
      tenantId,
      bookingId,
      eventType: 'RESCHEDULED',
      fromStatus: 'CONFIRMED',
      toStatus: 'CONFIRMED',
      actorKind: memberId ? 'MEMBER' : 'CUSTOMER',
      actorMembershipId: memberId,
      reason: cause,
      lateChangeKind: late ? 'LATE_RESCHEDULE' : null,
      occurredAt: at,
    });
    if (exception && memberId) {
      await tx.insert(bookingEvents).values({
        tenantId,
        bookingId,
        actorKind: 'MEMBER',
        actorMembershipId: memberId,
        reason: exception.reason,
        occurredAt: at,
        eventType:
          exception.limit && exception.late
            ? 'RESCHEDULE_LIMIT_AND_LATE_CHANGE_ADMIN_EXCEPTION'
            : exception.limit
              ? 'RESCHEDULE_LIMIT_ADMIN_EXCEPTION'
              : 'LATE_CHANGE_ADMIN_EXCEPTION',
      });
    }
  }
}
