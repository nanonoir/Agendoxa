import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export function createDatabase(connectionString: string) {
  if (!connectionString.trim()) throw new Error('DATABASE_URL is required');

  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  pool.on('error', () => {
    process.emitWarning('An idle PostgreSQL connection failed.', {
      code: 'DATABASE_POOL_ERROR',
    });
  });
  const db = drizzle(pool, { schema });
  let closing: Promise<void> | undefined;

  return { db, pool, close: () => (closing ??= pool.end()) };
}

export type DatabaseConnection = ReturnType<typeof createDatabase>;

/** The Drizzle transaction a `runTransaction` callback receives. */
export type DatabaseTransaction = Parameters<
  Parameters<NodePgDatabase<typeof schema>['transaction']>[0]
>[0];

/**
 * Runs `work` in one transaction on a dedicated pooled connection, which goes
 * back to the pool exactly once.
 *
 * Use it instead of `db.transaction()`: in drizzle-orm 0.45.4 that call checks
 * out a client and runs `BEGIN` before the block that releases it, so a failed
 * `BEGIN` leaks the client; and a failed `ROLLBACK` replaces the work's error
 * and returns the client in an unknown state. Here the client is reused only
 * after a successful `COMMIT`, or after the work failed and its `ROLLBACK`
 * succeeded. Any other failure (`BEGIN`, `COMMIT` or `ROLLBACK`) destroys it,
 * which also ends whatever PostgreSQL still had open. When the work failed,
 * its own error is the one rethrown; otherwise Drizzle's error is. Nothing is
 * retried.
 */
export async function runTransaction<T>(
  pool: pg.Pool,
  work: (transaction: DatabaseTransaction) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let failedWork: { error: unknown } | undefined;
  let reusable = false;
  try {
    // On a client rather than a pool, Drizzle neither checks out nor releases.
    const result = await drizzle(client, { schema }).transaction(
      async (transaction) => {
        try {
          return await work(transaction);
        } catch (error) {
          failedWork = { error };
          throw error;
        }
      },
    );
    reusable = true;
    return result;
  } catch (error) {
    // Drizzle rethrows the work's own error only after a successful ROLLBACK.
    reusable = failedWork !== undefined && error === failedWork.error;
    throw failedWork ? failedWork.error : error;
  } finally {
    client.release(!reusable);
  }
}
