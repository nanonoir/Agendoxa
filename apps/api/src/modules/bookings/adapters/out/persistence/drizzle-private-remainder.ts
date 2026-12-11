import { bookingEvents, slotClaims } from '@agendoxa/database';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { BookingCancellation } from '../../../contracts/booking-cancellation.js';
import { BookingChangeError } from '../../../contracts/booking-change-error.js';
import { BookingSelectionError } from '../../../contracts/crm-booking-occupancy.js';
import type { PrivateRemainderOccupancy } from '../../../contracts/private-remainder.js';

export class DrizzlePrivateRemainder implements PrivateRemainderOccupancy {
  constructor(
    private readonly bookings: Pick<BookingCancellation, 'lock'>,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async take(
    scope: TransactionScope,
    tenantId: string,
    bookingId: string,
    startAt: Date,
  ) {
    const source = await this.bookings.lock(scope, tenantId, bookingId);
    if (!source) throw new BookingSelectionError('not_found');
    if (
      (source.status !== 'COMPLETED' && source.status !== 'NO_SHOW') ||
      source.claim?.status !== 'CLOSED'
    ) {
      throw new BookingChangeError('not_in_private_remainder');
    }

    const tx = tenantTransactionOf(scope, tenantId);
    const closedAt = this.clock();
    const [fragment] = await tx
      .update(slotClaims)
      .set({ status: 'CLOSED', closedAt, closeReason: 'REMAINDER_REUSED' })
      .where(
        and(
          eq(slotClaims.tenantId, tenantId),
          eq(slotClaims.bookingId, bookingId),
          eq(slotClaims.resourceId, source.claim.resourceId),
          eq(slotClaims.kind, 'PRIVATE_REMAINDER'),
          eq(slotClaims.status, 'ACTIVE'),
          lte(slotClaims.startAt, startAt),
          gt(slotClaims.endAt, startAt),
        ),
      )
      .returning({
        id: slotClaims.id,
        resourceId: slotClaims.resourceId,
        endAt: slotClaims.endAt,
      });
    if (!fragment) throw new BookingChangeError('not_in_private_remainder');
    return { ...fragment, closedAt };
  }

  async split(
    scope: TransactionScope,
    {
      tenantId,
      bookingId,
      fragment,
      startAt,
      endAt,
      memberId,
    }: Parameters<PrivateRemainderOccupancy['split']>[1],
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    const usedStart = sql`${startAt.toISOString()}::timestamptz`;
    const usedEnd = sql`${endAt.toISOString()}::timestamptz`;
    // Copy the private endpoints directly so a sub-millisecond boundary is preserved.
    const {
      rows: [claim],
    } = await tx.execute<{ contained: boolean }>(sql`
      WITH consumed AS (
        SELECT tenant_id, booking_id, resource_id, start_at, end_at
        FROM ${slotClaims}
        WHERE tenant_id = ${tenantId} AND booking_id = ${bookingId}
          AND id = ${fragment.id} AND resource_id = ${fragment.resourceId}
          AND kind = 'PRIVATE_REMAINDER' AND status = 'CLOSED'
          AND start_at <= ${usedStart} AND ${usedStart} < ${usedEnd} AND ${usedEnd} <= end_at
      ), leftovers AS (
        INSERT INTO ${slotClaims} (tenant_id, booking_id, resource_id, kind, start_at, end_at)
        SELECT tenant_id, booking_id, resource_id, 'PRIVATE_REMAINDER'::claim_kind, start_at, ${usedStart}
        FROM consumed WHERE start_at < ${usedStart}
        UNION ALL
        SELECT tenant_id, booking_id, resource_id, 'PRIVATE_REMAINDER'::claim_kind, ${usedEnd}, end_at
        FROM consumed WHERE ${usedEnd} < end_at
      )
      SELECT EXISTS (SELECT 1 FROM consumed) AS contained
    `);
    if (!claim?.contained)
      throw new BookingChangeError('not_in_private_remainder');
    await tx.insert(bookingEvents).values({
      tenantId,
      bookingId,
      eventType: 'REMAINDER_REUSED',
      actorKind: 'MEMBER',
      actorMembershipId: memberId,
      occurredAt: fragment.closedAt,
    });
  }
}
