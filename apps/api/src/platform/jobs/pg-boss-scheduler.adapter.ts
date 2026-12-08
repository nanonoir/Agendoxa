// PostgreSQL/Drizzle adapter for `SchedulerPort` and `JobObservabilityPort`
// backed by `pg-boss@12.38.2` (JOB-01, ADR-0005, ADR-0004).
// Application/domain code never imports this file; only platform wiring does.
import { sql } from 'drizzle-orm';
import { fromDrizzle, type PgBoss } from 'pg-boss';
import { transactionOf } from '../transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../transactions/transaction-runner.js';
import {
  InvalidScheduledActionError,
  isJobKind,
  validateScheduledAction,
  type CancelActionRef,
  type JobKind,
  type JobObservabilityPort,
  type QueueHealthSnapshot,
  type ScheduledAction,
  type SchedulerPort,
  type ScheduleResult,
} from './index.js';

/**
 * Binds `enqueue` and `cancel` directly to the caller's open Drizzle
 * `TransactionScope` via `fromDrizzle(transactionOf(scope), sql)` so business
 * writes and queue mutations commit or roll back atomically (`MOD-DM-08`).
 *
 * Requires queues to be created with `policy: 'exclusive'` and pre-warmed in
 * the `PgBoss` queue cache before runtime traffic.
 */
export class PgBossSchedulerAdapter
  implements SchedulerPort, JobObservabilityPort
{
  constructor(private readonly boss: PgBoss) {}

  async enqueue(
    scope: TransactionScope,
    action: ScheduledAction,
  ): Promise<ScheduleResult> {
    const validated = validateScheduledAction(action);
    const db = fromDrizzle(transactionOf(scope), sql);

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
    if (!ref.tenantId.trim() || !ref.jobId.trim()) {
      throw new InvalidScheduledActionError(
        'cancel ref requires non-empty tenantId and jobId',
      );
    }
    if (!isJobKind(ref.kind)) {
      throw new InvalidScheduledActionError(
        `unknown cancel queue kind: ${String(ref.kind)}`,
      );
    }
    const db = fromDrizzle(transactionOf(scope), sql);
    await this.boss.cancel(ref.kind, ref.jobId, { db });
  }

  async getQueueStats(kind: JobKind): Promise<QueueHealthSnapshot> {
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

    return {
      kind,
      readyCount: latest.readyCount,
      activeCount: latest.activeCount,
      deferredCount: latest.deferredCount,
      failedCount: latest.failedCount,
      failedDelta: latest.failedDelta ?? 0,
      readyOldestSeconds: latest.readyOldestSeconds,
      capturedAt:
        latest.capturedOn instanceof Date
          ? latest.capturedOn.toISOString()
          : new Date().toISOString(),
    };
  }
}
