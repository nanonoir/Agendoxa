import { bookingEvents, bookings, slotClaims } from '@agendoxa/database';
import { and, desc, eq, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  BookingOutcomeRepository,
  BookingOutcomeWrite,
} from '../../../application/ports/booking-outcome-repository.js';

export class DrizzleBookingOutcomeRepository implements BookingOutcomeRepository {
  async lock(scope: TransactionScope, tenantId: string, bookingId: string) {
    const tx = tenantTransactionOf(scope, tenantId);
    const [booking] = await tx
      .select({ status: bookings.status })
      .from(bookings)
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId)))
      .for('update');
    if (!booking) return null;

    const [claim] = await tx
      .select({
        id: slotClaims.id,
        status: slotClaims.status,
        // The server clock has millisecond precision. Round the threshold up to
        // the first clock tick that is at or after the stored instant.
        startAt:
          sql`date_trunc('milliseconds', ${slotClaims.startAt} + interval '999 microseconds')`.mapWith(
            slotClaims.startAt,
          ),
      })
      .from(slotClaims)
      .where(
        and(
          eq(slotClaims.tenantId, tenantId),
          eq(slotClaims.bookingId, bookingId),
          eq(slotClaims.kind, 'BOOKING'),
        ),
      )
      .orderBy(
        sql`${slotClaims.closedAt} DESC NULLS FIRST`,
        desc(slotClaims.createdAt),
        desc(slotClaims.id),
      )
      .limit(1)
      .for('update');
    return { ...booking, claim: claim ?? null };
  }

  async save(scope: TransactionScope, update: BookingOutcomeWrite) {
    const {
      tenantId,
      bookingId,
      fromStatus,
      outcome,
      now,
      reason,
      memberId,
      claimToReplace,
    } = update;
    const tx = tenantTransactionOf(scope, tenantId);
    if (claimToReplace) {
      const claim = and(
        eq(slotClaims.tenantId, tenantId),
        eq(slotClaims.bookingId, bookingId),
        eq(slotClaims.id, claimToReplace),
        eq(slotClaims.kind, 'BOOKING'),
      );
      const [closed] = await tx
        .update(slotClaims)
        .set({ status: 'CLOSED', closedAt: now, closeReason: outcome })
        .where(and(claim, eq(slotClaims.status, 'ACTIVE')))
        .returning({ id: slotClaims.id });
      if (!closed)
        throw new Error(
          'Recording an outcome requires the locked active booking claim',
        );

      const remainderStart = sql`greatest(${now.toISOString()}::timestamptz, ${slotClaims.startAt})`;
      // Copy the stored endpoint in PostgreSQL so sub-millisecond capacity stays private.
      await tx.execute(sql`
        INSERT INTO ${slotClaims} (tenant_id, booking_id, resource_id, kind, start_at, end_at)
        SELECT ${slotClaims.tenantId}, ${slotClaims.bookingId}, ${slotClaims.resourceId},
               'PRIVATE_REMAINDER', ${remainderStart}, ${slotClaims.endAt}
        FROM ${slotClaims}
        WHERE ${claim} AND ${remainderStart} < ${slotClaims.endAt}
      `);
    }

    const [saved] = await tx
      .update(bookings)
      .set({ status: outcome, updatedAt: now })
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.id, bookingId),
          eq(bookings.status, fromStatus),
        ),
      )
      .returning({ id: bookings.id });
    if (!saved)
      throw new Error(
        'Recording or correcting an outcome requires the locked booking status',
      );

    await tx.insert(bookingEvents).values({
      tenantId,
      bookingId,
      eventType: claimToReplace ? 'OUTCOME_RECORDED' : 'OUTCOME_CORRECTED',
      fromStatus,
      toStatus: outcome,
      actorKind: 'MEMBER',
      actorMembershipId: memberId,
      occurredAt: now,
      reason,
    });
  }
}
