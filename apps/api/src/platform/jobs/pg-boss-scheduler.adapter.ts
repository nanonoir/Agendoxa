// PostgreSQL/Drizzle adapter for `SchedulerPort` and `JobObservabilityPort`
// backed by `pg-boss@12.38.2` (JOB-01, ADR-0005, ADR-0004).
// Application/domain code never imports this file; only platform wiring does.
import { sql } from 'drizzle-orm';
import { fromDrizzle, type PgBoss } from 'pg-boss';
import { tenantTransactionOf } from '../transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../transactions/transaction-runner.js';
import {
  InvalidScheduledActionError,
  UnsupportedJobVersionError,
  validateCancelActionRef,
  validateScheduledAction,
  type CancelActionRef,
  type JobKind,
  type JobObservabilityPort,
  type QueueHealthSnapshot,
  type ScheduledAction,
  type SchedulerPort,
  type ScheduleResult,
} from './index.js';
import {
  DEFAULT_PGBOSS_SCHEMA,
  validatePgBossSchemaName,
} from './pg-boss-config.js';

interface SupplementalStats {
  readonly readyOldestSeconds: number | null;
  readonly failedDelta: number;
  readonly sampledAt: string;
}

/**
 * Binds `enqueue` and `cancel` directly to the caller's open Drizzle
 * `TransactionScope` via `fromDrizzle` so business
 * writes and queue mutations commit or roll back atomically (`MOD-DM-08`).
 *
 * Requires queues to be created with `policy: 'exclusive'` before traffic.
 */
export class PgBossSchedulerAdapter
  implements SchedulerPort, JobObservabilityPort
{
  private readonly schema: string;
  private readonly lastSample = new Map<JobKind, string>();
  private readonly sampling = new Map<JobKind, Promise<QueueHealthSnapshot>>();

  constructor(
    private readonly boss: PgBoss,
    schema: string = DEFAULT_PGBOSS_SCHEMA,
  ) {
    this.schema = validatePgBossSchemaName(schema);
  }

  async enqueue(
    scope: TransactionScope,
    action: ScheduledAction,
  ): Promise<ScheduleResult> {
    const validated = validateScheduledAction(action);
    const db = fromDrizzle(tenantTransactionOf(scope, validated.tenantId), sql);

    const jobId = await this.boss.send(validated.kind, validated, {
      db,
      startAfter: validated.dueAt,
      singletonKey: validated.dedupeKey,
    });

    if (jobId === null) {
      return { kind: 'already_scheduled' };
    }
    return { kind: 'scheduled', jobId };
  }

  async cancel(scope: TransactionScope, ref: CancelActionRef): Promise<void> {
    const { tenantId, kind, jobId } = validateCancelActionRef(ref);
    const tx = tenantTransactionOf(scope, tenantId);

    // Pin and verify the pg-boss job row in the same transaction as cancel.
    // The parent job table covers both shared and per-queue partitions. The
    // tenant predicate avoids taking row locks on other tenants' jobs.
    const { rows } = await tx.execute<{ data: unknown }>(sql`
      SELECT data
      FROM ${sql.identifier(this.schema)}.job
      WHERE name = ${kind} AND id = ${jobId}::uuid
        AND lower(data->>'tenantId') = ${tenantId}
        AND state < 'completed'
      FOR UPDATE
    `);
    if (rows.length !== 1) return;
    try {
      const stored = validateScheduledAction(rows[0]?.data);
      if (stored.tenantId !== tenantId || stored.kind !== kind) return;
    } catch (error) {
      if (
        error instanceof InvalidScheduledActionError ||
        error instanceof UnsupportedJobVersionError
      )
        return;
      throw error;
    }
    // pg-boss 12.38.2 cancel() resolves the queue via the pool on a cache miss
    // even with { db }; getQueue() does not populate that cache. Use its pinned
    // live-state transition against the locked row, never a pool fallback.
    await tx.execute(sql`
      UPDATE ${sql.identifier(this.schema)}.job
      SET completed_on = ${sql.identifier(this.schema)}.job_now(), state = 'cancelled'
      WHERE name = ${kind} AND id = ${jobId}::uuid AND state < 'completed'
    `);
  }

  getQueueStats(kind: JobKind): Promise<QueueHealthSnapshot> {
    const previous = this.sampling.get(kind) ?? Promise.resolve();
    const read = () => this.readQueueStats(kind);
    const result = previous.then(read, read);
    this.sampling.set(kind, result);
    const release = () => {
      if (this.sampling.get(kind) === result) this.sampling.delete(kind);
    };
    void result.then(release, release);
    return result;
  }

  private async readQueueStats(kind: JobKind): Promise<QueueHealthSnapshot> {
    const [latest] = await this.boss.getQueueStats(kind, {
      limit: 1,
      force: true,
    });
    if (!latest) {
      return {
        kind,
        readyCount: 0,
        activeCount: 0,
        deferredCount: 0,
        failedCount: 0,
        failedDelta: 0,
        readyOldestSeconds: null,
        capturedAt: new Date().toISOString(),
      };
    }

    // With persisted histories disabled, pg-boss only supplies its cached
    // gauges. Read lag and the visible terminal failures since this reader's
    // previous sample without enabling partition DDL or storing new history.
    const { rows } = await this.boss.getDb().executeSql(
      `SELECT statement_timestamp()::text AS "sampledAt",
        (SELECT floor(extract(epoch FROM (statement_timestamp() - min(greatest(created_on, start_after)))))::int
           FROM "${this.schema}".job
          WHERE name = $1 AND state < 'active' AND NOT blocked
            AND start_after <= statement_timestamp()) AS "readyOldestSeconds",
        (SELECT count(*)::int FROM "${this.schema}".job
          WHERE name = $1 AND state = 'failed'
            AND completed_on >= $2::timestamptz
            AND completed_on < statement_timestamp()) AS "failedDelta"`,
      [kind, this.lastSample.get(kind) ?? null],
    );
    const [sample] = rows as SupplementalStats[];
    if (!sample) throw new Error('Could not sample durable queue metrics');
    this.lastSample.set(kind, sample.sampledAt);

    return {
      kind,
      readyCount: latest.readyCount,
      activeCount: latest.activeCount,
      deferredCount: latest.deferredCount,
      failedCount: latest.failedCount,
      failedDelta: sample.failedDelta,
      readyOldestSeconds: sample.readyOldestSeconds,
      capturedAt:
        latest.capturedOn instanceof Date
          ? latest.capturedOn.toISOString()
          : new Date().toISOString(),
    };
  }
}
