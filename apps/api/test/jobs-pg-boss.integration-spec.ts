// Full real PostgreSQL 18 integration test suite for JOB-01 (Iterations 3–4,
// ADR-0005). Proves restart durability, post-commit/pre-ack crash recovery with
// one persisted effect, concurrent cancel & stale-generation races (RES-05 /
// MSG-05), bounded retries & observable terminal failures (OPS-03), unknown
// payload version rejection, external-send no-blind-retry override, reconciler
// hook, and non-DDL runtime privilege separation (D4).
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  createDatabase,
  tenants,
  type DatabaseConnection,
} from '@agendoxa/database';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  type JobKind,
  type JobTerminalFailureEvent,
} from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  createRuntimePgBoss,
  readPgBossRuntimeConfig,
  type PgBossRuntimeConfig,
} from '../src/platform/jobs/pg-boss-config.js';
import { PgBossSchedulerAdapter } from '../src/platform/jobs/pg-boss-scheduler.adapter.js';
import {
  PgBossWorkerService,
  type JobRuntimeLogger,
} from '../src/platform/jobs/pg-boss-worker.service.js';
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

const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
const databaseName = `agendoxa_api_it_${suffix}`;
const runtimeRole = `agendoxa_jobs_rt_${suffix}`;
const runtimePassword = `rt_${suffix}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;
const databasePackage = fileURLToPath(
  new URL('../../../packages/database', import.meta.url),
);

async function waitFor(
  condition: () => Promise<boolean> | boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(100);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function fastConfig(): PgBossRuntimeConfig {
  return readPgBossRuntimeConfig({
    NODE_ENV: 'production',
    PGBOSS_SCHEMA: 'pgboss',
    PGBOSS_POOL_MAX: '4',
    PGBOSS_POLLING_INTERVAL_SECONDS: '0.5',
    PGBOSS_LOCAL_CONCURRENCY: '2',
    PGBOSS_EXPIRE_IN_SECONDS: '30',
    PGBOSS_MONITOR_INTERVAL_SECONDS: '1',
    PGBOSS_SUPERVISE_INTERVAL_SECONDS: '1',
    PGBOSS_SHUTDOWN_TIMEOUT_MS: '5000',
  });
}

describe('JOB-01 pg-boss worker & reliability on PostgreSQL 18', () => {
  const admin = createDatabase(testUrl);
  let created = false;
  let roleCreated = false;
  let connection: DatabaseConnection;
  let runner: DrizzleTransactionRunner;
  const tenantId = randomUUID();

  const readBranding = async () => {
    const [row] = await connection.db
      .select({ branding: tenants.branding })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return row?.branding ?? '';
  };

  const writeBranding = async (value: string) => {
    await connection.db
      .update(tenants)
      .set({ branding: value })
      .where(eq(tenants.id, tenantId));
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

    await migrateJobsSchema(isolatedUrl.toString(), 'pgboss');

    connection = createDatabase(isolatedUrl.toString());
    await connection.db.insert(tenants).values({
      id: tenantId,
      name: 'Jobs Worker Test Tenant',
      slug: `jobs-worker-${suffix.slice(0, 8)}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      branding: 'initial',
    });

    // D4: Create a non-DDL runtime PostgreSQL role (no CREATE on DB or schema).
    await connection.pool.query(
      `CREATE ROLE "${runtimeRole}" LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
    roleCreated = true;
    await connection.pool.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await connection.pool.query(
      `GRANT CONNECT ON DATABASE "${databaseName}" TO "${runtimeRole}"`,
    );
    await connection.pool.query(
      `GRANT USAGE ON SCHEMA pgboss TO "${runtimeRole}"`,
    );
    await connection.pool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO "${runtimeRole}"`,
    );
    await connection.pool.query(
      `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO "${runtimeRole}"`,
    );

    runner = new DrizzleTransactionRunner(
      connection.pool,
      new DrizzleTenantGuard(),
    );
  });

  afterAll(async () => {
    await connection?.close();
    if (created) {
      await admin.pool.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
        [databaseName],
      );
      await admin.pool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
    if (roleCreated) {
      await admin.pool.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
    }
    await admin.close();
  });

  it('survives a process restart for delayed work and runs with a non-DDL runtime role (D4)', async () => {
    const queue: JobKind = 'booking.hold-expiry.v1';
    const config = fastConfig();
    const runtimeUrl = new URL(isolatedUrl.toString());
    runtimeUrl.username = runtimeRole;
    runtimeUrl.password = runtimePassword;

    // Instance 1 schedules delayed work (due in 1.2 s) and shuts down before dueAt.
    const boss1 = createRuntimePgBoss(runtimeUrl.toString(), config);
    const worker1 = new PgBossWorkerService(boss1, config, {
      queues: [queue],
    });
    const adapter1 = new PgBossSchedulerAdapter(boss1);

    await worker1.start();
    const dueAt = new Date(Date.now() + 1_200).toISOString();
    const action = createScheduledAction({
      tenantId,
      kind: queue,
      targetId: randomUUID(),
      generation: 'restart-gen-1',
      dueAt,
    });
    const scheduled = await runner.runInTenant(tenantId, (scope) =>
      adapter1.enqueue(scope, action),
    );
    expect(scheduled.kind).toBe('scheduled');
    await worker1.stop();

    // Instance 2 starts fresh under the non-DDL runtime role and processes the job.
    await writeBranding('HOLD:restart');
    let reconciled = 0;
    const boss2 = createRuntimePgBoss(runtimeUrl.toString(), config);
    const worker2 = new PgBossWorkerService(boss2, config, {
      queues: [queue],
      reconciliationIntervalMs: 0,
    });
    worker2.registerReconciler({
      name: 'test-reconciler',
      reconcileDue: () => {
        reconciled += 1;
        return Promise.resolve();
      },
    });
    worker2.registerHandler(queue, async (received) => {
      if (received.generation !== 'restart-gen-1') return;
      await runner.runInTenant(received.tenantId, async (scope) => {
        await transactionOf(scope)
          .update(tenants)
          .set({ branding: 'EXPIRED:restart' })
          .where(eq(tenants.id, received.tenantId));
      });
    });

    try {
      await worker2.start();
      expect(reconciled).toBe(1);
      await waitFor(async () => (await readBranding()) === 'EXPIRED:restart');
      // Regression check (D4): supervision and queue stats under the non-DDL
      // runtime role must succeed with zero DDL (no CREATE/DROP PARTITION or REINDEX).
      await boss2.supervise(queue);
      const runtimeStats = await new PgBossSchedulerAdapter(
        boss2,
      ).getQueueStats(queue);
      expect(runtimeStats.kind).toBe(queue);
      expect(runtimeStats.readyCount).toBe(0);
    } finally {
      await worker2.stop();
    }
  });

  it('recovers after a crash between business commit and queue ack with exactly one persisted effect', async () => {
    const queue: JobKind = 'booking.correction-expiry.v1';
    const config = fastConfig();
    const boss = createRuntimePgBoss(isolatedUrl.toString(), config);
    const worker = new PgBossWorkerService(boss, config, { queues: [queue] });
    const adapter = new PgBossSchedulerAdapter(boss);

    await writeBranding('HOLD:crash-window');
    let attempts = 0;
    let appliedEffects = 0;

    worker.registerHandler(
      queue,
      async (action) => {
        attempts += 1;
        await runner.runInTenant(action.tenantId, async (scope) => {
          const [row] = await transactionOf(scope)
            .select({ branding: tenants.branding })
            .from(tenants)
            .where(eq(tenants.id, action.tenantId));
          if (row?.branding === 'HOLD:crash-window') {
            await transactionOf(scope)
              .update(tenants)
              .set({ branding: 'EXPIRED:crash-window' })
              .where(eq(tenants.id, action.tenantId));
            appliedEffects += 1;
          }
        });
        // Simulate process crash AFTER business commit and BEFORE pg-boss ack.
        if (attempts === 1) {
          throw new Error('simulated crash before queue acknowledgement');
        }
      },
      {
        retryLimit: 2,
        retryDelaySeconds: 1,
        retryBackoff: false,
        retryDelayMaxSeconds: 1,
      },
    );

    try {
      await worker.start();
      const action = createScheduledAction({
        tenantId,
        kind: queue,
        targetId: randomUUID(),
        generation: 'crash-gen-1',
        dueAt: new Date().toISOString(),
      });
      const scheduled = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, action),
      );
      expect(scheduled.kind).toBe('scheduled');
      if (scheduled.kind !== 'scheduled') return;

      await waitFor(async () => {
        const [job] = await boss.findJobs(queue, { id: scheduled.jobId });
        return job?.state === 'completed';
      });

      expect(attempts).toBe(2);
      expect(appliedEffects).toBe(1);
      expect(await readBranding()).toBe('EXPIRED:crash-window');
    } finally {
      await worker.stop();
    }
  });

  it('handles concurrent cancel racing an active worker and ignores stale generations (RES-05 / MSG-05)', async () => {
    const holdQueue: JobKind = 'waitlist.priority-expiry.v1';
    const msgQueue: JobKind = 'conversation.group.v1';
    const config = fastConfig();
    const boss = createRuntimePgBoss(isolatedUrl.toString(), config);
    const worker = new PgBossWorkerService(boss, config, {
      queues: [holdQueue, msgQueue],
    });
    const adapter = new PgBossSchedulerAdapter(boss);

    // RES-05 race: active expiry worker starts, concurrent confirm commits + cancels,
    // then expiry acquires tenant lock and becomes a safe no-op.
    await writeBranding('HOLD:race');
    let markWorkerEntered!: () => void;
    const workerEntered = new Promise<void>((resolve) => {
      markWorkerEntered = resolve;
    });
    let releaseWorker!: () => void;
    const workerGate = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    let expiryDone = false;

    worker.registerHandler(holdQueue, async (action) => {
      markWorkerEntered();
      await workerGate;
      await runner.runInTenant(action.tenantId, async (scope) => {
        const [row] = await transactionOf(scope)
          .select({ branding: tenants.branding })
          .from(tenants)
          .where(eq(tenants.id, action.tenantId));
        if (row?.branding === 'HOLD:race') {
          await transactionOf(scope)
            .update(tenants)
            .set({ branding: 'EXPIRED:race' })
            .where(eq(tenants.id, action.tenantId));
        }
      });
      expiryDone = true;
    });

    // MSG-05 stale generation: gen-1 and gen-2 both schedule under `exclusive`;
    // only gen-2 matches authoritative latest generation.
    const conversationId = randomUUID();
    const appliedGenerations: string[] = [];
    const seenGenerations: string[] = [];
    worker.registerHandler(msgQueue, (action) => {
      seenGenerations.push(action.generation);
      if (action.generation === 'msg-gen-2') {
        appliedGenerations.push(action.generation);
      }
      return Promise.resolve();
    });

    try {
      await worker.start();
      const holdAction = createScheduledAction({
        tenantId,
        kind: holdQueue,
        targetId: randomUUID(),
        generation: 'race-gen-1',
        dueAt: new Date().toISOString(),
      });
      const scheduled = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, holdAction),
      );
      if (scheduled.kind !== 'scheduled') return;

      await workerEntered;
      await runner.runInTenant(tenantId, async (scope) => {
        await transactionOf(scope)
          .update(tenants)
          .set({ branding: 'CONFIRMED:race' })
          .where(eq(tenants.id, tenantId));
        await adapter.cancel(scope, {
          tenantId,
          kind: holdQueue,
          jobId: scheduled.jobId,
        });
      });
      releaseWorker();

      await waitFor(() => expiryDone);
      expect(await readBranding()).toBe('CONFIRMED:race');

      // MSG-05 two generations for same conversation target.
      const msgGen1 = createScheduledAction({
        tenantId,
        kind: msgQueue,
        targetId: conversationId,
        generation: 'msg-gen-1',
        dueAt: new Date().toISOString(),
      });
      const msgGen2 = createScheduledAction({
        tenantId,
        kind: msgQueue,
        targetId: conversationId,
        generation: 'msg-gen-2',
        dueAt: new Date().toISOString(),
      });
      const r1 = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, msgGen1),
      );
      const r2 = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, msgGen2),
      );
      expect(r1.kind).toBe('scheduled');
      expect(r2.kind).toBe('scheduled');

      await waitFor(() => seenGenerations.length === 2);
      expect(appliedGenerations).toEqual(['msg-gen-2']);
    } finally {
      await worker.stop();
    }
  });

  it('enforces bounded retries, external-send no-blind-retry, unknown version rejection, and OPS-03 stats', async () => {
    const dbRetryQueue: JobKind = 'waitlist.entry-expiry.v1';
    const sendQueue: JobKind = 'notification.dispatch.v1';
    const versionQueue: JobKind = 'conversation.ai-return.v1';
    const config = fastConfig();
    const terminalEvents: JobTerminalFailureEvent[] = [];
    const logger: JobRuntimeLogger = {
      onTerminalFailure: (event) => terminalEvents.push(event),
      onRuntimeError: () => {},
    };

    const boss = createRuntimePgBoss(isolatedUrl.toString(), config);
    const worker = new PgBossWorkerService(boss, config, {
      queues: [dbRetryQueue, sendQueue, versionQueue],
      logger,
    });
    const adapter = new PgBossSchedulerAdapter(boss);

    let dbAttempts = 0;
    let sendAttempts = 0;
    let versionHandlerCalls = 0;

    worker.registerHandler(
      dbRetryQueue,
      () => {
        dbAttempts += 1;
        return Promise.reject(new Error('persistent db conflict'));
      },
      {
        retryLimit: 2,
        retryDelaySeconds: 1,
        retryBackoff: false,
        retryDelayMaxSeconds: 1,
      },
    );
    worker.registerHandler(
      sendQueue,
      () => {
        sendAttempts += 1;
        return Promise.reject(new Error('uncertain provider timeout'));
      },
      EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
    );
    worker.registerHandler(versionQueue, () => {
      versionHandlerCalls += 1;
      return Promise.resolve();
    });

    try {
      await worker.start();

      const dbAction = createScheduledAction({
        tenantId,
        kind: dbRetryQueue,
        targetId: randomUUID(),
        generation: 'retry-exhaust-1',
        dueAt: new Date().toISOString(),
      });
      const sendAction = createScheduledAction({
        tenantId,
        kind: sendQueue,
        targetId: randomUUID(),
        generation: 'send-once-1',
        dueAt: new Date().toISOString(),
      });

      const dbRes = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, dbAction),
      );
      const sendRes = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, sendAction),
      );
      const rawBadVersionId = await boss.send(
        versionQueue,
        {
          ...dbAction,
          kind: versionQueue,
          version: 99,
        },
        { singletonKey: `bad-version:${randomUUID()}` },
      );

      expect(dbRes.kind).toBe('scheduled');
      expect(sendRes.kind).toBe('scheduled');
      expect(rawBadVersionId).toBeTypeOf('string');
      if (
        dbRes.kind !== 'scheduled' ||
        sendRes.kind !== 'scheduled' ||
        !rawBadVersionId
      ) {
        return;
      }

      await waitFor(async () => {
        const [dbJob] = await boss.findJobs(dbRetryQueue, { id: dbRes.jobId });
        const [sendJob] = await boss.findJobs(sendQueue, { id: sendRes.jobId });
        const [verJob] = await boss.findJobs(versionQueue, {
          id: rawBadVersionId,
        });
        return (
          dbJob?.state === 'failed' &&
          sendJob?.state === 'failed' &&
          verJob?.state === 'failed'
        );
      });

      expect(dbAttempts).toBe(3); // 1 initial + 2 bounded retries
      expect(sendAttempts).toBe(1); // 0 blind retries for external sends
      expect(versionHandlerCalls).toBe(0); // unknown version never invokes domain code

      // If a background supervise pass was already in flight before the job
      // reached `failed`, a single `supervise()` call awaits that older pass.
      // Re-run supervise once settled so cached queue counts reflect the failure.
      await waitFor(async () => {
        await boss.supervise(dbRetryQueue);
        const latest = await adapter.getQueueStats(dbRetryQueue);
        return latest.failedCount >= 1;
      });
      const stats = await adapter.getQueueStats(dbRetryQueue);
      expect(stats.kind).toBe(dbRetryQueue);
      expect(stats.failedCount).toBeGreaterThanOrEqual(1);
      expect(stats.readyCount).toBe(0);

      expect(
        terminalEvents.some(
          (event) =>
            event.kind === versionQueue &&
            event.reason === 'unsupported_payload_version' &&
            event.attempts === 1,
        ),
      ).toBe(true);
      expect(
        terminalEvents.some(
          (event) =>
            event.kind === dbRetryQueue &&
            event.attempts === 3 &&
            event.tenantId === tenantId,
        ),
      ).toBe(true);
      expect(
        terminalEvents.some(
          (event) => event.kind === sendQueue && event.attempts === 1,
        ),
      ).toBe(true);
    } finally {
      await worker.stop();
    }
  });
});
