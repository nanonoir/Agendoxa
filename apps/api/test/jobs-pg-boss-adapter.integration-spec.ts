// Real PostgreSQL 18 integration tests for Iteration 2:
// - Standalone pg-boss schema bootstrap + `migrate: false` runtime (D4)
// - Atomic business write + `enqueue` commit/rollback with Drizzle (ADR-0005)
// - Native `exclusive` queue deduplication vs newer generations (D2)
// - Transactional `boss.cancel(..., { db })` commit/rollback (D3)
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  type JobKind,
} from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import { PgBossWorkerService } from '../src/platform/jobs/pg-boss-worker.service.js';
import {
  DrizzleTransactionRunner,
  transactionOf,
} from '../src/platform/transactions/drizzle-transaction-runner.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_api_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const HOLD_QUEUE: JobKind = 'booking.hold-expiry.v1';

describe('PgBossSchedulerAdapter on PostgreSQL 18', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let connection: DatabaseConnection;
  let runner: DrizzleTransactionRunner;
  let boss: PgBoss;
  let adapter: PgBossSchedulerAdapter;

  const readBranding = async () => {
    const [row] = await connection.db
      .select({ branding: tenants.branding })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return row?.branding;
  };

  beforeAll(async () => {
    await admin.pool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;

    const migrate = spawnSync('pnpm', ['db:migrate'], {
      cwd: databasePackage,
      env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (migrate.status !== 0) {
      throw new Error(
        `Migration failed (${migrate.status}): ${migrate.stderr || migrate.stdout}`,
      );
    }

    // D4: Standalone schema bootstrap runs separately from runtime `migrate: false`.
    const migrated = await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');
    expect(migrated.schema).toBe('pgboss');
    expect(migrated.schemaVersion).toBeTypeOf('number');

    connection = createDatabase(isolatedUrl.toString());
    await connection.db.insert(tenants).values(
      [tenantId, otherTenantId].map((id) => ({
        id,
        name: 'Jobs Adapter Test Tenant',
        slug: `jobs-adapter-${id}`,
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
        branding: 'initial',
      })),
    );

    runner = new DrizzleTransactionRunner(
      connection.pool,
      new DrizzleTenantGuard(),
    );

    const config = readPgBossRuntimeConfig({
      NODE_ENV: 'production',
      PGBOSS_SCHEMA: 'pgboss',
      PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
    });
    boss = createRuntimePgBoss(isolatedUrl.toString(), config);
    await boss.start();
    // Create and pre-warm `exclusive` queue cache.
    await boss.createQueue(
      HOLD_QUEUE,
      buildExclusiveQueueOptions(HOLD_QUEUE, config),
    );
    await boss.getQueue(HOLD_QUEUE);

    adapter = new PgBossSchedulerAdapter(boss);
  });

  afterAll(async () => {
    await boss?.stop({ graceful: true, timeout: 5_000 });
    await connection?.close();
    if (created) {
      await admin.pool.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
        [databaseName],
      );
      await admin.pool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    await admin.close();
  });

  it('closes the real pg-boss pool after a queue preparation failure and safely restarts', async () => {
    const config = readPgBossRuntimeConfig({ JOBS_ENABLED: 'true' });
    const runtime = createRuntimePgBoss(isolatedUrl.toString(), config);
    const worker = new PgBossWorkerService(runtime, config, {
      queues: [HOLD_QUEUE],
    });
    const failPreparation = vi.spyOn(runtime, 'createQueue');
    let backendPid: number | undefined;
    failPreparation.mockImplementationOnce(async () => {
      const result = await runtime
        .getDb()
        .executeSql('SELECT pg_backend_pid() AS pid');
      const [row] = result.rows as { pid: number }[];
      backendPid = row?.pid;
      throw new Error('queue preparation failed');
    });
    try {
      const start = worker.start();
      expect(worker.start()).toBe(start);
      const stop = worker.stop();
      await expect(start).rejects.toThrow('queue preparation failed');
      await stop;
      expect(failPreparation).toHaveBeenCalledTimes(1);
      expect(runtime.listenerCount('error')).toBe(0);
      expect(backendPid).toBeTypeOf('number');
      await vi.waitFor(async () => {
        const { rows } = await admin.pool.query(
          'SELECT pid FROM pg_stat_activity WHERE pid = $1',
          [backendPid],
        );
        expect(rows).toEqual([]);
      });

      await worker.start();
      expect(runtime.listenerCount('error')).toBe(1);
      expect(failPreparation).toHaveBeenCalledTimes(2);
      await worker.start();
      expect(failPreparation).toHaveBeenCalledTimes(2);
      await worker.stop();
      expect(runtime.listenerCount('error')).toBe(0);
    } finally {
      failPreparation.mockRestore();
      await worker.stop();
    }
  });

  it('applies the registered retry policy even when the queue and pending jobs already exist', async () => {
    const kind: JobKind = 'invitation.dispatch.v1';
    await boss.createQueue(kind, {
      policy: 'exclusive',
      retryLimit: 5,
      retryDelay: 0,
      retryBackoff: true,
      retryDelayMax: 30,
      expireInSeconds: 60,
    });
    async function schedule(generation: string): Promise<string> {
      const action = createScheduledAction({
        tenantId,
        kind,
        targetId: randomUUID(),
        generation,
        dueAt: new Date().toISOString(),
      });
      const result = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, action),
      );
      if (result.kind !== 'scheduled')
        throw new Error('Expected a legacy queue job');
      return result.jobId;
    }
    const retried = await schedule('previous-attempt');
    const [claimed] = await boss.fetch(kind);
    expect(claimed?.id).toBe(retried);
    await boss.fail(kind, retried);
    const pending = await schedule('first-attempt');
    const config = readPgBossRuntimeConfig({
      JOBS_ENABLED: 'true',
      PGBOSS_EXPIRE_IN_SECONDS: '120',
      PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
    });
    const worker = new PgBossWorkerService(boss, config, { queues: [kind] });
    const handler = vi.fn((action: { generation: string }) =>
      Promise.reject(new Error(`Uncertain effect: ${action.generation}`)),
    );
    worker.registerHandler(kind, handler, EXTERNAL_SEND_NO_BLIND_RETRY_POLICY);
    try {
      await worker.start();
      expect(await boss.getQueue(kind)).toMatchObject({
        retryLimit: 0,
        retryBackoff: false,
        retryDelayMax: null,
        expireInSeconds: 120,
      });
      await vi.waitFor(
        async () => {
          const jobs = await boss.findJobs(kind);
          expect(
            jobs
              .filter((job) => [retried, pending].includes(job.id))
              .map((job) => job.state),
          ).toEqual(['failed', 'failed']);
        },
        { timeout: 3_000 },
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0].generation).toBe('first-attempt');
    } finally {
      // This worker shares the suite's producer, so reopen it for other tests.
      await worker.stop();
      await boss.start();
    }
  });

  it('commits business writes and enqueue atomically and rolls back both on failure', async () => {
    const rolledBackAction = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId: randomUUID(),
      generation: 'rollback-gen-1',
      dueAt: '2099-01-01T00:00:00.000Z',
    });

    await expect(
      runner.runInTenant(tenantId, async (scope) => {
        await transactionOf(scope)
          .update(tenants)
          .set({ branding: 'should-rollback' })
          .where(eq(tenants.id, tenantId));
        const res = await adapter.enqueue(scope, rolledBackAction);
        expect(res.kind).toBe('scheduled');
        throw new Error('simulated business failure');
      }),
    ).rejects.toThrow('simulated business failure');

    expect(await readBranding()).toBe('initial');
    expect(
      await boss.findJobs(HOLD_QUEUE, { key: rolledBackAction.dedupeKey }),
    ).toEqual([]);

    // Enqueue error rolls back the preceding business write too.
    await expect(
      runner.runInTenant(tenantId, async (scope) => {
        await transactionOf(scope)
          .update(tenants)
          .set({ branding: 'should-rollback-on-enqueue-error' })
          .where(eq(tenants.id, tenantId));
        await adapter.enqueue(
          scope,
          createScheduledAction({
            tenantId,
            kind: 'waitlist.progress.v1', // queue intentionally not created
            targetId: randomUUID(),
            generation: 'missing-queue-gen',
            dueAt: '2099-01-01T00:00:00.000Z',
          }),
        );
      }),
    ).rejects.toThrow();

    expect(await readBranding()).toBe('initial');

    // Happy commit persists both business update and job row.
    const committedAction = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId: randomUUID(),
      generation: 'commit-gen-1',
      dueAt: '2099-01-01T00:00:00.000Z',
    });
    const scheduled = await runner.runInTenant(tenantId, async (scope) => {
      await transactionOf(scope)
        .update(tenants)
        .set({ branding: 'committed' })
        .where(eq(tenants.id, tenantId));
      return adapter.enqueue(scope, committedAction);
    });

    expect(scheduled.kind).toBe('scheduled');
    expect(await readBranding()).toBe('committed');
    const found = await boss.findJobs(HOLD_QUEUE, {
      key: committedAction.dedupeKey,
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.state).toBe('created');
  });

  it('rejects duplicate live enqueues natively via exclusive policy without suppressing newer generations (D2)', async () => {
    const targetId = randomUUID();
    const gen1 = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId,
      generation: 'gen-1',
      dueAt: '2099-01-01T00:00:00.000Z',
    });
    const gen2 = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId,
      generation: 'gen-2',
      dueAt: '2099-01-01T00:05:00.000Z',
    });

    const first = await runner.runInTenant(tenantId, (scope) =>
      adapter.enqueue(scope, gen1),
    );
    const duplicate = await runner.runInTenant(tenantId, (scope) =>
      adapter.enqueue(scope, gen1),
    );
    const newer = await runner.runInTenant(tenantId, (scope) =>
      adapter.enqueue(scope, gen2),
    );

    expect(first.kind).toBe('scheduled');
    expect(duplicate).toEqual({ kind: 'already_scheduled' });
    expect(newer.kind).toBe('scheduled');

    expect(
      await boss.findJobs(HOLD_QUEUE, { key: gen1.dedupeKey }),
    ).toHaveLength(1);
    expect(
      await boss.findJobs(HOLD_QUEUE, { key: gen2.dedupeKey }),
    ).toHaveLength(1);
  });

  it('cancels transactionally inside TransactionScope with rollback support (D3)', async () => {
    const action = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId: randomUUID(),
      generation: 'cancel-gen-1',
      dueAt: '2099-01-01T00:00:00.000Z',
    });

    const scheduled = await runner.runInTenant(tenantId, (scope) =>
      adapter.enqueue(scope, action),
    );
    expect(scheduled.kind).toBe('scheduled');
    if (scheduled.kind !== 'scheduled') return;

    // Aborting the transaction must roll back the cancellation (job stays created).
    await expect(
      runner.runInTenant(tenantId, async (scope) => {
        await adapter.cancel(scope, {
          tenantId,
          kind: HOLD_QUEUE,
          jobId: scheduled.jobId,
        });
        throw new Error('abort cancel');
      }),
    ).rejects.toThrow('abort cancel');

    const afterRollback = await boss.findJobs(HOLD_QUEUE, {
      id: scheduled.jobId,
    });
    expect(afterRollback[0]?.state).toBe('created');

    // Committing the transaction cancels the job atomically.
    await runner.runInTenant(tenantId, (scope) =>
      adapter.cancel(scope, {
        tenantId,
        kind: HOLD_QUEUE,
        jobId: scheduled.jobId,
      }),
    );

    const afterCommit = await boss.findJobs(HOLD_QUEUE, {
      id: scheduled.jobId,
    });
    expect(afterCommit[0]?.state).toBe('cancelled');
  });

  it('rejects foreign scopes and keeps foreign, unowned and missing cancellations indistinguishable', async () => {
    const action = createScheduledAction({
      tenantId,
      kind: HOLD_QUEUE,
      targetId: randomUUID(),
      generation: 'ownership',
      dueAt: '2099-01-01T00:00:00.000Z',
    });
    const otherAction = createScheduledAction({
      ...action,
      tenantId: otherTenantId,
      dedupeKey: undefined,
    });
    const first = await runner.runInTenant(tenantId.toUpperCase(), (scope) =>
      adapter.enqueue(scope, action),
    );
    const second = await runner.runInTenant(otherTenantId, (scope) =>
      adapter.enqueue(scope, otherAction),
    );
    if (first.kind !== 'scheduled' || second.kind !== 'scheduled') {
      throw new Error('Expected a job for each tenant');
    }
    const unowned = await boss.send(
      HOLD_QUEUE,
      {},
      { singletonKey: 'unowned' },
    );
    if (unowned === null) throw new Error('Expected a raw test job');
    const ref = { tenantId, kind: HOLD_QUEUE, jobId: first.jobId };

    await runner.runInTenant(otherTenantId, async (scope) => {
      await expect(
        adapter.enqueue(
          scope,
          createScheduledAction({
            ...action,
            generation: 'unauthorized',
            dedupeKey: undefined,
          }),
        ),
      ).rejects.toThrow('does not protect');
      await expect(adapter.cancel(scope, ref)).rejects.toThrow(
        'does not protect',
      );
      for (const jobId of [ref.jobId, unowned, randomUUID()]) {
        await expect(
          adapter.cancel(scope, {
            ...ref,
            jobId,
            tenantId: otherTenantId,
          }),
        ).resolves.toBeUndefined();
      }
    });
    const jobs = await boss.findJobs(HOLD_QUEUE);
    expect(
      jobs
        .filter((job) => [first.jobId, second.jobId, unowned].includes(job.id))
        .map((job) => job.state),
    ).toEqual(['created', 'created', 'created']);
    expect(jobs).not.toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({ generation: 'unauthorized' }),
      }),
    );
    const closed = await runner.runInTenant(tenantId, async (scope) => scope);
    await expect(adapter.cancel(closed, ref)).rejects.toThrow('not open');
  });

  it('reports ready lag and successive failure deltas without persisted metrics', async () => {
    const kind: JobKind = 'notification.dispatch.v1';
    await boss.createQueue(kind, { policy: 'exclusive', retryLimit: 0 });
    const action = createScheduledAction({
      tenantId,
      kind,
      targetId: randomUUID(),
      generation: 'stats',
      dueAt: new Date(Date.now() - 120_000).toISOString(),
    });
    const result = await runner.runInTenant(tenantId, (scope) =>
      adapter.enqueue(scope, action),
    );
    if (result.kind !== 'scheduled') throw new Error('Expected a metrics job');
    // pg-boss counts ready age since the later of creation and due time.
    await connection.pool.query(
      "UPDATE pgboss.job SET created_on = now() - interval '2 minutes' WHERE id = $1",
      [result.jobId],
    );
    const baseline = await adapter.getQueueStats(kind);
    expect(baseline.readyOldestSeconds).toBeGreaterThanOrEqual(119);
    expect(baseline.failedDelta).toBe(0);
    const [job] = await boss.fetch(kind);
    expect(job?.id).toBe(result.jobId);
    await boss.fail(kind, result.jobId);
    const [current, repeated] = await Promise.all([
      adapter.getQueueStats(kind),
      adapter.getQueueStats(kind),
    ]);
    expect(current.readyOldestSeconds).toBeNull();
    expect(current.failedDelta).toBe(1);
    expect(repeated.failedDelta).toBe(0);
  });
});
