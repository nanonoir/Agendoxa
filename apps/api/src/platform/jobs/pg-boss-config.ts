// Bounded runtime configuration for pg-boss 12.38.2 (JOB-01, ADR-0005).
// Normal runtime instances always set `migrate: false` and `createSchema: false`
// so NestJS needs no DDL privileges; schema creation/upgrades run exclusively
// through the standalone bootstrap command (`pg-boss-bootstrap.ts`).
import { PgBoss, type Queue } from 'pg-boss';
import {
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
  type JobKind,
  type JobRetryPolicy,
} from './index.js';

const PG_IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/;

export const DEFAULT_PGBOSS_SCHEMA = 'pgboss';

export function readPgBossMigrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): { connectionString: string; schema: string } {
  const local = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  const connectionString =
    env.PGBOSS_DATABASE_URL?.trim() || (local ? env.DATABASE_URL?.trim() : '');
  if (!connectionString) {
    throw new Error(
      'PGBOSS_DATABASE_URL is required for jobs schema migration',
    );
  }
  return {
    connectionString,
    schema: validatePgBossSchemaName(
      env.PGBOSS_SCHEMA ?? DEFAULT_PGBOSS_SCHEMA,
    ),
  };
}

export interface PgBossRuntimeConfig {
  readonly enabled: boolean;
  readonly schema: string;
  readonly maxConnections: number;
  readonly pollingIntervalSeconds: number;
  readonly localConcurrency: number;
  readonly expireInSeconds: number;
  readonly retentionSeconds: number;
  readonly deleteAfterSeconds: number;
  readonly shutdownTimeoutMs: number;
  readonly monitorIntervalSeconds: number;
  readonly superviseIntervalSeconds: number;
}

const EXTERNAL_SEND_KINDS: ReadonlySet<JobKind> = new Set([
  'notification.dispatch.v1',
  'notification.status-recovery.v1',
  'invitation.dispatch.v1',
]);

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function parsePollingInterval(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0.5) {
    throw new Error('PGBOSS_POLLING_INTERVAL_SECONDS must be >= 0.5');
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new Error(`Invalid boolean value for JOBS_ENABLED: ${raw}`);
}

export function validatePgBossSchemaName(schema: string): string {
  const trimmed = schema.trim();
  if (!PG_IDENTIFIER_PATTERN.test(trimmed)) {
    throw new Error(
      'Invalid pg-boss schema name: expected lowercase PostgreSQL identifier',
    );
  }
  if (trimmed === 'public') {
    throw new Error(
      'pg-boss schema must stay isolated outside the public schema',
    );
  }
  return trimmed;
}

export function readPgBossRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): PgBossRuntimeConfig {
  const defaultEnabled = env.NODE_ENV !== 'test';
  const schema = validatePgBossSchemaName(
    env.PGBOSS_SCHEMA ?? DEFAULT_PGBOSS_SCHEMA,
  );

  return Object.freeze({
    enabled: parseBoolean(env.JOBS_ENABLED, defaultEnabled),
    schema,
    maxConnections: parsePositiveInt(env.PGBOSS_POOL_MAX, 4, 'PGBOSS_POOL_MAX'),
    pollingIntervalSeconds: parsePollingInterval(
      env.PGBOSS_POLLING_INTERVAL_SECONDS,
      2,
    ),
    localConcurrency: parsePositiveInt(
      env.PGBOSS_LOCAL_CONCURRENCY,
      2,
      'PGBOSS_LOCAL_CONCURRENCY',
    ),
    expireInSeconds: parsePositiveInt(
      env.PGBOSS_EXPIRE_IN_SECONDS,
      60,
      'PGBOSS_EXPIRE_IN_SECONDS',
    ),
    retentionSeconds: parsePositiveInt(
      env.PGBOSS_RETENTION_SECONDS,
      604_800,
      'PGBOSS_RETENTION_SECONDS',
    ),
    deleteAfterSeconds: parsePositiveInt(
      env.PGBOSS_DELETE_AFTER_SECONDS,
      604_800,
      'PGBOSS_DELETE_AFTER_SECONDS',
    ),
    shutdownTimeoutMs: parsePositiveInt(
      env.PGBOSS_SHUTDOWN_TIMEOUT_MS,
      15_000,
      'PGBOSS_SHUTDOWN_TIMEOUT_MS',
    ),
    monitorIntervalSeconds: parsePositiveInt(
      env.PGBOSS_MONITOR_INTERVAL_SECONDS,
      30,
      'PGBOSS_MONITOR_INTERVAL_SECONDS',
    ),
    superviseIntervalSeconds: parsePositiveInt(
      env.PGBOSS_SUPERVISE_INTERVAL_SECONDS,
      30,
      'PGBOSS_SUPERVISE_INTERVAL_SECONDS',
    ),
  });
}

export function defaultRetryPolicyFor(kind: JobKind): JobRetryPolicy {
  return EXTERNAL_SEND_KINDS.has(kind)
    ? EXTERNAL_SEND_NO_BLIND_RETRY_POLICY
    : SAFE_DB_RETRY_POLICY;
}

/**
 * Queue definition enforcing native `pg-boss@12.38.2` `exclusive` deduplication
 * (`job_i6`: unique `(name, singleton_key)` while `state <= 'active'`).
 */
export function buildExclusiveQueueOptions(
  kind: JobKind,
  config: PgBossRuntimeConfig,
  retryPolicy: JobRetryPolicy = defaultRetryPolicyFor(kind),
): Omit<Queue, 'name'> {
  const options: Omit<Queue, 'name'> = {
    policy: 'exclusive',
    retryLimit: retryPolicy.retryLimit,
    retryDelay: retryPolicy.retryDelaySeconds,
    retryBackoff: retryPolicy.retryBackoff,
    expireInSeconds: config.expireInSeconds,
    retentionSeconds: config.retentionSeconds,
    deleteAfterSeconds: config.deleteAfterSeconds,
  };
  if (retryPolicy.retryBackoff && retryPolicy.retryDelayMaxSeconds > 0) {
    options.retryDelayMax = retryPolicy.retryDelayMaxSeconds;
  }
  return options;
}

/**
 * Creates a runtime `PgBoss` instance with `migrate: false`,
 * `createSchema: false`, `persistQueueStats: false`, and `reindex: false` so
 * normal NestJS execution and supervision require zero DDL privileges even
 * across UTC day rollovers (ADR-0005, D4).
 */
export function createRuntimePgBoss(
  connectionString: string,
  config: PgBossRuntimeConfig,
): PgBoss {
  if (!connectionString.trim()) {
    throw new Error('DATABASE_URL is required to start pg-boss');
  }
  return new PgBoss({
    connectionString,
    schema: config.schema,
    max: config.maxConnections,
    migrate: false,
    createSchema: false,
    supervise: true,
    schedule: false,
    persistQueueStats: false,
    reindex: false,
    monitorIntervalSeconds: config.monitorIntervalSeconds,
    superviseIntervalSeconds: config.superviseIntervalSeconds,
  });
}
