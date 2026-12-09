import { httpIdempotencyRecords as records } from '@agendoxa/database';
import { and, eq, sql } from 'drizzle-orm';
import { transactionOf } from '../../transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../transactions/transaction-runner.js';

/** The replay scope of API-DM-10: tenant, user, operation and client key. */
export interface IdempotencyScope {
  readonly tenantId: string;
  readonly userId: string;
  readonly operation: string;
  readonly key: string;
}

export interface StoredResult {
  readonly fingerprint: string;
  readonly status: number;
  readonly body: unknown;
  readonly expired: boolean;
}

/** API-DM-10: records are kept 24 hours. Time comes from PostgreSQL. */
const RETENTION = sql`now() + interval '24 hours'`;
const SAVEPOINT = sql`idempotent_command`;

const match = (scope: IdempotencyScope) =>
  and(
    eq(records.tenantId, scope.tenantId),
    eq(records.userId, scope.userId),
    eq(records.operation, scope.operation),
    eq(records.key, scope.key),
  );

/**
 * PostgreSQL storage of replay records. Every statement runs on the
 * transaction of the scope it receives, so a record commits or rolls back with
 * the business effect it describes.
 */
export class DrizzleIdempotencyStore {
  /**
   * Claims the scope until the transaction ends, without waiting. `false` means
   * another transaction holds it: its outcome is not visible yet.
   */
  async tryClaim(
    scope: TransactionScope,
    { tenantId, userId, operation, key }: IdempotencyScope,
  ): Promise<boolean> {
    const name = ['http-idempotency', tenantId, userId, operation, key].join(
      ':',
    );
    const { rows } = await transactionOf(scope).execute<{ claimed: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${name}, 0)) AS claimed`,
    );
    return rows[0]?.claimed === true;
  }

  async find(
    scope: TransactionScope,
    idempotency: IdempotencyScope,
  ): Promise<StoredResult | undefined> {
    const [row] = await transactionOf(scope)
      .select({
        fingerprint: records.fingerprint,
        status: records.responseStatus,
        body: records.responseBody,
        expired: sql<boolean>`${records.expiresAt} <= now()`,
      })
      .from(records)
      .where(match(idempotency));
    return row;
  }

  async remove(scope: TransactionScope, idempotency: IdempotencyScope) {
    await transactionOf(scope).delete(records).where(match(idempotency));
  }

  async save(
    scope: TransactionScope,
    idempotency: IdempotencyScope,
    fingerprint: string,
    status: number,
    body: unknown,
  ) {
    await transactionOf(scope)
      .insert(records)
      .values({
        ...idempotency,
        fingerprint,
        responseStatus: status,
        responseBody: body,
        expiresAt: RETENTION,
      });
  }

  async mark(scope: TransactionScope) {
    await transactionOf(scope).execute(sql`SAVEPOINT ${SAVEPOINT}`);
  }

  async release(scope: TransactionScope) {
    await transactionOf(scope).execute(sql`RELEASE SAVEPOINT ${SAVEPOINT}`);
  }

  /** Undoes everything since `mark`, including after a failed statement. */
  async undo(scope: TransactionScope) {
    await transactionOf(scope).execute(sql`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
  }
}
