import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module.js';
import type { TransactionScope } from '../transactions/transaction-runner.js';
import {
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
  createScheduledAction,
  type JobObservabilityPort,
  type SchedulerPort,
} from './index.js';
import { PG_BOSS_INSTANCE, PG_BOSS_WORKER } from './jobs.module.js';
import { PgBossWorkerService } from './pg-boss-worker.service.js';

describe('JobsModule', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('boots the API without a queue schema when JOBS_ENABLED is unset', async () => {
    vi.stubEnv('JOBS_ENABLED', undefined);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', 'postgres://local:local@127.0.0.1:1/no_queue');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    try {
      await moduleRef.init();
      expect(moduleRef.get(PG_BOSS_INSTANCE)).toBeNull();

      const scheduler = moduleRef.get<SchedulerPort>(SCHEDULER_PORT);
      const observability = moduleRef.get<JobObservabilityPort>(
        JOB_OBSERVABILITY_PORT,
      );
      const worker = moduleRef.get<PgBossWorkerService>(PG_BOSS_WORKER);
      expect(worker).toBeInstanceOf(PgBossWorkerService);
      const action = createScheduledAction({
        kind: 'booking.hold-expiry.v1',
        tenantId: 'a0000000-0000-4000-8000-000000000001',
        targetId: 'b0000000-0000-4000-8000-000000000001',
        dueAt: '2099-01-01T00:00:00Z',
        generation: '1',
      });
      const scope = {} as TransactionScope;
      await expect(scheduler.enqueue(scope, action)).rejects.toThrow(
        /disabled/,
      );
      await expect(
        scheduler.cancel(scope, {
          tenantId: action.tenantId,
          kind: action.kind,
          jobId: action.targetId,
        }),
      ).rejects.toThrow(/disabled/);
      await expect(observability.getQueueStats(action.kind)).rejects.toThrow(
        /disabled/,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('does not hide an explicitly enabled pg-boss startup failure', async () => {
    vi.stubEnv('JOBS_ENABLED', 'true');
    vi.stubEnv('DATABASE_URL', 'postgres://local:local@127.0.0.1:1/no_queue');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    expect(moduleRef.get(PG_BOSS_INSTANCE)).not.toBeNull();
    try {
      await expect(
        moduleRef.get<PgBossWorkerService>(PG_BOSS_WORKER).start(),
      ).rejects.toThrow();
    } finally {
      await moduleRef.close();
    }
  });
});
