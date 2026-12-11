import { bookingEvents, bookings, slotClaims } from '@agendoxa/database';
import { and, count, eq, gt, inArray, ne } from 'drizzle-orm';
import {
  tenantTransactionOf,
  transactionOf,
} from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { BookingCreationRepository } from '../../../application/ports/booking-creation-repository.js';
import type { ConversationalHoldWriter } from '../../../contracts/conversational-hold-writer.js';
import { BookingChangeError } from '../../../contracts/booking-change-error.js';
import { BookingSelectionError } from '../../../contracts/crm-booking-occupancy.js';

export class DrizzleBookingCreationRepository implements BookingCreationRepository, ConversationalHoldWriter {
  async countFutureBookings(
    scope: TransactionScope,
    {
      tenantId,
      customerId,
      now,
      excludeBookingId,
    }: Parameters<BookingCreationRepository['countFutureBookings']>[1],
  ): Promise<number> {
    const [result] = await transactionOf(scope)
      .select({ total: count() })
      .from(bookings)
      .innerJoin(
        slotClaims,
        and(
          eq(slotClaims.tenantId, bookings.tenantId),
          eq(slotClaims.bookingId, bookings.id),
        ),
      )
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.customerId, customerId),
          inArray(bookings.status, [
            'HOLD',
            'PENDING_PAYMENT_REVIEW',
            'CONFIRMED',
          ]),
          eq(slotClaims.kind, 'BOOKING'),
          eq(slotClaims.status, 'ACTIVE'),
          gt(slotClaims.startAt, now),
          excludeBookingId ? ne(bookings.id, excludeBookingId) : undefined,
        ),
      );
    return result.total;
  }

  async insertConfirmedCrmBooking(
    scope: TransactionScope,
    input: Parameters<
      BookingCreationRepository['insertConfirmedCrmBooking']
    >[1],
  ): Promise<string> {
    const [booking] = await transactionOf(scope)
      .insert(bookings)
      .values({ ...input, status: 'CONFIRMED', origin: 'CRM' })
      .returning({ id: bookings.id });
    return booking.id;
  }

  async insertHold(
    scope: TransactionScope,
    { acquiredAt, ...input }: Parameters<ConversationalHoldWriter['insertHold']>[1],
  ): Promise<string> {
    const [booking] = await tenantTransactionOf(scope, input.tenantId)
      .insert(bookings)
      .values({
        ...input,
        status: 'HOLD',
        origin: 'WHATSAPP',
        requiredDeposit: '0.00',
        createdAt: acquiredAt,
        updatedAt: acquiredAt,
      })
      .returning({ id: bookings.id });
    return booking.id;
  }

  async appendHoldCreated(
    scope: TransactionScope,
    input: Parameters<ConversationalHoldWriter['appendHoldCreated']>[1],
  ): Promise<void> {
    await tenantTransactionOf(scope, input.tenantId).insert(bookingEvents).values({
      ...input,
      eventType: 'CREATED',
      toStatus: 'HOLD',
      actorKind: 'CUSTOMER',
    });
  }

  async insertBookingClaim(
    scope: TransactionScope,
    input: Parameters<BookingCreationRepository['insertBookingClaim']>[1],
  ): Promise<void> {
    const { serviceId, customerId, ...claim } = input;
    const tx = tenantTransactionOf(scope, claim.tenantId);
    const [booking] = await tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.tenantId, claim.tenantId),
          eq(bookings.id, claim.bookingId),
          eq(bookings.serviceId, serviceId),
          eq(bookings.customerId, customerId),
        ),
      );
    if (!booking) throw new BookingSelectionError('not_found');
    try {
      await tx
        .insert(slotClaims)
        .values({ ...claim, kind: 'BOOKING', status: 'ACTIVE' });
    } catch (error) {
      const seen = new Set<unknown>();
      let cause: unknown = error;
      while (typeof cause === 'object' && cause !== null && !seen.has(cause)) {
        if (
          'code' in cause &&
          cause.code === '23P01' &&
          'constraint' in cause &&
          cause.constraint === 'slot_claims_no_active_overlap'
        ) {
          throw new BookingChangeError('slot_unavailable', { cause: error });
        }
        seen.add(cause);
        cause = 'cause' in cause ? cause.cause : undefined;
      }
      throw error;
    }
  }

  async appendBookingCreated(
    scope: TransactionScope,
    input: Parameters<BookingCreationRepository['appendBookingCreated']>[1],
  ): Promise<void> {
    await transactionOf(scope)
      .insert(bookingEvents)
      .values({
        ...input,
        eventType: 'CREATED',
        toStatus: 'CONFIRMED',
        actorKind: 'MEMBER',
      });
  }
}
