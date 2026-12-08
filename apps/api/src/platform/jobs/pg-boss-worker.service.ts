// In-process NestJS worker runtime for `pg-boss@12.38.2` (JOB-01, ADR-0005).
// Uses `migrate: false` (no runtime DDL), verifies `exclusive` queues at
// startup and uses `perJobResults: true` so unknown payload versions fail terminally
// without retries, bounded concurrency, secret-free error logs, and graceful
// shutdown (`boss.stop`).
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { JobResult, JobWithMetadata, PgBoss } from 'pg-boss';
import {
  JOB_KINDS,
  UnsupportedJobVersionError,
  validateScheduledAction,
  type JobExecutionContext,
  type JobHandler,
  type JobKind,
  type JobRetryPolicy,
  type JobTerminalFailureEvent,
  type ReconciliationRunner,
  type ScheduledAction,
} from './index.js';
import {
  buildExclusiveQueueOptions,
  defaultRetryPolicyFor,
  type PgBossRuntimeConfig,
} from './pg-boss-config.js';

export interface JobRuntimeLogger {
  onTerminalFailure(event: JobTerminalFailureEvent): void;
  onRuntimeError(context: {
    readonly phase: string;
    readonly errorName: string;
  }): void;
}

const defaultLogger: JobRuntimeLogger = {
  onTerminalFailure(event) {
    console.error(
      JSON.stringify({
        event: 'jobs.terminal_failure',
        jobId: event.jobId,
        kind: event.kind,
        tenantId: event.tenantId,
        targetId: event.targetId,
        generation: event.generation,
        attempts: event.attempts,
        reason: event.reason,
        failedAt: event.failedAt,
      }),
    );
  },
  onRuntimeError(context) {
    console.error(
      JSON.stringify({
        event: 'jobs.runtime_error',
        phase: context.phase,
        errorName: context.errorName,
      }),
    );
  },
};

interface RegisteredHandler {
  readonly kind: JobKind;
  readonly handler: JobHandler;
  readonly retryPolicy: JobRetryPolicy;
}

export interface PgBossWorkerOptions {
  readonly queues?: readonly JobKind[];
  readonly reconciliationIntervalMs?: number;
  readonly logger?: JobRuntimeLogger;
}

export class PgBossWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly handlers = new Map<JobKind, RegisteredHandler>();
  private readonly reconcilers: ReconciliationRunner[] = [];
  private readonly queues: readonly JobKind[];
  private readonly reconciliationIntervalMs: number;
  private readonly logger: JobRuntimeLogger;
  private started = false;
  private cleanupPending = false;
  private transition?: { kind: 'start' | 'stop'; result: Promise<void> };
  private reconciliation?: Promise<void>;
  private reconciliationTimer: ReturnType<typeof setInterval> | undefined;
  private readonly onBossError = (error: unknown): void => {
    this.logger.onRuntimeError({
      phase: 'pg_boss_event',
      errorName: error instanceof Error ? error.name : 'unknown_error',
    });
  };

  constructor(
    private readonly boss: PgBoss | null,
    private readonly config: PgBossRuntimeConfig,
    options: PgBossWorkerOptions = {},
  ) {
    this.queues = options.queues ?? JOB_KINDS;
    this.reconciliationIntervalMs = options.reconciliationIntervalMs ?? 60_000;
    this.logger = options.logger ?? defaultLogger;
  }

  registerHandler(
    kind: JobKind,
    handler: JobHandler,
    retryPolicy: JobRetryPolicy = defaultRetryPolicyFor(kind),
  ): void {
    if (this.cleanupPending || this.transition) {
      throw new Error(
        `Cannot register handler for "${kind}" after worker startup`,
      );
    }
    this.handlers.set(kind, { kind, handler, retryPolicy });
  }

  registerReconciler(reconciler: ReconciliationRunner): void {
    if (this.cleanupPending || this.transition) {
      throw new Error(
        `Cannot register reconciler "${reconciler.name}" after worker startup`,
      );
    }
    this.reconcilers.push(reconciler);
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  start(): Promise<void> {
    if (!this.config.enabled) return Promise.resolve();
    return this.requestTransition('start', () => this.initialize());
  }

  stop(): Promise<void> {
    return this.requestTransition('stop', () => this.dispose(true));
  }

  // Callers requesting the same transition share its outcome. Opposite
  // transitions run in request order, including after a rejected start.
  private requestTransition(
    kind: 'start' | 'stop',
    run: () => Promise<void>,
  ): Promise<void> {
    const previous = this.transition;
    if (previous?.kind === kind) return previous.result;
    const result = (previous?.result ?? Promise.resolve()).then(run, run);
    const current = { kind, result };
    this.transition = current;
    const clear = () => {
      if (this.transition === current) this.transition = undefined;
    };
    void result.then(clear, clear);
    return result;
  }

  private async initialize(): Promise<void> {
    if (this.started) return;
    if (!this.boss)
      throw new Error('Durable jobs are enabled but pg-boss is unavailable');
    if (this.cleanupPending) await this.dispose(false);
    this.cleanupPending = true;
    this.boss.on('error', this.onBossError);
    try {
      await this.boss.start();
      await this.prepareQueuesAndHandlers(this.boss);
      if (this.reconcilers.length > 0) {
        await this.runReconcilers();
        if (this.reconciliationIntervalMs > 0) {
          this.reconciliationTimer = setInterval(() => {
            void this.runReconcilers();
          }, this.reconciliationIntervalMs);
          this.reconciliationTimer.unref();
        }
      }
      this.started = true;
    } catch (error) {
      try {
        await this.dispose(false);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'pg-boss startup and cleanup failed',
        );
      }
      throw error;
    }
  }

  private async prepareQueuesAndHandlers(boss: PgBoss): Promise<void> {
    const allQueues = new Set<JobKind>([
      ...this.queues,
      ...this.handlers.keys(),
    ]);
    for (const kind of allQueues) {
      const registered = this.handlers.get(kind);
      const options = buildExclusiveQueueOptions(
        kind,
        this.config,
        registered?.retryPolicy,
      );
      await boss.createQueue(kind, options);
      const queue = await boss.getQueue(kind);
      const { policy, retryDelayMax, ...settings } = options;
      if (!queue || queue.policy !== policy) {
        throw new Error(`Durable queue "${kind}" is missing or not exclusive`);
      }
      // createQueue is a no-op for existing queues; reconcile the platform's
      // mutable defaults before accepting new work. Explicit null removes an
      // obsolete backoff cap when switching to a non-backoff policy.
      if (
        Object.entries(settings).some(
          ([key, value]) => queue[key as keyof typeof settings] !== value,
        ) ||
        (queue.retryDelayMax ?? null) !== (retryDelayMax ?? null)
      ) {
        await boss.updateQueue(kind, {
          ...settings,
          retryDelayMax: retryDelayMax ?? null,
        });
      }
    }

    for (const registered of this.handlers.values()) {
      await boss.work(
        registered.kind,
        {
          batchSize: 1,
          includeMetadata: true,
          perJobResults: true,
          pollingIntervalSeconds: this.config.pollingIntervalSeconds,
          localConcurrency: this.config.localConcurrency,
        },
        (jobs: JobWithMetadata<unknown>[]) =>
          this.handleBatch(registered, jobs),
      );
    }
  }

  private async dispose(graceful: boolean): Promise<void> {
    if (this.reconciliationTimer) {
      clearInterval(this.reconciliationTimer);
      this.reconciliationTimer = undefined;
    }
    this.started = false;
    if (!this.cleanupPending || !this.boss) return;
    await this.reconciliation;
    await this.boss.stop({
      graceful,
      timeout: this.config.shutdownTimeoutMs,
    });
    this.boss.off('error', this.onBossError);
    this.cleanupPending = false;
  }

  private async handleBatch(
    registered: RegisteredHandler,
    jobs: JobWithMetadata<unknown>[],
  ): Promise<JobResult[]> {
    const results: JobResult[] = [];
    for (const job of jobs) {
      results.push(await this.handleSingleJob(registered, job));
    }
    return results;
  }

  private async handleSingleJob(
    registered: RegisteredHandler,
    job: JobWithMetadata<unknown>,
  ): Promise<JobResult> {
    const retryLimit = Math.min(
      registered.retryPolicy.retryLimit,
      job.retryLimit,
    );
    let action: ScheduledAction;
    try {
      action = validateScheduledAction(job.data);
    } catch (error) {
      const reason =
        error instanceof UnsupportedJobVersionError
          ? 'unsupported_payload_version'
          : 'invalid_payload';
      this.logger.onTerminalFailure({
        jobId: job.id,
        kind: registered.kind,
        tenantId: null,
        targetId: null,
        generation: null,
        attempts: job.retryCount + 1,
        reason,
        failedAt: new Date().toISOString(),
      });
      // `deadletter` bypasses remaining retries and fails the job terminally
      // immediately (no domain effects).
      return { id: job.id, status: 'deadletter', output: { reason } };
    }

    if (action.kind !== registered.kind) {
      this.logger.onTerminalFailure({
        jobId: job.id,
        kind: registered.kind,
        tenantId: action.tenantId,
        targetId: action.targetId,
        generation: action.generation,
        attempts: job.retryCount + 1,
        reason: 'queue_kind_mismatch',
        failedAt: new Date().toISOString(),
      });
      return {
        id: job.id,
        status: 'deadletter',
        output: { reason: 'queue_kind_mismatch' },
      };
    }

    if (job.retryCount > retryLimit) {
      return this.failTerminally(job, action, 'retry_policy_exhausted');
    }

    const context: JobExecutionContext = {
      jobId: job.id,
      attempt: job.retryCount + 1,
      maxAttempts: retryLimit + 1,
      signal: job.signal,
      receivedAt: new Date().toISOString(),
    };

    try {
      await registered.handler(action, context);
      return { id: job.id, status: 'completed' };
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'handler_error';
      if (job.retryCount >= retryLimit) {
        return this.failTerminally(job, action, reason);
      }
      return { id: job.id, status: 'failed', output: { reason } };
    }
  }

  private failTerminally(
    job: JobWithMetadata<unknown>,
    action: ScheduledAction,
    reason: string,
  ): JobResult {
    this.logger.onTerminalFailure({
      jobId: job.id,
      kind: action.kind,
      tenantId: action.tenantId,
      targetId: action.targetId,
      generation: action.generation,
      attempts: job.retryCount + 1,
      reason,
      failedAt: new Date().toISOString(),
    });
    // A queued job can carry the old, wider policy. Deadletter bypasses its
    // stored retry budget so a tightened policy never blindly repeats it.
    return { id: job.id, status: 'deadletter', output: { reason } };
  }

  private runReconcilers(): Promise<void> {
    if (this.reconciliation) return this.reconciliation;
    this.reconciliation = this.reconcile();
    return this.reconciliation;
  }

  private async reconcile(): Promise<void> {
    // Defer execution until runReconcilers has stored the promise (also when
    // a reconciler throws synchronously).
    await Promise.resolve();
    try {
      for (const reconciler of this.reconcilers) {
        try {
          await reconciler.reconcileDue();
        } catch (error) {
          this.logger.onRuntimeError({
            phase: `reconcile:${reconciler.name}`,
            errorName: error instanceof Error ? error.name : 'unknown_error',
          });
        }
      }
    } finally {
      this.reconciliation = undefined;
    }
  }
}
