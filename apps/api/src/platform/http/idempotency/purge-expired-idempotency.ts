// One-shot, bounded physical purge of expired HTTP idempotency records (PLT-01,
// TD-09). Platform maintenance invoked by an external scheduler through
// `purge-expired-idempotency.cli.ts`; it is not a scheduler and does not touch
// replay, which already ignores expired rows.
import pg from 'pg';

export const DEFAULT_PURGE_BATCH_SIZE = 500;
export const MAX_PURGE_BATCH_SIZE = 5_000;
export const DEFAULT_PURGE_TIMEOUT_MS = 10_000;
export const MAX_PURGE_TIMEOUT_MS = 60_000;

export interface IdempotencyPurgeConfig {
  readonly connectionString: string;
  readonly batchSize: number;
  readonly timeoutMs: number;
}

export interface IdempotencyPurgeResult {
  readonly deleted: number;
  readonly batchSize: number;
  /** The batch was full, so more expired rows may remain. */
  readonly backlogPossible: boolean;
}

function boundedInt(
  raw: string | undefined,
  fallback: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new Error(`${name} must be an integer between 1 and ${String(max)}`);
  }
  return parsed;
}

/**
 * Dedicated maintenance credentials: `IDEMPOTENCY_PURGE_DATABASE_URL` is
 * required; `DATABASE_URL` is accepted only in explicit development/test.
 */
export function readIdempotencyPurgeConfig(
  env: NodeJS.ProcessEnv = process.env,
): IdempotencyPurgeConfig {
  const local = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  const connectionString =
    env.IDEMPOTENCY_PURGE_DATABASE_URL?.trim() ||
    (local ? env.DATABASE_URL?.trim() : '');
  if (!connectionString) {
    throw new Error('IDEMPOTENCY_PURGE_DATABASE_URL is required');
  }
  return {
    connectionString,
    batchSize: boundedInt(
      env.IDEMPOTENCY_PURGE_BATCH_SIZE,
      DEFAULT_PURGE_BATCH_SIZE,
      MAX_PURGE_BATCH_SIZE,
      'IDEMPOTENCY_PURGE_BATCH_SIZE',
    ),
    timeoutMs: boundedInt(
      env.IDEMPOTENCY_PURGE_TIMEOUT_MS,
      DEFAULT_PURGE_TIMEOUT_MS,
      MAX_PURGE_TIMEOUT_MS,
      'IDEMPOTENCY_PURGE_TIMEOUT_MS',
    ),
  };
}

/**
 * One statement: the oldest expired rows (PostgreSQL clock, same `<= now()`
 * rule as replay), served by `http_idempotency_records_expires_at_idx`. Rows
 * locked by a reuse or another purge are skipped, never waited for. The outer
 * predicate repeats the expiry so a row can only go if it is still expired.
 */
const PURGE_SQL = `
  DELETE FROM http_idempotency_records AS r
  USING (
    SELECT tenant_id, user_id, operation, key
    FROM http_idempotency_records
    WHERE expires_at <= now()
    ORDER BY expires_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  ) AS batch
  WHERE r.tenant_id = batch.tenant_id AND r.user_id = batch.user_id
    AND r.operation = batch.operation AND r.key = batch.key
    AND r.expires_at <= now()`;

/** Deletes at most `batchSize` expired rows on `db` and returns the count. */
export async function purgeExpiredIdempotencyBatch(
  db: Pick<pg.ClientBase, 'query'>,
  batchSize: number,
): Promise<number> {
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > MAX_PURGE_BATCH_SIZE
  ) {
    throw new Error('Invalid idempotency purge batch size');
  }
  const result = await db.query(PURGE_SQL, [batchSize]);
  return result.rowCount ?? 0;
}

/** Connects with bounded timeouts, runs one batch and always disconnects. */
export async function runIdempotencyPurge(
  config: IdempotencyPurgeConfig,
): Promise<IdempotencyPurgeResult> {
  const client = new pg.Client({
    connectionString: config.connectionString,
    connectionTimeoutMillis: config.timeoutMs,
    statement_timeout: config.timeoutMs,
    lock_timeout: config.timeoutMs,
    query_timeout: config.timeoutMs,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    const deleted = await purgeExpiredIdempotencyBatch(
      client,
      config.batchSize,
    );
    return {
      deleted,
      batchSize: config.batchSize,
      backlogPossible: deleted >= config.batchSize,
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}
