// In-process NestJS worker runtime for `pg-boss@12.38.2` (JOB-01, ADR-0005).
// Uses `migrate: false` (no runtime DDL), `exclusive` queues pre-warmed at
// startup, `perJobResults: true` so unknown payload versions fail terminally
// without retries, bounded concurrency, secret-free error logs, and graceful
// shutdown (`boss.stop`).
import type {
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { Job, JobResult, PgBoss } from 'pg-boss';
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
  private reconciling = false;
  private reconciliationTimer: ReturnType<typeof setInterval> | undefined;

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
    if (this.started) {
      throw new Error(
        `Cannot register handler for "${kind}" after worker startup`,
      );
    }
    this.handlers.set(kind, { kind, handler, retryPolicy });
  }

  registerReconciler(reconciler: ReconciliationRunner): void {
    if (this.started) {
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

  async start(): Promise<void> {
    if (!this.config.enabled || !this.boss || this.started) {
      return;
    }

    this.boss.on('error', (error) => {
      this.logger.onRuntimeError({
        phase: 'pg_boss_event',
        errorName: error instanceof Error ? error.name : 'unknown_error',
      });
    });

    await this.boss.start();
    this.started = true;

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
      await this.boss.createQueue(kind, options);
      // Pre-warm queue cache so transactional `cancel(..., { db })` never
      // performs an uncached pool lookup inside an open `TransactionScope`.
      await this.boss.getQueue(kind);
    }

    for (const registered of this.handlers.values()) {
      await this.boss.work<unknown>(
        registered.kind,
        {
          batchSize: 1,
          perJobResults: true,
          pollingIntervalSeconds: this.config.pollingIntervalSeconds,
          localConcurrency: this.config.localConcurrency,
        },
        (jobs) => this.handleBatch(registered, jobs),
      );
    }

    if (this.reconcilers.length > 0) {
      await this.runReconcilers();
      if (this.reconciliationIntervalMs > 0) {
        this.reconciliationTimer = setInterval(() => {
          void this.runReconcilers();
        }, this.reconciliationIntervalMs);
        this.reconciliationTimer.unref();
      }
    }
  }

  async stop(): Promise<void> {
    if (this.reconciliationTimer) {
      clearInterval(this.reconciliationTimer);
      this.reconciliationTimer = undefined;
    }
    if (!this.started || !this.boss) {
      return;
    }
    this.started = false;
    await this.boss.stop({
      graceful: true,
      timeout: this.config.shutdownTimeoutMs,
    });
  }

  private async handleBatch(
    registered: RegisteredHandler,
    jobs: Job<unknown>[],
  ): Promise<JobResult[]> {
    const results: JobResult[] = [];
    for (const job of jobs) {
      results.push(await this.handleSingleJob(registered, job));
    }
    return results;
  }

  private async handleSingleJob(
    registered: RegisteredHandler,
    job: Job<unknown>,
  ): Promise<JobResult> {
    const retryLimit = registered.retryPolicy.retryLimit;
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
      }
      return { id: job.id, status: 'failed', output: { reason } };
    }
  }

  private async runReconcilers(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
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
      this.reconciling = false;
    }
  }
}
