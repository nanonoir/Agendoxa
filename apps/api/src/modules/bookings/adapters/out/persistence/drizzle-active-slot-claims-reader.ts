import { slotClaims } from '@agendoxa/database';
import { and, eq, gt, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { ActiveSlotClaimsReader } from '../../../contracts/active-slot-claims-reader.js';

export class DrizzleActiveSlotClaimsReader implements ActiveSlotClaimsReader {
  async listActiveOverlaps(
    scope: TransactionScope,
    {
      tenantId,
      resourceIds,
      excludeClaimId,
      excludeBookingId,
      from,
      to,
    }: Parameters<ActiveSlotClaimsReader['listActiveOverlaps']>[1],
  ) {
    const transaction = tenantTransactionOf(scope, tenantId);
    if (resourceIds.length === 0) return [];
    return transaction
      .select({
        resourceId: slotClaims.resourceId,
        startAt:
          sql`greatest(${slotClaims.startAt}, ${from.toISOString()}::timestamptz)`.mapWith(
            slotClaims.startAt,
          ),
        // Offered instants have millisecond precision. Round occupied ends up so
        // a claim ending a microsecond after the grid still blocks that start.
        endAt:
          sql`date_trunc('milliseconds', least(${slotClaims.endAt}, ${to.toISOString()}::timestamptz) + interval '999 microseconds')`.mapWith(
            slotClaims.endAt,
          ),
      })
      .from(slotClaims)
      .where(
        and(
          eq(slotClaims.tenantId, tenantId),
          inArray(slotClaims.resourceId, resourceIds),
          eq(slotClaims.status, 'ACTIVE'),
          excludeClaimId ? ne(slotClaims.id, excludeClaimId) : undefined,
          excludeBookingId
            ? or(
                ne(slotClaims.bookingId, excludeBookingId),
                ne(slotClaims.kind, 'BOOKING'),
              )
            : undefined,
          lt(slotClaims.startAt, to),
          gt(slotClaims.endAt, from),
        ),
      )
      .orderBy(slotClaims.resourceId, slotClaims.startAt);
  }
}
