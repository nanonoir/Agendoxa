import {
  bookingEvents,
  bookings,
  slotClaims,
  type DatabaseConnection,
} from '@agendoxa/database';
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import { DATABASE_CONNECTION } from '../../../../../database/database.module.js';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  BookingFilters,
  BookingPosition,
  BookingReadRepository,
  OwnBookingRow,
} from '../../../application/ports/booking-read-repository.js';
import type {
  AgendaBookingSelection,
  BookingNoShowCounts,
} from '../../../contracts/booking-reads.js';

import type { ActiveHoldReader } from '../../../contracts/active-hold-reader.js';
import type { CustomerBookingIndicators } from '../../../contracts/customer-booking-indicators.js';
import type { OwnBookingsQuery } from '../../../contracts/own-bookings.js';

const problematicNoShowThreshold = 2;

const occupyingBookingStatuses = [
  'HOLD',
  'PENDING_PAYMENT_REVIEW',
  'CONFIRMED',
] as const satisfies readonly OwnBookingRow['status'][];

@Injectable()
export class DrizzleBookingReadRepository
  implements
    BookingReadRepository,
    BookingNoShowCounts,
    CustomerBookingIndicators,
    ActiveHoldReader
{
  constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  private bookingWithClaim(
    tenantId: string,
    bookingId?: string,
    scope?: TransactionScope,
  ) {
    const db = scope
      ? tenantTransactionOf(scope, tenantId)
      : this.connection.db;
    const claim = db
      .selectDistinctOn([slotClaims.bookingId], {
        bookingId: slotClaims.bookingId,
        resourceId: slotClaims.resourceId,
        startAt: slotClaims.startAt,
        endAt: slotClaims.endAt,
        status: slotClaims.status,
      })
      .from(slotClaims)
      .where(
        and(
          eq(slotClaims.tenantId, tenantId),
          bookingId ? eq(slotClaims.bookingId, bookingId) : undefined,
          eq(slotClaims.kind, 'BOOKING'),
        ),
      )
      // Active claims have no closedAt. Pick one claim before applying search filters.
      .orderBy(
        asc(slotClaims.bookingId),
        sql`${slotClaims.closedAt} desc nulls first`,
        desc(slotClaims.createdAt),
        desc(slotClaims.id),
      )
      .as('selected_claim');

    const record = {
      id: bookings.id,
      customerId: bookings.customerId,
      serviceId: bookings.serviceId,
      resourceId: claim.resourceId,
      startAt: claim.startAt,
      endAt: claim.endAt,
      status: bookings.status,
      origin: bookings.origin,
      attendeeName: bookings.attendeeName,
      attendeePhone: bookings.attendeePhone,
      agreedPrice: bookings.agreedPrice,
      requiredDeposit: bookings.requiredDeposit,
      holdExpiresAt: bookings.holdExpiresAt,
      noticeMinutes: bookings.noticeSnapshot,
      depositRefundPolicy: bookings.depositRefundPolicySnapshot,
      blockedException: bookings.blockedException,
      depositException: bookings.depositException,
      createdByMembershipId: bookings.createdByMembershipId,
      cancelReason: bookings.cancelReason,
      createdAt: bookings.createdAt,
      updatedAt: bookings.updatedAt,
    };
    return { db, claim, record };
  }

  async findPage(
    tenantId: string,
    filters: BookingFilters,
    limit: number,
    after: BookingPosition | null,
  ) {
    const { db, claim, record } = this.bookingWithClaim(tenantId);
    const order = filters.sort === '-startAt' ? desc : asc;
    const position = sql`(${claim.startAt}, ${bookings.id})`;
    const boundary =
      after && sql`(${after.startAt}::timestamptz, ${after.id}::uuid)`;

    return db
      .select({
        record,
        cursorStartAt: sql<string>`to_char(${claim.startAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(bookings)
      .innerJoin(claim, eq(claim.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          filters.customerId
            ? eq(bookings.customerId, filters.customerId)
            : undefined,
          filters.status.length
            ? inArray(bookings.status, filters.status)
            : undefined,
          filters.from ? gte(claim.startAt, new Date(filters.from)) : undefined,
          filters.to ? lt(claim.startAt, new Date(filters.to)) : undefined,
          boundary
            ? filters.sort === '-startAt'
              ? lt(position, boundary)
              : gt(position, boundary)
            : undefined,
        ),
      )
      .orderBy(order(claim.startAt), order(bookings.id))
      .limit(limit);
  }

  async listActiveHoldExpiries(
    tenantId: string,
    customerIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, Date>> {
    if (customerIds.length === 0) return new Map();
    const rows = await this.connection.db
      .select({
        customerId: bookings.customerId,
        expiresAt: bookings.holdExpiresAt,
      })
      .from(bookings)
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          inArray(bookings.customerId, [...customerIds]),
          eq(bookings.status, 'HOLD'),
          gt(bookings.holdExpiresAt, now),
        ),
      )
      .orderBy(desc(bookings.holdExpiresAt));
    // Ordered latest first, so the earliest expiry is the one kept.
    return new Map(
      rows.flatMap((row) =>
        row.expiresAt ? [[row.customerId, row.expiresAt] as const] : [],
      ),
    );
  }

  async find(tenantId: string, id: string, scope?: TransactionScope) {
    const { db, claim, record } = this.bookingWithClaim(tenantId, id, scope);
    const [booking] = await db
      .select(record)
      .from(bookings)
      .innerJoin(claim, eq(claim.bookingId, bookings.id))
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, id)));
    return booking ?? null;
  }

  async findForAgenda(tenantId: string, selection: AgendaBookingSelection) {
    const { db, claim, record } = this.bookingWithClaim(tenantId);
    return db
      .select(record)
      .from(bookings)
      .innerJoin(claim, eq(claim.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          inArray(claim.resourceId, selection.resourceIds),
          lt(claim.startAt, selection.to),
          gt(claim.endAt, selection.from),
          or(
            inArray(bookings.status, ['COMPLETED', 'NO_SHOW']),
            and(
              eq(claim.status, 'ACTIVE'),
              inArray(bookings.status, occupyingBookingStatuses),
            ),
          ),
        ),
      )
      .orderBy(asc(claim.startAt), asc(bookings.id));
  }

  async findCompletedVisitGroups({
    tenantId,
    customerId,
    resourceIds,
  }: OwnBookingsQuery & { readonly resourceIds: readonly string[] }) {
    const { db, claim } = this.bookingWithClaim(tenantId);
    const latest = sql`max(${claim.startAt})`;
    return db
      .select({
        serviceId: bookings.serviceId,
        resourceId: claim.resourceId,
        count: count(),
        lastVisitAt: sql<string>`to_char(${latest} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(bookings)
      .innerJoin(claim, eq(claim.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.customerId, customerId),
          eq(bookings.status, 'COMPLETED'),
          isNull(bookings.attendeeName),
          inArray(claim.resourceId, resourceIds),
        ),
      )
      .groupBy(bookings.serviceId, claim.resourceId)
      .orderBy(desc(latest));
  }

  async findOwnBookings(
    { tenantId, customerId, resourceIds }: OwnBookingsQuery,
    now: Date,
  ) {
    const { db, claim, record } = this.bookingWithClaim(tenantId);
    return db
      .select({
        id: record.id,
        serviceId: record.serviceId,
        resourceId: record.resourceId,
        startAt: record.startAt,
        endAt: record.endAt,
        attendeeName: record.attendeeName,
        status: sql<OwnBookingRow['status']>`${record.status}`,
      })
      .from(bookings)
      .innerJoin(claim, eq(claim.bookingId, bookings.id))
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.customerId, customerId),
          eq(claim.status, 'ACTIVE'),
          inArray(bookings.status, occupyingBookingStatuses),
          gt(claim.startAt, now),
          resourceIds === undefined
            ? undefined
            : inArray(claim.resourceId, resourceIds),
        ),
      )
      .orderBy(asc(claim.startAt), asc(bookings.id));
  }

  async countNoShows(tenantId: string, requesterId: string) {
    const [row] = await this.countNoShowsByRequester(tenantId, [requesterId]);
    return row?.total ?? 0;
  }

  async readProblematicCustomerIds(
    tenantId: string,
    customerIds: readonly string[],
  ) {
    if (customerIds.length === 0) return new Set<string>();
    const counts = await this.countNoShowsByRequester(tenantId, customerIds);
    return new Set(
      counts
        .filter(({ total }) => total >= problematicNoShowThreshold)
        .map(({ customerId }) => customerId),
    );
  }

  async readIndicators(tenantId: string, customerId: string) {
    const [noShowCount, lateChanges] = await Promise.all([
      this.countNoShows(tenantId, customerId),
      this.connection.db
        .select({ kind: bookingEvents.lateChangeKind, total: count() })
        .from(bookingEvents)
        .innerJoin(
          bookings,
          and(
            eq(bookings.tenantId, bookingEvents.tenantId),
            eq(bookings.id, bookingEvents.bookingId),
          ),
        )
        .where(
          and(
            eq(bookings.tenantId, tenantId),
            eq(bookings.customerId, customerId),
            or(
              and(
                eq(bookingEvents.eventType, 'CANCELLED'),
                eq(bookingEvents.lateChangeKind, 'LATE_CANCELLATION'),
              ),
              and(
                eq(bookingEvents.eventType, 'RESCHEDULED'),
                eq(bookingEvents.lateChangeKind, 'LATE_RESCHEDULE'),
              ),
            ),
          ),
        )
        .groupBy(bookingEvents.lateChangeKind),
    ]);
    return {
      noShowCount,
      lateCancellationCount:
        lateChanges.find(({ kind }) => kind === 'LATE_CANCELLATION')?.total ??
        0,
      lateRescheduleCount:
        lateChanges.find(({ kind }) => kind === 'LATE_RESCHEDULE')?.total ?? 0,
      problematic: noShowCount >= problematicNoShowThreshold,
    };
  }

  private countNoShowsByRequester(
    tenantId: string,
    customerIds: readonly string[],
  ) {
    return this.connection.db
      .select({ customerId: bookings.customerId, total: count() })
      .from(bookings)
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          inArray(bookings.customerId, customerIds),
          eq(bookings.status, 'NO_SHOW'),
        ),
      )
      .groupBy(bookings.customerId);
  }

  async findEvents(tenantId: string, id: string) {
    const rows = await this.connection.db
      .select({
        event: {
          id: bookingEvents.id,
          eventType: bookingEvents.eventType,
          fromStatus: bookingEvents.fromStatus,
          toStatus: bookingEvents.toStatus,
          actorKind: bookingEvents.actorKind,
          actorMembershipId: bookingEvents.actorMembershipId,
          reason: bookingEvents.reason,
          lateChangeKind: bookingEvents.lateChangeKind,
          occurredAt: bookingEvents.occurredAt,
        },
      })
      .from(bookings)
      .leftJoin(
        bookingEvents,
        and(
          eq(bookingEvents.tenantId, bookings.tenantId),
          eq(bookingEvents.bookingId, bookings.id),
        ),
      )
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, id)))
      .orderBy(asc(bookingEvents.occurredAt), asc(bookingEvents.id));
    if (rows.length === 0) return null;
    return rows.flatMap(({ event }) =>
      event ? [{ ...event, occurredAt: event.occurredAt.toISOString() }] : [],
    );
  }
}
