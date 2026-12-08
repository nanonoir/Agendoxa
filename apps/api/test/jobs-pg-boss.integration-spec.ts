// Full real PostgreSQL 18 integration test suite for JOB-01 (Iterations 3–4,
// ADR-0005). Proves restart durability, post-commit/pre-ack crash recovery with
// one persisted effect, concurrent cancel & stale-generation races (RES-05 /
// MSG-05), bounded retries & observable terminal failures (OPS-03), unknown
// payload version rejection, external-send no-blind-retry override, reconciler
// hook, and non-DDL runtime privilege separation (D4).
import { fork, spawnSync } from 'node:child_process';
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
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import {
  createScheduledAction,
  EXTERNAL_SEND_NO_BLIND_RETRY_POLICY,
  type JobKind,
  type JobTerminalFailureEvent,
  type QueueHealthSnapshot,
} from '../src/platform/jobs/index.js';
import { migrateJobsSchema } from '../src/platform/jobs/pg-boss-bootstrap.js';
import {
  buildExclusiveQueueOptions,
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
    JOBS_ENABLED: 'true',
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

function launchCrashWorker(crashBeforeAck: boolean) {
  const child = fork(
    fileURLToPath(new URL('./support/jobs-crash-worker.ts', import.meta.url)),
    {
      execArgv: [],
      env: {
        JOB_TEST_DATABASE_URL: isolatedUrl.toString(),
        JOB_TEST_CRASH_BEFORE_ACK: String(crashBeforeAck),
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  let committed = false;
  let exited = false;
  const exit = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
    child.once('error', () => {
      if (child.pid === undefined) {
        exited = true;
        resolve({ code: 1, signal: null });
      }
    });
  });
  child.on('message', (message) => {
    if (message === 'committed') committed = true;
  });
  return {
    async waitForCommit() {
      await waitFor(() => {
        if (exited)
          throw new Error('Test worker exited before reporting its commit');
        return committed;
      }, 5_000);
    },
    async terminate(graceful = false) {
      if (!exited && graceful && child.connected) {
        child.send('stop', () => {});
        try {
          await waitFor(() => exited, 3_000);
          return await exit;
        } catch {
          // Fall through to guaranteed process cleanup if graceful exit stalls.
        }
      }
      if (!exited) child.kill('SIGKILL');
      await waitFor(() => exited, 3_000);
      return exit;
    },
  };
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
    try {
      await connection?.close();
    } finally {
      try {
        if (created) {
          await admin.pool.query(
            `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
          );
        }
      } finally {
        try {
          if (roleCreated)
            await admin.pool.query(`DROP ROLE IF EXISTS "${runtimeRole}"`);
        } finally {
          await admin.close();
        }
      }
    }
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

    const dueAt = new Date(Date.now() + 1_200).toISOString();
    const action = createScheduledAction({
      tenantId,
      kind: queue,
      targetId: randomUUID(),
      generation: 'restart-gen-1',
      dueAt,
    });
    const scheduled = await (async () => {
      try {
        await worker1.start();
        return await runner.runInTenant(tenantId, (scope) =>
          adapter1.enqueue(scope, action),
        );
      } finally {
        await worker1.stop();
      }
    })();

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
      if (scheduled.kind !== 'scheduled')
        throw new Error('Expected a delayed job');
      let completedAt = 0;
      await waitFor(async () => {
        const [job] = await boss2.findJobs(queue, { id: scheduled.jobId });
        if (job?.state !== 'completed' || !job.completedOn) return false;
        completedAt = job.completedOn.getTime();
        return true;
      });
      expect(await readBranding()).toBe('EXPIRED:restart');
      // Regression check (D4): supervision and queue stats under the non-DDL
      // runtime role must succeed with zero DDL (no CREATE/DROP PARTITION or REINDEX).
      const statsAdapter = new PgBossSchedulerAdapter(boss2);
      let runtimeStats: QueueHealthSnapshot | undefined;
      await waitFor(async () => {
        await boss2.supervise(queue);
        const snapshot = await statsAdapter.getQueueStats(queue);
        if (
          Date.parse(snapshot.capturedAt) < completedAt ||
          snapshot.activeCount !== 0
        )
          return false;
        runtimeStats = snapshot;
        return true;
      });
      expect(runtimeStats).toMatchObject({ kind: queue, readyCount: 0 });
    } finally {
      await worker2.stop();
    }
  });

  it('recovers after a crash between business commit and queue ack with exactly one persisted effect', async () => {
    const queue: JobKind = 'booking.correction-expiry.v1';
    const config = { ...fastConfig(), expireInSeconds: 8 };
    const producer = new PgBoss({
      connectionString: isolatedUrl.toString(),
      migrate: false,
      createSchema: false,
      supervise: false,
      schedule: false,
    });
    const adapter = new PgBossSchedulerAdapter(producer);
    const targetId = randomUUID();
    const generation = 'crash-gen-1';
    let first: ReturnType<typeof launchCrashWorker> | undefined;
    let second: ReturnType<typeof launchCrashWorker> | undefined;
    await connection.pool.query(`
      CREATE TABLE jobs_crash_state (
        tenant_id uuid NOT NULL, target_id uuid NOT NULL, generation text NOT NULL,
        deliveries integer NOT NULL DEFAULT 0, effects integer NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, target_id)
      )
    `);
    await connection.pool.query(
      'INSERT INTO jobs_crash_state (tenant_id, target_id, generation) VALUES ($1, $2, $3)',
      [tenantId, targetId, generation],
    );
    const readEffect = async () => {
      const { rows } = await connection.pool.query<{
        deliveries: number;
        effects: number;
      }>(
        'SELECT deliveries, effects FROM jobs_crash_state WHERE tenant_id = $1 AND target_id = $2',
        [tenantId, targetId],
      );
      return rows;
    };
    try {
      await producer.start();
      await producer.createQueue(
        queue,
        buildExclusiveQueueOptions(queue, config, {
          retryLimit: 2,
          retryDelaySeconds: 0,
          retryBackoff: false,
          retryDelayMaxSeconds: 0,
        }),
      );
      const action = createScheduledAction({
        tenantId,
        kind: queue,
        targetId,
        generation,
        dueAt: new Date().toISOString(),
      });
      const scheduled = await runner.runInTenant(tenantId, (scope) =>
        adapter.enqueue(scope, action),
      );
      if (scheduled.kind !== 'scheduled')
        throw new Error('Expected a crash test job');
      const readJob = async () =>
        (await producer.findJobs(queue, { id: scheduled.jobId }))[0];

      first = launchCrashWorker(true);
      await first.waitForCommit();
      expect(await first.terminate()).toEqual({
        code: null,
        signal: 'SIGKILL',
      });
      expect(await readEffect()).toEqual([{ deliveries: 1, effects: 1 }]);
      expect(await readJob()).toMatchObject({
        state: 'active',
        retryCount: 0,
        completedOn: null,
      });

      second = launchCrashWorker(false);
      // No fail/resume or manual expiry call: pg-boss maintenance in the
      // replacement observes the expired active job and performs redelivery.
      await waitFor(
        async () => (await readJob())?.state === 'completed',
        17_000,
      );
      expect(await readJob()).toMatchObject({
        state: 'completed',
        retryCount: 1,
      });
      expect(await readEffect()).toEqual([{ deliveries: 2, effects: 1 }]);
      expect(await second.terminate(true)).toEqual({ code: 0, signal: null });
    } finally {
      try {
        await Promise.all([first?.terminate(), second?.terminate()]);
      } finally {
        await producer.stop({ graceful: true, timeout: 2_000 });
      }
    }
  }, 30_000);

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
    let workerEntered = false;
    let releaseWorker!: () => void;
    const workerGate = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    let expiryDone = false;

    worker.registerHandler(holdQueue, async (action) => {
      workerEntered = true;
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

      await waitFor(() => workerEntered);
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
      releaseWorker();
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
