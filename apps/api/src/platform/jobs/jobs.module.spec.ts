import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import {
  JOB_OBSERVABILITY_PORT,
  SCHEDULER_PORT,
  type JobObservabilityPort,
  type SchedulerPort,
} from './index.js';
import { JobsModule, PG_BOSS_WORKER } from './jobs.module.js';
import { PgBossWorkerService } from './pg-boss-worker.service.js';

describe('JobsModule', () => {
  it('compiles lazily with zero DB I/O when JOBS_ENABLED is false in test env', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [JobsModule],
    }).compile();

    await moduleRef.init();

    const scheduler = moduleRef.get<SchedulerPort>(SCHEDULER_PORT);
    const observability = moduleRef.get<JobObservabilityPort>(
      JOB_OBSERVABILITY_PORT,
    );
    const worker = moduleRef.get<PgBossWorkerService>(PG_BOSS_WORKER);

    expect(scheduler).toBeDefined();
    expect(observability).toBeDefined();
    expect(worker).toBeInstanceOf(PgBossWorkerService);
    await expect(
      observability.getQueueStats('booking.hold-expiry.v1'),
    ).rejects.toThrow(/disabled/);

    await moduleRef.close();
  });
});
