// NestJS composition for the durable jobs platform capability (JOB-01, ADR-0005).
// Platform module only: imports no business module so the module DAG stays
// acyclic (`module-graph.spec.ts`). Provider construction performs zero I/O,
// preserving `GET /health` and in-memory E2E tests when `JOBS_ENABLED=false`.
import { Module } from '@nestjs/common';
import type { PgBoss } from 'pg-boss';
import {
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
  type JobObservabilityPort,
  type SchedulerPort,
} from './index.js';
import {
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
  type PgBossRuntimeConfig,
} from './pg-boss-config.js';
import { PgBossSchedulerAdapter } from './pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from './pg-boss-worker.service.js';

export const PG_BOSS_RUNTIME_CONFIG = Symbol('PG_BOSS_RUNTIME_CONFIG');
export const PG_BOSS_INSTANCE = Symbol('PG_BOSS_INSTANCE');
export const PG_BOSS_WORKER = Symbol('PG_BOSS_WORKER');

class DisabledJobsPort implements SchedulerPort, JobObservabilityPort {
  enqueue(): Promise<never> {
    return Promise.reject(
      new Error('Durable jobs are disabled (JOBS_ENABLED=false)'),
    );
  }

  cancel(): Promise<never> {
    return Promise.reject(
      new Error('Durable jobs are disabled (JOBS_ENABLED=false)'),
    );
  }

  getQueueStats(): Promise<never> {
    return Promise.reject(
      new Error('Durable jobs are disabled (JOBS_ENABLED=false)'),
    );
  }
}

@Module({
  providers: [
    {
      provide: PG_BOSS_RUNTIME_CONFIG,
      useFactory: () => readPgBossRuntimeConfig(),
    },
    {
      provide: PG_BOSS_INSTANCE,
      inject: [PG_BOSS_RUNTIME_CONFIG],
      useFactory: (config: PgBossRuntimeConfig): PgBoss | null => {
        if (!config.enabled) return null;
        return createRuntimePgBoss(process.env.DATABASE_URL ?? '', config);
      },
    },
    {
      provide: PgBossSchedulerAdapter,
      inject: [PG_BOSS_INSTANCE, PG_BOSS_RUNTIME_CONFIG],
      useFactory: (
        boss: PgBoss | null,
        config: PgBossRuntimeConfig,
      ): PgBossSchedulerAdapter | DisabledJobsPort =>
        boss
          ? new PgBossSchedulerAdapter(boss, config.schema)
          : new DisabledJobsPort(),
    },
    {
      provide: SCHEDULER_PORT,
      useExisting: PgBossSchedulerAdapter,
    },
    {
      provide: JOB_OBSERVABILITY_PORT,
      useExisting: PgBossSchedulerAdapter,
    },
    {
      provide: PG_BOSS_WORKER,
      inject: [PG_BOSS_INSTANCE, PG_BOSS_RUNTIME_CONFIG],
      useFactory: (boss: PgBoss | null, config: PgBossRuntimeConfig) =>
        new PgBossWorkerService(boss, config),
    },
  ],
  exports: [SCHEDULER_PORT, JOB_OBSERVABILITY_PORT, PG_BOSS_WORKER],
})
export class JobsModule {}
