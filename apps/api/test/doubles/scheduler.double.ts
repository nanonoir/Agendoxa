// Deterministic in-memory test double for `SchedulerPort` and
// `JobObservabilityPort` (JOB-01 Iteration 1, ADR-0005). Test code only:
// excluded from the API build.
//
// Mirrors `pg-boss@12.38.2` `exclusive` live-state deduplication and
// transactional staging via `RecordingTransactionRunner`. It simulates no real PostgreSQL
// atomicity, durability, locking or crash recovery.
import {
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  SAFE_DB_RETRY_POLICY,
  UnsupportedJobVersionError,
  validateCancelActionRef,
  validateScheduledAction,
  type CancelActionRef,
  type JobExecutionContext,
  type JobHandler,
  type JobKind,
  type JobObservabilityPort,
  type JobRetryPolicy,
  type JobTerminalFailureEvent,
  type QueueHealthSnapshot,
  type ScheduledAction,
  type SchedulerPort,
  type ScheduleResult,
} from '../../src/platform/jobs/index.js';
import type { TransactionScope } from '../../src/platform/transactions/transaction-runner.js';
import type { RecordingTransactionRunner } from './transaction-runner.double.js';

export type SimulatedJobState =
  'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed';

export interface SimulatedJobRecord {
  readonly jobId: string;
  readonly kind: JobKind;
  readonly rawPayload: unknown;
  readonly dedupeKey: string | null;
  readonly tenantId: string | null;
  readonly targetId: string | null;
  readonly generation: string | null;
  readonly state: SimulatedJobState;
  readonly dueAt: string;
  readonly attempts: number;
  readonly sequence: number;
}

interface MutableJobRecord {
  jobId: string;
  kind: JobKind;
  rawPayload: unknown;
  dedupeKey: string | null;
  tenantId: string | null;
  targetId: string | null;
  generation: string | null;
  state: SimulatedJobState;
  dueAtMs: number;
  attempts: number;
  sequence: number;
}

type StagedOp =
  | { readonly type: 'enqueue'; readonly job: MutableJobRecord }
  | { readonly type: 'cancel'; readonly ref: CancelActionRef };

export interface DeterministicSchedulerOptions {
  readonly initialNow?: string | Date;
  readonly runner: RecordingTransactionRunner;
  readonly policies?: Readonly<Partial<Record<JobKind, JobRetryPolicy>>>;
}

export type JobHandlerMap = Readonly<Partial<Record<JobKind, JobHandler>>>;

const DEFAULT_POLICIES: Readonly<Partial<Record<JobKind, JobRetryPolicy>>> = {
  'notification.dispatch.v1': EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  'notification.status-recovery.v1': EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  'invitation.dispatch.v1': EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
};

function toEpochMs(value: string | Date): number {
  const ms = typeof value === 'string' ? Date.parse(value) : value.getTime();
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid instant: ${String(value)}`);
  }
  return ms;
}

function isLiveState(state: SimulatedJobState): boolean {
  return state === 'created' || state === 'retry' || state === 'active';
}

function formatDeterministicJobId(counter: number): string {
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
}

function computeBackoffSeconds(
  policy: JobRetryPolicy,
  retryNumber: number,
): number {
  if (!policy.retryBackoff) return policy.retryDelaySeconds;
  const delay = policy.retryDelaySeconds * 2 ** (retryNumber - 1);
  return Math.min(delay, policy.retryDelayMaxSeconds);
}

export class DeterministicSchedulerDouble
  implements SchedulerPort, JobObservabilityPort
{
  private nowMs: number;
  private readonly runner: RecordingTransactionRunner;
  private readonly policies: Readonly<Partial<Record<JobKind, JobRetryPolicy>>>;
  private readonly jobs = new Map<string, MutableJobRecord>();
  private readonly staged = new Map<TransactionScope, StagedOp[]>();
  private readonly admission = new Map<
    string,
    { scope: TransactionScope; settled: Promise<void> }
  >();
  private readonly failedDeltaByKind = new Map<JobKind, number>();
  private reconciledEventIndex = 0;
  private nextJobCounter = 1;
  private nextSequence = 1;
  readonly terminalFailures: JobTerminalFailureEvent[] = [];

  constructor(options: DeterministicSchedulerOptions) {
    this.nowMs = toEpochMs(options.initialNow ?? '2026-12-07T18:00:00.000Z');
    this.runner = options.runner;
    this.policies = { ...DEFAULT_POLICIES, ...options.policies };
  }

  now(): string {
    return new Date(this.nowMs).toISOString();
  }

  advanceTo(instant: string | Date): void {
    const targetMs = toEpochMs(instant);
    if (targetMs < this.nowMs) {
      throw new Error('Virtual clock cannot move backwards');
    }
    this.nowMs = targetMs;
  }

  advanceByMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new Error('advanceByMs requires a non-negative finite number');
    }
    this.nowMs += ms;
  }

  async enqueue(
    scope: TransactionScope,
    action: ScheduledAction,
  ): Promise<ScheduleResult> {
    const validated = validateScheduledAction(action);
    this.runner.use(scope, 'scheduler.enqueue', validated.tenantId);
    await this.admit(scope, validated.tenantId);
    // Recheck openness after yielding; awaiting settlement here would
    // deadlock the very transaction that is attempting the mutation.
    void this.runner.settlementOf(scope);

    if (this.hasLiveDedupeKey(validated.kind, validated.dedupeKey, scope)) {
      return { kind: 'already_scheduled' };
    }

    const job: MutableJobRecord = {
      jobId: formatDeterministicJobId(this.nextJobCounter++),
      kind: validated.kind,
      rawPayload: validated,
      dedupeKey: validated.dedupeKey,
      tenantId: validated.tenantId,
      targetId: validated.targetId,
      generation: validated.generation,
      state: 'created',
      dueAtMs: Date.parse(validated.dueAt),
      attempts: 0,
      sequence: this.nextSequence++,
    };

    this.stageOp(scope, { type: 'enqueue', job });
    return { kind: 'scheduled', jobId: job.jobId };
  }

  async cancel(scope: TransactionScope, ref: CancelActionRef): Promise<void> {
    const validated = validateCancelActionRef(ref);
    this.runner.use(scope, 'scheduler.cancel', validated.tenantId);
    await this.admit(scope, validated.tenantId);
    void this.runner.settlementOf(scope);
    this.stageOp(scope, { type: 'cancel', ref: validated });
  }

  // A production tenant lock serializes scheduler mutations. Wait for the
  // current owner to settle, then apply its committed work before admitting
  // the next scope; never return an ID that would lose a commit-time race.
  private async admit(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<void> {
    for (;;) {
      const settled = this.runner.settlementOf(scope);
      this.reconcileRunnerEvents();
      const owner = this.admission.get(tenantId);
      if (!owner) {
        this.admission.set(tenantId, { scope, settled });
        return;
      }
      if (owner.scope === scope) return;
      await owner.settled;
    }
  }

  /**
   * Injects an unvalidated raw payload directly into the queue to test
   * terminal rejection of unsupported payload versions without domain calls.
   */
  injectRawJob(
    kind: JobKind,
    rawPayload: unknown,
    dueAt: string = this.now(),
  ): string {
    this.reconcileRunnerEvents();
    const jobId = formatDeterministicJobId(this.nextJobCounter++);
    this.jobs.set(jobId, {
      jobId,
      kind,
      rawPayload,
      dedupeKey: null,
      tenantId: null,
      targetId: null,
      generation: null,
      state: 'created',
      dueAtMs: toEpochMs(dueAt),
      attempts: 0,
      sequence: this.nextSequence++,
    });
    return jobId;
  }

  listJobs(kind?: JobKind): readonly SimulatedJobRecord[] {
    this.reconcileRunnerEvents();
    const items: SimulatedJobRecord[] = [];
    for (const job of this.jobs.values()) {
      if (kind && job.kind !== kind) continue;
      items.push(this.toSnapshot(job));
    }
    return items.sort((a, b) => a.sequence - b.sequence);
  }

  /** Executes all eligible `created`/`retry` jobs with `dueAt <= now`. */
  async runDue(handlers: JobHandlerMap): Promise<number> {
    this.reconcileRunnerEvents();
    const isReady = (job: MutableJobRecord) =>
      (job.state === 'created' || job.state === 'retry') &&
      job.dueAtMs <= this.nowMs;
    const eligible = [...this.jobs.values()]
      .filter(isReady)
      .sort((a, b) => a.dueAtMs - b.dueAtMs || a.sequence - b.sequence);

    let executed = 0;
    for (const job of eligible) {
      // The preceding handler may have committed a cancellation.
      this.reconcileRunnerEvents();
      if (!isReady(job)) continue;
      await this.executeJob(job, handlers);
      executed += 1;
    }
    return executed;
  }

  /**
   * Simulates at-least-once redelivery (for example after a crash between
   * business commit and queue acknowledgement). Re-runs the handler with an
   * incremented attempt counter so consumers prove idempotency.
   */
  async redeliver(jobId: string, handlers: JobHandlerMap): Promise<void> {
    this.reconcileRunnerEvents();
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Cannot redeliver unknown job: ${jobId}`);
    }
    if (job.state === 'cancelled') {
      throw new Error(`Cannot redeliver cancelled job: ${jobId}`);
    }
    job.state = 'retry';
    await this.executeJob(job, handlers);
  }

  /**
   * Simulates a cancellation or state transition racing an already-active job:
   * marks the job `active`, runs `onWhileActive` before invoking the handler
   * body (so authoritative state/cancellation changes land mid-flight), and
   * then finishes handler execution so tests prove state revalidation.
   */
  async runWithConcurrentCancel(
    jobId: string,
    handlers: JobHandlerMap,
    onWhileActive: () => Promise<void> | void,
  ): Promise<void> {
    this.reconcileRunnerEvents();
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Unknown job: ${jobId}`);
    }
    if (job.state !== 'created' && job.state !== 'retry') {
      throw new Error(`Job ${jobId} is not runnable (state=${job.state})`);
    }
    job.state = 'active';
    await onWhileActive();
    this.reconcileRunnerEvents();
    await this.executeJob(job, handlers, true);
  }

  getQueueStats(kind: JobKind): Promise<QueueHealthSnapshot> {
    this.reconcileRunnerEvents();
    let readyCount = 0;
    let activeCount = 0;
    let deferredCount = 0;
    let failedCount = 0;
    let oldestReadyMs: number | null = null;

    for (const job of this.jobs.values()) {
      if (job.kind !== kind) continue;
      if (job.state === 'active') {
        activeCount += 1;
      } else if (job.state === 'failed') {
        failedCount += 1;
      } else if (job.state === 'created' || job.state === 'retry') {
        if (job.dueAtMs <= this.nowMs) {
          readyCount += 1;
          if (oldestReadyMs === null || job.dueAtMs < oldestReadyMs) {
            oldestReadyMs = job.dueAtMs;
          }
        } else {
          deferredCount += 1;
        }
      }
    }

    const failedDelta = this.failedDeltaByKind.get(kind) ?? 0;
    this.failedDeltaByKind.set(kind, 0);

    return Promise.resolve({
      kind,
      readyCount,
      activeCount,
      deferredCount,
      failedCount,
      failedDelta,
      readyOldestSeconds:
        oldestReadyMs === null
          ? null
          : Math.max(0, Math.floor((this.nowMs - oldestReadyMs) / 1000)),
      capturedAt: this.now(),
    });
  }

  private stageOp(scope: TransactionScope, op: StagedOp): void {
    const ops = this.staged.get(scope);
    if (ops) {
      ops.push(op);
    } else {
      this.staged.set(scope, [op]);
    }
  }

  private reconcileRunnerEvents(): void {
    while (this.reconciledEventIndex < this.runner.events.length) {
      const event = this.runner.events[this.reconciledEventIndex++];
      if (!event) continue;
      if (event.type === 'commit' || event.type === 'rollback') {
        const ops = this.staged.get(event.scope);
        if (event.type === 'commit' && ops) {
          for (const op of ops) {
            if (op.type === 'enqueue') {
              this.jobs.set(op.job.jobId, op.job);
            } else {
              this.applyCancel(op.ref);
            }
          }
        }
        this.staged.delete(event.scope);
        for (const [tenantId, owner] of this.admission) {
          if (owner.scope === event.scope) this.admission.delete(tenantId);
        }
      }
    }
  }

  private isCancelledByRef(
    job: MutableJobRecord,
    ref: CancelActionRef,
  ): boolean {
    return (
      job.jobId === ref.jobId &&
      job.kind === ref.kind &&
      job.tenantId === ref.tenantId
    );
  }

  private hasLiveDedupeKey(
    kind: JobKind,
    dedupeKey: string,
    scope: TransactionScope,
  ): boolean {
    const scopeOps = this.staged.get(scope) ?? [];
    const stagedCancels = scopeOps.filter(
      (op): op is Extract<StagedOp, { type: 'cancel' }> => op.type === 'cancel',
    );
    const isCancelledInScope = (job: MutableJobRecord) =>
      stagedCancels.some((op) => this.isCancelledByRef(job, op.ref));

    for (const existing of this.jobs.values()) {
      if (
        existing.kind === kind &&
        existing.dedupeKey === dedupeKey &&
        isLiveState(existing.state) &&
        !isCancelledInScope(existing)
      ) {
        return true;
      }
    }

    for (const op of scopeOps) {
      if (
        op.type === 'enqueue' &&
        op.job.kind === kind &&
        op.job.dedupeKey === dedupeKey &&
        !isCancelledInScope(op.job)
      ) {
        return true;
      }
    }

    return false;
  }

  private applyCancel(ref: CancelActionRef): void {
    const existing = this.jobs.get(ref.jobId);
    if (
      existing &&
      this.isCancelledByRef(existing, ref) &&
      isLiveState(existing.state)
    ) {
      existing.state = 'cancelled';
    }
  }

  private policyFor(kind: JobKind): JobRetryPolicy {
    return this.policies[kind] ?? SAFE_DB_RETRY_POLICY;
  }

  private async executeJob(
    job: MutableJobRecord,
    handlers: JobHandlerMap,
    alreadyActive = false,
  ): Promise<void> {
    const policy = this.policyFor(job.kind);
    const maxAttempts = policy.retryLimit + 1;
    const wasCancelledMidFlight = alreadyActive && job.state === 'cancelled';
    const previousState = job.state;
    const previousAttempts = job.attempts;

    if (!alreadyActive) {
      job.state = 'active';
    }
    job.attempts += 1;

    let action: ScheduledAction;
    try {
      action = validateScheduledAction(job.rawPayload);
    } catch (error) {
      const reason =
        error instanceof UnsupportedJobVersionError
          ? 'unsupported_payload_version'
          : 'invalid_payload';
      this.markTerminalFailure(job, reason);
      return;
    }

    const handler = handlers[action.kind];
    if (!handler) {
      job.state = previousState;
      job.attempts = previousAttempts;
      throw new Error(`No handler registered for job kind: ${action.kind}`);
    }

    const controller = new AbortController();
    const context: JobExecutionContext = {
      jobId: job.jobId,
      attempt: job.attempts,
      maxAttempts,
      signal: controller.signal,
      receivedAt: this.now(),
    };

    try {
      await handler(action, context);
      if (!wasCancelledMidFlight && job.state === 'active') {
        job.state = 'completed';
      }
    } catch (error) {
      if (wasCancelledMidFlight || job.state === 'cancelled') {
        return;
      }
      if (job.attempts <= policy.retryLimit) {
        const delaySeconds = computeBackoffSeconds(policy, job.attempts);
        job.state = 'retry';
        job.dueAtMs = this.nowMs + delaySeconds * 1000;
      } else {
        const reason = error instanceof Error ? error.name : 'handler_error';
        this.markTerminalFailure(job, reason);
      }
    }
  }

  private markTerminalFailure(job: MutableJobRecord, reason: string): void {
    job.state = 'failed';
    // A queue's first stats read establishes its baseline, like production.
    const observed = this.failedDeltaByKind.get(job.kind);
    if (observed !== undefined)
      this.failedDeltaByKind.set(job.kind, observed + 1);
    this.terminalFailures.push({
      jobId: job.jobId,
      kind: job.kind,
      tenantId: job.tenantId,
      targetId: job.targetId,
      generation: job.generation,
      attempts: job.attempts,
      reason,
      failedAt: this.now(),
    });
  }

  private toSnapshot(job: MutableJobRecord): SimulatedJobRecord {
    return Object.freeze({
      jobId: job.jobId,
      kind: job.kind,
      rawPayload: job.rawPayload,
      dedupeKey: job.dedupeKey,
      tenantId: job.tenantId,
      targetId: job.targetId,
      generation: job.generation,
      state: job.state,
      dueAt: new Date(job.dueAtMs).toISOString(),
      attempts: job.attempts,
      sequence: job.sequence,
    });
  }
}
