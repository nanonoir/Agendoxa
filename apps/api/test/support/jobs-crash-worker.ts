// Node 24 runs this test-only child directly. It uses the real pg-boss
// worker and a separate committed business transaction; no Vitest mocks.
import { createDatabase, runTransaction } from '@agendoxa/database';
import { sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';

const { JOB_TEST_DATABASE_URL, JOB_TEST_CRASH_BEFORE_ACK } = process.env;
if (!JOB_TEST_DATABASE_URL || !process.send) {
  throw new Error(
    'The crash worker requires an isolated test database and IPC',
  );
}
const crashBeforeAck = JOB_TEST_CRASH_BEFORE_ACK === 'true';
const queue = 'booking.correction-expiry.v1';
const connection = createDatabase(JOB_TEST_DATABASE_URL);
const boss = new PgBoss({
  connectionString: JOB_TEST_DATABASE_URL,
  max: 2,
  migrate: false,
  createSchema: false,
  schedule: false,
  // Only the replacement may reclaim an abandoned job.
  supervise: !crashBeforeAck,
  superviseIntervalSeconds: 1,
  monitorIntervalSeconds: 1,
  persistQueueStats: false,
  reindex: false,
});

let stopping = false;
async function shutdown(failed: boolean): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await boss.stop({ graceful: true, timeout: 2_000 });
  } catch {
    failed = true;
  } finally {
    await connection.close().catch(() => {
      failed = true;
    });
    process.exitCode = failed ? 1 : 0;
    if (process.connected) process.disconnect?.();
  }
}

boss.on('error', () => {
  void shutdown(true);
});
process.once('message', (message) => {
  if (message === 'stop') void shutdown(false);
});
process.once('disconnect', () => {
  void shutdown(false);
});

try {
  await boss.start();
  await boss.work<{ tenantId: string; targetId: string; generation: string }>(
    queue,
    { batchSize: 1, pollingIntervalSeconds: 0.5 },
    async ([job]) => {
      if (!job) return;
      const { tenantId, targetId, generation } = job.data;
      await runTransaction(connection.pool, async (tx) => {
        // Lock the tenant before the authoritative resource, as the API does.
        const tenant = await tx.execute(
          sql`SELECT id FROM tenants WHERE id = ${tenantId} FOR UPDATE`,
        );
        if (tenant.rows.length !== 1) throw new Error('Unknown test tenant');
        // Count actual deliveries in PostgreSQL, but apply the effect only
        // once for the current generation, even in a replacement process.
        const state = await tx.execute(sql`
          UPDATE jobs_crash_state
          SET deliveries = deliveries + 1, effects = CASE WHEN effects = 0 THEN 1 ELSE effects END
          WHERE tenant_id = ${tenantId} AND target_id = ${targetId} AND generation = ${generation}
          RETURNING effects
        `);
        if (state.rows.length !== 1) throw new Error('Stale test job');
      });
      if (crashBeforeAck) {
        process.send?.('committed');
        // Deliberately never return: a successful return would ACK the job.
        await new Promise<never>(() => {});
      }
    },
  );
} catch {
  await shutdown(true);
}
