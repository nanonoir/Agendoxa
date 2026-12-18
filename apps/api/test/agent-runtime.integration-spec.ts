import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Test } from '@nestjs/testing';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  ConversationRuntimeFacade,
  type ConversationBatch,
} from '../src/modules/agent/index.js';
import { DurableAgentModule } from '../src/modules/agent/durable-agent.module.js';
import {
  DurableConversationRuntime,
  type DurableRuntimeOptions,
} from '../src/modules/agent/runtime/durable-conversation-runtime.js';
import { provisionAgentCheckpoints } from '../src/modules/agent/infrastructure/checkpoints/provision-agent-checkpoints.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { GraphConversationRuntime } from '../src/modules/agent/runtime/conversation-graph.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import { CentralizedCustomerToolExecutor } from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import { FakeServiceCatalogReadPort } from './doubles/agent-read-facades.double.js';
import { createAgentCheckpointDatabase } from './fixtures/agent-checkpoint-database.js';
import { gate } from './fixtures/gate.js';

const profile = {
  provider: 'fake',
  model: 'scripted-v1',
  profile: 'tools',
};
const SERVICE_ID = '99999999-9999-4999-8999-999999999991';
const RESOURCE_ID = '88888888-8888-4888-8888-888888888881';
const unavailable = { kind: 'failed', failure: { code: 'unavailable' } };
const timeout = { kind: 'failed', failure: { code: 'timeout' } };
let fixture: Awaited<ReturnType<typeof createAgentCheckpointDatabase>>;

function freshBatch(): ConversationBatch {
  const messageIds = [randomUUID()];
  return {
    version: 1,
    batchId: randomUUID(),
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    messageIds,
    context: {
      tenantId: randomUUID(),
      conversationId: randomUUID(),
      connectionId: randomUUID(),
      requesterId: randomUUID(),
      sourceMessageIds: messageIds,
      controlRevision: 'current',
    },
  };
}

beforeAll(async () => {
  fixture = await createAgentCheckpointDatabase();
  await provisionAgentCheckpoints(fixture.provision, fixture.role);
});
afterAll(async () => {
  await fixture?.close();
});

async function openRuntime(
  model = new ScriptedModel(),
  control: DurableRuntimeOptions['control'] = () => true,
  authorizePurge?: DurableRuntimeOptions['authorizePurge'],
  resolvePendingBatch?: DurableRuntimeOptions['resolvePendingBatch'],
  authorizedBatches: readonly ConversationBatch[] = [],
) {
  const ids = new Map<string, string>();
  const prepareDraft = vi.fn(
    (batch: ConversationBatch) => ids.get(batch.batchId) ?? null,
  );
  const tools = new CentralizedCustomerToolExecutor({
    authority: new FakeCustomerAuthorityResolver(
      authorizedBatches.map((batch) => ({
        tenantId: batch.context.tenantId,
        connectionId: batch.context.connectionId,
        scope: { kind: 'GENERAL' as const },
        activeRequesters: [batch.context.requesterId],
      })),
    ),
    ports: {
      serviceCatalog: new FakeServiceCatalogReadPort(
        authorizedBatches.map((batch) => ({
          tenantId: batch.context.tenantId,
          id: SERVICE_ID,
          name: 'Corte',
          durationMinutes: 30,
          price: '8000.00',
          active: true,
          compatibleResourceIds: [RESOURCE_ID],
        })),
      ),
    },
  });
  const ref = await Test.createTestingModule({
    imports: [
      DurableAgentModule.register({
        connectionString: fixture.runtime,
        profile,
        model,
        tools,
        control,
        authorizePurge,
        resolvePendingBatch,
        artifacts: { prepareDraft, prepareSummary: () => null },
      }),
    ],
  }).compile();
  return {
    ids,
    prepareDraft,
    tools,
    run: ref.get(ConversationRuntimeFacade),
    durable: ref.get(DurableConversationRuntime),
    close: () => ref.close(),
  };
}

async function reach(barrier: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      barrier,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Model barrier was not reached')),
          5_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function invokeWorker(
  batch: ConversationBatch,
  mode: 'pause' | 'recover' | 'crash' | 'crash-input',
) {
  const worker = fileURLToPath(
    new URL('./fixtures/agent-runtime-worker.ts', import.meta.url),
  );
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', worker],
    {
      env: {
        ...process.env,
        AGENT_TEST_DATABASE: fixture.runtime,
        AGENT_TEST_BATCH: JSON.stringify(batch),
        AGENT_TEST_MODE: mode,
      },
      timeout: 10_000,
    },
  );
  return JSON.parse(stdout) as unknown;
}

it('recovers from an intermediate checkpoint in a fresh OS process', async () => {
  const batch = freshBatch();
  const first = await invokeWorker(batch, 'pause'); // A fully exited.
  expect(first).toMatchObject({ outcome: unavailable, modelCalls: 1 });
  const saved = PostgresSaver.fromConnString(fixture.runtime, {
    schema: 'agent_checkpoints',
  });
  try {
    const inspect = new GraphConversationRuntime({
      checkpointer: saved,
      profile,
    });
    await expect(
      inspect.readThread(batch.context.tenantId, batch.context.conversationId),
    ).resolves.toMatchObject({
      next: ['executeTool'],
      values: {
        version: 3,
        batchId: batch.batchId,
        pendingTool: { name: 'listServices', arguments: {} },
        toolCalls: 0,
      },
    });
  } finally {
    await saved.end();
  }
  const second = await invokeWorker(batch, 'recover');
  expect(second).toMatchObject({
    outcome: { kind: 'reply_prepared', sourceMessageIds: batch.messageIds },
    modelCalls: 1,
    serviceCount: 1,
  });
  expect(second).not.toMatchObject({ pid: (first as { pid: number }).pid });
}, 25_000);

it('recovers pending writes after process death before the next checkpoint', async () => {
  const batch = freshBatch();
  await expect(invokeWorker(batch, 'crash')).rejects.toMatchObject({
    code: 71,
  });
  const saver = PostgresSaver.fromConnString(fixture.runtime, {
    schema: 'agent_checkpoints',
  });
  try {
    const { tenantId, conversationId } = batch.context;
    const tuple = await saver.getTuple({
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
      },
    });
    expect(tuple?.checkpoint.channel_values.route).toBe('run');
    expect(tuple?.pendingWrites).toContainEqual([
      expect.any(String),
      'route',
      'tool',
    ]);
  } finally {
    await saver.end();
  }
  await expect(invokeWorker(batch, 'recover')).resolves.toMatchObject({
    outcome: { kind: 'reply_prepared', sourceMessageIds: batch.messageIds },
    modelCalls: 1,
    serviceCount: 1,
  });
}, 25_000);

it('recovers when the input checkpoint is the last one a dead process saved', async () => {
  const batch = freshBatch();
  await expect(invokeWorker(batch, 'crash-input')).rejects.toMatchObject({
    code: 72,
  });
  const saver = PostgresSaver.fromConnString(fixture.runtime, {
    schema: 'agent_checkpoints',
  });
  try {
    const { tenantId, conversationId } = batch.context;
    const tuple = await saver.getTuple({
      configurable: {
        thread_id: conversationThreadKey(tenantId, conversationId),
      },
    });
    expect(tuple?.parentConfig).toBeUndefined();
    expect(tuple?.metadata).toMatchObject({
      source: 'input',
      agentBatchId: batch.batchId,
    });
    expect(tuple?.checkpoint.channel_values['__start__']).toMatchObject({
      batchId: batch.batchId,
      route: 'run',
    });
    expect(tuple?.checkpoint.channel_values).not.toHaveProperty('batchId');
    expect(tuple?.pendingWrites).toEqual([]);
  } finally {
    await saver.end();
  }
  const foreign = await openRuntime();
  try {
    await expect(
      foreign.durable.resume({
        ...batch,
        context: { ...batch.context, tenantId: randomUUID() },
      }),
    ).resolves.toEqual(unavailable);
    expect(foreign.prepareDraft).not.toHaveBeenCalled();
  } finally {
    await foreign.close();
  }
  await expect(invokeWorker(batch, 'recover')).resolves.toMatchObject({
    outcome: { kind: 'reply_prepared', sourceMessageIds: batch.messageIds },
    modelCalls: 2,
    serviceCount: 1,
    drafts: 1,
  });
  await expect(invokeWorker(batch, 'recover')).resolves.toMatchObject({
    outcome: unavailable,
    modelCalls: 0,
    drafts: 0,
  });
}, 35_000);

it('replaces a pending batch whose control revision has been retired', async () => {
  const old = freshBatch();
  await expect(invokeWorker(old, 'pause')).resolves.toMatchObject({
    outcome: unavailable,
  });
  const fresh = freshBatch();
  fresh.context = {
    ...old.context,
    controlRevision: 'new-generation',
    sourceMessageIds: fresh.messageIds,
  };
  const model = new ScriptedModel();
  const runtime = await openRuntime(
    model,
    ({ controlRevision, tenantId, connectionId, conversationId }) =>
      controlRevision === 'new-generation' &&
      tenantId === fresh.context.tenantId &&
      connectionId === fresh.context.connectionId &&
      conversationId === fresh.context.conversationId,
    undefined,
    ({ batchId }) => (batchId === old.batchId ? old : undefined),
    [fresh],
  );
  runtime.ids.set(fresh.batchId, randomUUID());
  try {
    await expect(runtime.durable.resume(old)).resolves.toEqual({
      kind: 'superseded',
    });
    await expect(runtime.run.runBatch(fresh)).resolves.toMatchObject({
      kind: 'reply_prepared',
      sourceMessageIds: fresh.messageIds,
    });
    expect(runtime.prepareDraft).toHaveBeenCalledExactlyOnceWith(fresh, {
      kind: 'ok',
      tool: 'listServices',
      value: {
        items: [
          {
            id: SERVICE_ID,
            name: 'Corte',
            durationMinutes: 30,
            price: '8000.00',
          },
        ],
      },
    });
    expect(model.calls).toBe(2);
  } finally {
    await runtime.close();
  }
}, 20_000);

it('admits independent conversations while holding the first thread, but fences duplicates and purge', async () => {
  const model = new ScriptedModel();
  const gates = Array.from({ length: 3 }, () => ({
    entered: gate(),
    release: gate(),
  }));
  const interpret = vi.spyOn(model, 'interpret');
  for (const gate of gates) {
    interpret.mockImplementationOnce(async () => {
      gate.entered.resolve();
      await gate.release.promise;
      return { kind: 'reply' };
    });
  }
  let live = true;
  const first = freshBatch();
  const runtime = await openRuntime(
    model,
    () => live,
    (scope) =>
      scope.tenantId === first.context.tenantId &&
      scope.conversationId === first.context.conversationId,
    undefined,
    [first],
  );
  const sameTenant = freshBatch();
  sameTenant.context.tenantId = first.context.tenantId;
  const otherTenant = freshBatch();
  otherTenant.context.conversationId = first.context.conversationId;
  const open = [first, sameTenant, otherTenant];
  for (const batch of open) runtime.ids.set(batch.batchId, randomUUID());
  const active: Promise<unknown>[] = [];
  try {
    active.push(runtime.run.runBatch(first));
    await reach(
      gates[0]?.entered.promise ?? Promise.reject(new Error('Missing barrier')),
    );
    active.push(
      runtime.run.runBatch(sameTenant),
      runtime.run.runBatch(otherTenant),
    );
    await reach(Promise.all(gates.map((gate) => gate.entered.promise)));
    // All three reached the model before releasing any gate.
    await expect(runtime.run.runBatch(first)).resolves.toEqual(unavailable);
    await expect(
      runtime.run.runBatch({ ...first, batchId: randomUUID() }),
    ).resolves.toEqual(unavailable);
    await expect(runtime.durable.purge(first.context)).rejects.toMatchObject({
      reason: 'busy',
    });
    for (const gate of gates) gate.release.resolve();
    const results = await Promise.all(active);
    for (const [index, batch] of open.entries()) {
      expect(results[index]).toEqual({
        kind: 'reply_prepared',
        draftId: runtime.ids.get(batch.batchId),
        sourceMessageIds: batch.messageIds,
        conversational: true,
      });
    }
    await expect(runtime.run.runBatch(first)).resolves.toEqual(unavailable);
    expect(interpret).toHaveBeenCalledTimes(3);
    const newer = { ...first, batchId: randomUUID() };
    runtime.ids.set(newer.batchId, randomUUID());
    await expect(runtime.run.runBatch(newer)).resolves.toMatchObject({
      kind: 'reply_prepared',
    });
    await expect(runtime.run.runBatch(first)).resolves.toEqual({
      kind: 'superseded',
    });
    expect(interpret).toHaveBeenCalledTimes(5);
    const admin = new pg.Pool({ connectionString: fixture.provision });
    try {
      const keys = open.map(({ context }) =>
        conversationThreadKey(context.tenantId, context.conversationId),
      );
      const tableCounts = async () => {
        const counts = [];
        for (const table of [
          'checkpoints',
          'checkpoint_blobs',
          'checkpoint_writes',
        ]) {
          const { rows } = await admin.query<{
            thread_id: string;
            count: number;
          }>(
            `SELECT thread_id, count(*)::int AS count FROM agent_checkpoints.${table}
             WHERE thread_id = ANY($1) GROUP BY thread_id ORDER BY thread_id`,
            [keys],
          );
          expect(rows.every(({ count }) => count > 0)).toBe(true);
          counts.push(rows);
        }
        return counts;
      };
      const before = await tableCounts();
      for (const rows of before) {
        expect(rows.map(({ thread_id }) => thread_id)).toEqual(
          [...keys].sort(),
        );
      }
      await expect(
        runtime.durable.purge(first.context),
      ).resolves.toBeUndefined();
      await expect(
        runtime.durable.purge(first.context),
      ).resolves.toBeUndefined();
      await expect(
        runtime.durable.purge(otherTenant.context),
      ).rejects.toMatchObject({
        reason: 'unauthorized',
      });
      await expect(runtime.durable.resume(first)).resolves.toEqual(unavailable);
      expect(await tableCounts()).toEqual(
        before.map((rows) =>
          rows.filter(({ thread_id }) => thread_id !== keys[0]),
        ),
      );
    } finally {
      await admin.end();
    }
    live = false;
    await expect(runtime.run.runBatch(first)).resolves.toEqual({
      kind: 'superseded',
    });
    expect(interpret).toHaveBeenCalledTimes(5);
  } finally {
    for (const gate of gates) gate.release.resolve();
    await Promise.allSettled(active);
    await runtime.close();
  }
}, 15_000);

it('holds the thread until pending writes drain after a PostgreSQL checkpoint write loses its connection', async () => {
  const owner = new pg.Pool({ connectionString: fixture.provision });
  const pool = new pg.Pool({
    connectionString: fixture.runtime,
    application_name: 'agt-checkpoint-cut-test',
  });
  pool.on('error', () => undefined);
  const lock = await owner.connect();
  const pending = gate();
  const release = gate();
  const lost = gate();
  class CutSaver extends PostgresSaver {
    override async put(...args: Parameters<PostgresSaver['put']>) {
      if (args[2].source === 'input') {
        const saved = await super.put(...args);
        // Block the next checkpoint INSERT, not the reads or pending writes.
        await lock.query('BEGIN');
        await lock.query(
          'LOCK TABLE agent_checkpoints.checkpoints IN SHARE MODE',
        );
        return saved;
      }
      try {
        return await super.put(...args);
      } catch (error) {
        lost.resolve();
        throw error;
      }
    }

    override async putWrites(...args: Parameters<PostgresSaver['putWrites']>) {
      pending.resolve();
      await release.promise;
      return super.putWrites(...args);
    }
  }
  const prepareDraft = vi.fn(() => randomUUID());
  const finished = vi.fn();
  const runtime = new DurableConversationRuntime({
    resources: {
      saver: new CutSaver(pool, undefined, { schema: 'agent_checkpoints' }),
      close: () => pool.end(),
    },
    profile,
    control: () => true,
    authorizePurge: () => true,
    artifacts: { prepareDraft, prepareSummary: () => null },
  });
  const batch = freshBatch();
  const work = runtime.execute(batch).finally(finished);
  try {
    await reach(pending.promise);
    const until = Date.now() + 5_000;
    let pid: number | undefined;
    while (pid === undefined && Date.now() < until) {
      const { rows } = await owner.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity WHERE datname = current_database()
         AND application_name = 'agt-checkpoint-cut-test' AND wait_event_type = 'Lock'
         AND query LIKE '%INSERT INTO%checkpoints%'`,
      );
      pid = rows[0]?.pid;
    }
    expect(pid).toBeDefined();
    const { rows } = await owner.query<{ terminated: boolean }>(
      'SELECT pg_terminate_backend($1) AS terminated',
      [pid],
    );
    expect(rows[0]?.terminated).toBe(true);
    await reach(lost.promise);
    expect(finished).not.toHaveBeenCalled();
    await expect(runtime.purge(batch.context)).rejects.toMatchObject({
      reason: 'busy',
    });
    await expect(runtime.execute(batch)).resolves.toEqual(unavailable);
    expect(prepareDraft).not.toHaveBeenCalled();
    release.resolve();
    await expect(work).resolves.toEqual(unavailable);
    const thread = conversationThreadKey(
      batch.context.tenantId,
      batch.context.conversationId,
    );
    const writes = await owner.query(
      'SELECT 1 FROM agent_checkpoints.checkpoint_writes WHERE thread_id = $1',
      [thread],
    );
    expect(writes.rowCount).toBeGreaterThan(0);
    expect(prepareDraft).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await lock.query('ROLLBACK').finally(() => lock.release());
    await Promise.allSettled([work]);
    await Promise.all([runtime.shutdown(), owner.end()]);
  }
}, 15_000);

it('rejects late results and holds the thread through cancellation', async () => {
  const model = new ScriptedModel();
  const entered = gate();
  const release = gate();
  vi.spyOn(model, 'interpret').mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return { kind: 'reply' };
  });
  const runtime = await openRuntime(model);
  const abort = new AbortController();
  const batch = freshBatch();
  const work = runtime.run.runBatch(batch, abort.signal);
  try {
    await reach(entered.promise);
    abort.abort();
    await expect(runtime.run.runBatch(batch)).resolves.toEqual(unavailable);
    release.resolve();
    await expect(work).resolves.toEqual(timeout);
    expect(runtime.prepareDraft).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await Promise.allSettled([work]);
    await runtime.close();
  }
}, 15_000);

it('holds the same thread during connection loss and recovers after PostgreSQL returns', async () => {
  const model = new ScriptedModel();
  const entered = gate();
  const release = gate();
  const interpret = vi
    .spyOn(model, 'interpret')
    .mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { kind: 'reply' };
    });
  const batch = freshBatch();
  const runtime = await openRuntime(model, () => true, undefined, undefined, [
    batch,
  ]);
  runtime.ids.set(batch.batchId, randomUUID());
  const owner = new pg.Pool({ connectionString: fixture.provision });
  const work = runtime.run.runBatch(batch);
  try {
    await reach(entered.promise);
    // Only the synthetic role/connections of this disposable database are touched.
    await owner.query(`ALTER ROLE "${fixture.role}" NOLOGIN`);
    const terminated = await owner.query<{ stopped: boolean }>(
      'SELECT pg_terminate_backend(pid, 3000) AS stopped FROM pg_stat_activity WHERE datname = current_database() AND usename = $1',
      [fixture.role],
    );
    expect(terminated.rows.some(({ stopped }) => stopped)).toBe(true);
    await expect(runtime.run.runBatch(batch)).resolves.toEqual(unavailable);
    expect(interpret).toHaveBeenCalledOnce();
    release.resolve();
    await expect(work).resolves.toEqual(unavailable);
    // The reasoning checkpoint was lost, so the reply step never started.
    expect(runtime.prepareDraft).not.toHaveBeenCalled();
    await owner.query(`ALTER ROLE "${fixture.role}" LOGIN`);
    await expect(runtime.run.runBatch(batch)).resolves.toMatchObject({
      kind: 'reply_prepared',
      draftId: runtime.ids.get(batch.batchId),
    });
  } finally {
    release.resolve();
    await Promise.allSettled([work]);
    await owner.query(`ALTER ROLE "${fixture.role}" LOGIN`);
    await Promise.allSettled([owner.end(), runtime.close()]);
  }
}, 15_000);

it.each([false, true])(
  'rejects legacy v1 checkpoints in PostgreSQL (retired: %s)',
  async (retired) => {
    const legacy = freshBatch();
    const threadId = conversationThreadKey(
      legacy.context.tenantId,
      legacy.context.conversationId,
    );
    const saver = PostgresSaver.fromConnString(fixture.runtime, {
      schema: 'agent_checkpoints',
    });
    try {
      const config = {
        configurable: { thread_id: threadId, checkpoint_ns: '' },
      };
      const newVersions = {
        version: 1,
        batchId: 1,
        controlRevision: 1,
        deadlineMs: 1,
        route: 1,
        operands: 1,
        'branch:to:tool': 1,
      };
      const saved = await saver.put(
        config,
        {
          v: 4,
          id: '1ef00000-0000-4000-8000-000000000001',
          ts: new Date().toISOString(),
          channel_values: {
            version: 1,
            batchId: legacy.batchId,
            controlRevision: legacy.context.controlRevision,
            deadlineMs: Date.now() + 60_000,
            route: 'tool',
            operands: [2, 3],
          },
          channel_versions: newVersions,
          versions_seen: {},
        },
        {
          source: retired ? 'update' : 'loop',
          step: 1,
          parents: {},
          agentBatchId: legacy.batchId,
          ...(retired ? { agentRetiredBatchId: legacy.batchId } : {}),
        } as Parameters<PostgresSaver['put']>[2],
        newVersions,
      );
      if (!retired)
        await saver.putWrites(saved, [['route', 'tool']], 'legacy-v1-task');
    } finally {
      await saver.end();
    }

    const model = new ScriptedModel();
    const newer = freshBatch();
    newer.context = {
      ...legacy.context,
      sourceMessageIds: newer.messageIds,
    };
    const runtime = await openRuntime(
      model,
      () => true,
      (scope) =>
        scope.tenantId === legacy.context.tenantId &&
        scope.conversationId === legacy.context.conversationId,
      ({ batchId }) => (batchId === legacy.batchId ? legacy : undefined),
      [legacy, newer],
    );
    const executeTool = vi.spyOn(runtime.tools, 'execute');
    runtime.ids.set(legacy.batchId, randomUUID());
    runtime.ids.set(newer.batchId, randomUUID());
    const inspect = PostgresSaver.fromConnString(fixture.runtime, {
      schema: 'agent_checkpoints',
    });
    const config = { configurable: { thread_id: threadId, checkpoint_ns: '' } };
    try {
      const before = await inspect.getTuple(config);
      expect(before?.checkpoint.channel_values.version).toBe(1);
      if (retired)
        expect(before?.metadata).toMatchObject({
          source: 'update',
          agentBatchId: legacy.batchId,
          agentRetiredBatchId: legacy.batchId,
        });
      await expect(runtime.durable.resume(legacy)).resolves.toEqual(
        unavailable,
      );
      await expect(runtime.run.runBatch(legacy)).resolves.toEqual(unavailable);
      await expect(runtime.run.runBatch(newer)).resolves.toEqual(unavailable);
      expect(model.calls).toBe(0);
      expect(executeTool).not.toHaveBeenCalled();
      expect(runtime.prepareDraft).not.toHaveBeenCalled();
      await expect(inspect.getTuple(config)).resolves.toEqual(before);
      await runtime.durable.purge(legacy.context);
      await expect(runtime.run.runBatch(newer)).resolves.toMatchObject({
        kind: 'reply_prepared',
        draftId: runtime.ids.get(newer.batchId),
        sourceMessageIds: newer.messageIds,
      });
      expect(model.calls).toBe(2);
      expect(executeTool).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all([inspect.end(), runtime.close()]);
    }
  },
  15_000,
);
