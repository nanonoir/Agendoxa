// Platform scheduler, worker and observability ports (JOB-01, ADR-0005, CON-03).
// Plain TypeScript only: consumers depend on these interfaces and tokens, never
// on NestJS, Drizzle or pg-boss.
import type { TransactionScope } from '../transactions/transaction-runner.js';
import {
  InvalidScheduledActionError,
  isJobKind,
  normalizeJobUuid,
  type JobKind,
  type ScheduledAction,
} from './scheduled-action.js';

export type ScheduleResult =
  | { readonly kind: 'scheduled'; readonly jobId: string }
  | { readonly kind: 'already_scheduled' };

/**
 * Reference to a previously scheduled job for best-effort cancellation.
 *
 * Because pg-boss cancels by `jobId` (rather than by `dedupeKey`), consumers
 * opting into best-effort cancellation persist the `jobId` returned by
 * `enqueue`. Consumers that do not store `jobId` may skip `cancel` and rely on
 * mandatory authoritative state/generation revalidation inside their handler.
 */
export interface CancelActionRef {
  readonly tenantId: string;
  readonly kind: JobKind;
  readonly jobId: string;
}

/** Validate and canonicalize a reference at a scheduler adapter boundary. */
export function validateCancelActionRef(input: unknown): CancelActionRef {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new InvalidScheduledActionError('cancel ref must be an object');
  }
  const { tenantId, kind, jobId } = input as Record<string, unknown>;
  if (!isJobKind(kind)) {
    throw new InvalidScheduledActionError('cancel ref has an unknown kind');
  }
  return {
    tenantId: normalizeJobUuid(tenantId, 'tenantId'),
    kind,
    jobId: normalizeJobUuid(jobId, 'jobId'),
  };
}

/**
 * Transactional durable scheduler boundary (CON-03 INT-DM-04, ADR-0005).
 *
 * Both `enqueue` and `cancel` execute inside the caller's open
 * `TransactionScope` (`MOD-DM-08`), so a business rollback also rolls back
 * queue mutations. Deduplication follows complete logical identity
 * `(tenantId, kind, targetId, generation)`; a newer generation for the same
 * target is never suppressed. Cancellation is strictly best-effort.
 */
export interface SchedulerPort {
  enqueue(
    scope: TransactionScope,
    action: ScheduledAction,
  ): Promise<ScheduleResult>;
  cancel(scope: TransactionScope, ref: CancelActionRef): Promise<void>;
}

export const SCHEDULER_PORT = Symbol('SCHEDULER_PORT');

/** Per-queue technical retry policy (not additional business time). */
export interface JobRetryPolicy {
  readonly retryLimit: number;
  readonly retryDelaySeconds: number;
  readonly retryBackoff: boolean;
  readonly retryDelayMaxSeconds: number;
}

/**
 * CON-03 §9 baseline for safe, idempotent database-only handlers:
 * up to 5 retries with exponential backoff from 1 s, capped at 30 s.
 */
export const SAFE_DB_RETRY_POLICY: JobRetryPolicy = Object.freeze({
  retryLimit: 5,
  retryDelaySeconds: 1,
  retryBackoff: true,
  retryDelayMaxSeconds: 30,
});

/**
 * CON-03 §4.3 / §9 override for external-send jobs: disables blind
 * infrastructure retries so handlers recover persisted attempt state without
 * resending blindly after uncertain outcomes.
 */
export const EXTERNAL_SEND_NO_BLIND_RETRY_POLICY: JobRetryPolicy =
  Object.freeze({
    retryLimit: 0,
    retryDelaySeconds: 0,
    retryBackoff: false,
    retryDelayMaxSeconds: 0,
  });

export interface JobExecutionContext {
  readonly jobId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly signal: AbortSignal;
  readonly receivedAt: string;
}

/**
 * At-least-once durable job handler owned by a module or workflow coordinator.
 * Implementations must revalidate authoritative tenant state and generation
 * inside their own transaction and keep external I/O outside transactions.
 */
export type JobHandler = (
  action: ScheduledAction,
  context: JobExecutionContext,
) => Promise<void>;

/**
 * Startup/periodic owner-reconciliation hook (CON-03 §9): owners enumerate due
 * state IDs and re-schedule missing actions inside validated tenant contexts.
 */
export interface ReconciliationRunner {
  readonly name: string;
  reconcileDue(): Promise<void>;
}

/** Read-only queue depth and lag snapshot consumable by OPS-03 (#128). */
export interface QueueHealthSnapshot {
  readonly kind: JobKind;
  readonly readyCount: number;
  readonly activeCount: number;
  readonly deferredCount: number;
  readonly failedCount: number;
  /** Terminal failures observed for this queue since the previous snapshot. */
  readonly failedDelta: number;
  readonly readyOldestSeconds: number | null;
  readonly capturedAt: string;
}

/** Secret-free structured terminal failure event for monitoring and alerts. */
export interface JobTerminalFailureEvent {
  readonly jobId: string;
  readonly kind: JobKind;
  readonly tenantId: string | null;
  readonly targetId: string | null;
  readonly generation: string | null;
  readonly attempts: number;
  readonly reason: string;
  readonly failedAt: string;
}

export interface JobObservabilityPort {
  getQueueStats(kind: JobKind): Promise<QueueHealthSnapshot>;
}

export const JOB_OBSERVABILITY_PORT = Symbol('JOB_OBSERVABILITY_PORT');
