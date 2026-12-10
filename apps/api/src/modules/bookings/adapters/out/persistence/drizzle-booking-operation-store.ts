import { bookingOperationResults as records } from '@agendoxa/database';
import { and, eq, lte, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  BookingOperationKey,
  BookingOperationObservation,
  BookingOperationStore,
} from '../../../contracts/booking-operation-store.js';

function match(key: BookingOperationKey) {
  return and(
    eq(records.tenantId, key.tenantId),
    eq(records.requesterId, key.requesterId),
    eq(records.command, key.command),
    eq(records.operationId, key.operationId),
  );
}

const expiredMarker = {
  state: 'EXPIRED',
  inputFingerprint: null,
  result: null,
  expiresAt: null,
} as const;

export class DrizzleBookingOperationStore implements BookingOperationStore {
  async reserve(
    scope: TransactionScope,
    key: BookingOperationKey,
    inputFingerprint: string,
    now: Date,
  ) {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [inserted] = await tx
      .insert(records)
      .values({ ...key, inputFingerprint })
      .onConflictDoNothing()
      .returning({ operationId: records.operationId });
    if (inserted) return { kind: 'reserved' } as const;
    const observed = await this.lookup(scope, key, now);
    if (observed.kind === 'none') {
      throw new Error('Existing booking operation has no replay record');
    }
    return observed;
  }

  async lookup(
    scope: TransactionScope,
    key: BookingOperationKey,
    now: Date,
  ): Promise<BookingOperationObservation> {
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [row] = await tx.select().from(records).where(match(key));
    if (!row) return { kind: 'none' };
    if (row.state === 'EXPIRED') return { kind: 'retention_expired' };
    if (row.inputFingerprint === null) {
      throw new Error('Booking operation is missing its fingerprint');
    }
    if (row.state === 'RESERVED') {
      return { kind: 'uncertain', inputFingerprint: row.inputFingerprint };
    }
    if (row.expiresAt && row.expiresAt <= now) {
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
    const tx = tenantTransactionOf(scope, key.tenantId);
    const [updated] = await tx
      .update(records)
      .set({ state: 'RECORDED', result, expiresAt })
      .where(
        and(
          match(key),
          eq(records.state, 'RESERVED'),
          eq(records.inputFingerprint, inputFingerprint),
        ),
      )
      .returning({ operationId: records.operationId });
    if (!updated)
      throw new Error('Booking operation has no matching reservation');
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
