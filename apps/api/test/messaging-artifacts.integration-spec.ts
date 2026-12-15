// Real PostgreSQL 18 evidence for AGT-02 I11, first cut: durable drafts and
// handoff summaries, exact recovery, isolation and no generic fallbacks.
// The runtime uses an in-memory saver on purpose: artifacts do not depend on it.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  channelConnections,
  channelExternalIdentities,
  conversationArtifacts,
  conversationBatches,
  conversations,
  messages,
  createDatabase,
  customers,
  type DatabaseConnection,
  tenants,
} from '@agendoxa/database';
import { MemorySaver } from '@langchain/langgraph';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ConversationBatch,
  ConversationRuntimePort,
} from '../src/modules/agent/conversation-runtime.js';
import { GraphConversationRuntime } from '../src/modules/agent/runtime/conversation-graph.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import { DrizzleConversationArtifactRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-artifact.repository.js';
import { DrizzleCustomerDeletionRequestRecorder } from '../src/modules/customers/adapters/out/persistence/drizzle-customer-deletion-request-recorder.js';
import { DrizzleMessagingIntakeRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-messaging-intake.repository.js';
import { DrizzleTenantGuard } from '../src/modules/tenants/adapters/out/persistence/drizzle-tenant-guard.js';
import { DrizzleConfirmationEvidence } from '../src/modules/messaging/adapters/out/persistence/drizzle-confirmation-evidence.js';
import { DrizzleConversationConfirmationRepository } from '../src/modules/messaging/adapters/out/persistence/drizzle-conversation-confirmation.repository.js';
import { ConversationConfirmationService } from '../src/modules/messaging/application/use-cases/conversation-confirmation.service.js';
import type { HandoffControlsService } from '../src/modules/messaging/application/use-cases/handoff-controls.service.js';
import { MessagingWorkerService } from '../src/modules/messaging/application/use-cases/messaging-worker.service.js';
import type { OutboundDispatchService } from '../src/modules/messaging/application/use-cases/outbound-dispatch.service.js';
import { createScheduledAction } from '../src/platform/jobs/index.js';
import { DrizzleTransactionRunner } from '../src/platform/transactions/drizzle-transaction-runner.js';
import {
  ConversationOrchestrationService,
  MessagingArtifactStore,
} from '../src/workflows/messaging/conversation-orchestration.service.js';
import { HANDOFFS } from '../src/workflows/messaging/customer-reply.js';
import type { OperationNoticeConnector } from '../src/workflows/notifications/operation-notice-connector.js';
import { resolvePendingAgentBatch } from '../src/workflows/messaging/resolve-pending-agent-batch.js';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error(
    'DATABASE_URL_TEST must point to a dedicated database ending in _test.',
  );
}

const databaseName = `agendoxa_artifacts_it_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(testUrl);
isolatedUrl.pathname = `/${databaseName}`;

describe('durable conversation artifacts (PostgreSQL 18)', () => {
  const adminPool = new pg.Pool({ connectionString: testUrl, max: 1 });
  let database: DatabaseConnection;
  let transactions: DrizzleTransactionRunner;
  let created = false;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const migration = spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(
        new URL('../../../packages/database', import.meta.url),
      ),
      env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
      shell: process.platform === 'win32',
      encoding: 'utf8',
    });
    if (migration.status !== 0)
      throw new Error(migration.stderr || migration.stdout);
    database = createDatabase(isolatedUrl.toString());
    transactions = new DrizzleTransactionRunner(
      database.pool,
      new DrizzleTenantGuard(),
    );
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    if (created)
      await adminPool.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    await adminPool.end();
  });

  const newConfirmations = () =>
    new ConversationConfirmationService(
      new DrizzleMessagingIntakeRepository(database.db),
      new DrizzleConversationArtifactRepository(),
      new DrizzleConversationConfirmationRepository(),
      new DrizzleConfirmationEvidence(),
    );
  const newStore = () =>
    new MessagingArtifactStore(
      transactions,
      new DrizzleConversationArtifactRepository(),
      newConfirmations(),
    );

  /** One tenant with a conversation and a READY batch. */
  async function seedBatch(): Promise<ConversationBatch> {
    const tenantId = randomUUID();
    const connectionId = randomUUID();
    const identityId = randomUUID();
    const conversationId = randomUUID();
    const requesterId = randomUUID();
    const batchId = randomUUID();
    const messageIds = [randomUUID()];
    const deadlineAt = new Date(Date.now() + 30_000);
    await database.db.insert(tenants).values({
      id: tenantId,
      name: 'Negocio ficticio',
      slug: `artifacts-${tenantId}`,
      timezone: 'America/Argentina/Buenos_Aires',
      currency: 'ARS',
      aiEnabled: true,
    });
    await database.db
      .insert(customers)
      .values({ id: requesterId, tenantId, phone: null, fullName: null });
    await database.db.insert(channelConnections).values({
      id: connectionId,
      tenantId,
      label: 'Linea de prueba',
      providerInstanceKey: connectionId,
      phoneNumber: `+${Date.now()}${Math.floor(Math.random() * 90 + 10)}`,
      scopeKind: 'GENERAL',
      webhookCredentialRef: 'ref-test',
    });
    await database.db.insert(channelExternalIdentities).values({
      id: identityId,
      tenantId,
      connectionId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
    });
    await database.db.insert(conversations).values({
      id: conversationId,
      tenantId,
      connectionId,
      externalIdentityId: identityId,
      externalSenderId: 'sender@lid',
      customerId: requesterId,
    });
    await database.db.insert(conversationBatches).values({
      id: batchId,
      tenantId,
      connectionId,
      conversationId,
      inboundGeneration: 1,
      controlRevision: 'rev-1',
      messageIds,
      deadlineAt,
    });
    return {
      version: 1,
      batchId,
      messageIds,
      deadlineAt: deadlineAt.toISOString(),
      context: {
        tenantId,
        connectionId,
        conversationId,
        requesterId,
        sourceMessageIds: messageIds,
        controlRevision: 'rev-1',
      },
    };
  }

  const artifactsOf = (batch: ConversationBatch) =>
    database.db
      .select()
      .from(conversationArtifacts)
      .where(eq(conversationArtifacts.batchId, batch.batchId));

  const batchRow = async (batch: ConversationBatch) =>
    (
      await database.db
        .select()
        .from(conversationBatches)
        .where(eq(conversationBatches.id, batch.batchId))
    )[0];

  function orchestrate(runtime: ConversationRuntimePort) {
    const enqueueAiReplyInScope = vi.fn((..._args: unknown[]) =>
      Promise.resolve({ id: randomUUID() }),
    );
    const projectPending = vi.fn(() => Promise.resolve());
    const escalateToHumanInScope = vi.fn(() =>
      Promise.resolve({ handoffId: randomUUID() }),
    );
    const service = new ConversationOrchestrationService(
      null,
      transactions,
      new DrizzleMessagingIntakeRepository(database.db),
      {
        enqueue: () => Promise.reject(new Error('unexpected enqueue')),
        cancel: () => Promise.reject(new Error('unexpected cancel')),
      },
      runtime,
      { enqueueAiReplyInScope } as unknown as OutboundDispatchService,
      { escalateToHumanInScope } as unknown as HandoffControlsService,
      newStore(),
      newConfirmations(),
      { projectPending } as unknown as OperationNoticeConnector,
      new DrizzleCustomerDeletionRequestRecorder(),
    );
    const run = (batch: ConversationBatch) =>
      service.handleBatchReady(
        createScheduledAction({
          tenantId: batch.context.tenantId,
          kind: 'conversation.batch-ready.v1',
          targetId: batch.batchId,
          generation: '1',
          dueAt: new Date().toISOString(),
        }),
      );
    return {
      run,
      enqueueAiReplyInScope,
      escalateToHumanInScope,
      projectPending,
    };
  }

  function reconcile() {
    const enqueue = vi.fn(() =>
      Promise.resolve({ kind: 'already_scheduled' } as const),
    );
    const worker = new MessagingWorkerService(
      null,
      transactions,
      new DrizzleMessagingIntakeRepository(database.db),
      { enqueue, cancel: vi.fn() },
      {} as OutboundDispatchService,
      { record: vi.fn() },
      () => new Date(Date.now() + 121_000),
    );
    return { run: () => worker.reconcileDue(), enqueue };
  }

  function signal() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it('lists read receipts up to the batch, including unbatched messages', async () => {
    const batch = await seedBatch();
    const { tenantId, connectionId, conversationId } = batch.context;
    const base = Date.now() - 100_000;
    const message = (
      providerMessageId: string | null,
      second: number,
      direction: 'INBOUND' | 'OUTBOUND' = 'INBOUND',
      id: string = randomUUID(),
    ) => {
      const at = new Date(base + second * 1_000);
      return {
        id,
        tenantId,
        connectionId,
        conversationId,
        direction,
        authorKind: direction === 'INBOUND' ? 'CUSTOMER' : 'AI',
        technicalOrigin: 'test',
        authorshipEvidence: 'test',
        providerMessageId,
        contentKind: 'TEXT',
        receivedAt: at,
        timelinessInstant: at,
        timelinessBasis: 'RECEIVED_AT',
        occurredAt: at,
      } as const;
    };
    await database.db
      .insert(messages)
      .values([
        message(`${tenantId}-unclaimed`, 1),
        message(`${tenantId}-outbound`, 2, 'OUTBOUND'),
        message(null, 3),
        message(`${tenantId}-batch`, 4, 'INBOUND', batch.messageIds[0]),
        message(`${tenantId}-later`, 5),
      ]);
    const list = () =>
      transactions.runInTenant(tenantId, (scope) =>
        new DrizzleMessagingIntakeRepository(
          database.db,
        ).listInboundProviderMessageIds(
          scope,
          tenantId,
          conversationId,
          batch.messageIds,
        ),
      );

    await expect(list()).resolves.toEqual([
      `${tenantId}-batch`,
      `${tenantId}-unclaimed`,
    ]);

    await database.db
      .insert(messages)
      .values(
        Array.from({ length: 50 }, (_, index) =>
          message(`${tenantId}-old-${index}`, -index),
        ),
      );
    const bounded = await list();
    expect(bounded).toHaveLength(50);
    expect(bounded[0]).toBe(`${tenantId}-batch`);
  });

  it('fences an old finalizer while a recovered claim of the same batch is running', async () => {
    const batch = await seedBatch();
    const oldStarted = signal();
    const newStarted = signal();
    const oldRelease = signal();
    const newRelease = signal();
    const prepare = async (input: ConversationBatch) => {
      const draft = await newStore().prepareDraft(input, null);
      return {
        kind: 'reply_prepared' as const,
        draftId: draft!.id,
        sourceMessageIds: [...input.messageIds],
      };
    };
    const old = orchestrate({
      runBatch: async (input) => {
        oldStarted.resolve();
        await oldRelease.promise;
        return prepare(input);
      },
    });
    const recovered = orchestrate({
      runBatch: async (input) => {
        newStarted.resolve();
        await newRelease.promise;
        return prepare(input);
      },
    });
    const oldRun = old.run(batch);
    try {
      await Promise.race([oldStarted.promise, oldRun]);
      const first = await batchRow(batch);
      expect(first?.claimId).toEqual(expect.any(String));
      await reconcile().run();
      const recoveredRun = recovered.run(batch);
      try {
        await Promise.race([newStarted.promise, recoveredRun]);
        const second = await batchRow(batch);
        expect(second?.claimId).toEqual(expect.any(String));
        expect(second?.claimId).not.toBe(first?.claimId);
        oldRelease.resolve();
        await expect(oldRun).resolves.toEqual({ kind: 'superseded' });
        await expect(batchRow(batch)).resolves.toMatchObject({
          status: 'RUNNING',
          claimId: second?.claimId,
        });
      } finally {
        newRelease.resolve();
        await expect(recoveredRun).resolves.toMatchObject({
          kind: 'reply_prepared',
        });
      }
    } finally {
      oldRelease.resolve();
      await oldRun;
    }
    expect(old.enqueueAiReplyInScope).not.toHaveBeenCalled();
    expect(recovered.enqueueAiReplyInScope).toHaveBeenCalledOnce();
  });

  it.each(['before recovery', 'after recovery'])(
    'never reauthorizes a batch stranded after TX1 if takeover and handback occur %s',
    async (timing) => {
      const batch = await seedBatch();
      // Simulate a crash immediately after committing TX1, with no artifact.
      await transactions.runInTenant(batch.context.tenantId, async (scope) => {
        const intake = new DrizzleMessagingIntakeRepository(database.db);
        const { tenantId, conversationId } = batch.context;
        await intake.findConversationForUpdate(scope, tenantId, conversationId);
        const now = new Date();
        await intake.updateBatchStatus(scope, tenantId, batch.batchId, {
          status: 'RUNNING',
          claimId: randomUUID(),
          now,
        });
        await intake.updateConversationState(scope, tenantId, conversationId, {
          activeBatchId: batch.batchId,
          now,
        });
      });
      const recovery = reconcile();
      if (timing === 'after recovery') await recovery.run();
      const conversation = eq(conversations.id, batch.context.conversationId);
      await database.db
        .update(conversations)
        .set({
          controlRevision: 2,
          controlMode: 'HUMAN',
          handoffKind: 'TIMED',
          handoffExpiresAt: new Date(Date.now() + 900_000),
        })
        .where(conversation);
      await database.db
        .update(conversations)
        .set({
          controlRevision: 3,
          controlMode: 'AI',
          handoffKind: 'NONE',
          handoffExpiresAt: null,
        })
        .where(conversation);
      if (timing === 'before recovery') {
        await recovery.run();
        expect(recovery.enqueue).not.toHaveBeenCalled();
      }
      const runBatch = vi.fn();
      const recovered = orchestrate({ runBatch });
      await expect(recovered.run(batch)).resolves.toBeNull();
      expect(runBatch).not.toHaveBeenCalled();
      expect(recovered.enqueueAiReplyInScope).not.toHaveBeenCalled();
      expect(recovered.escalateToHumanInScope).not.toHaveBeenCalled();
      await expect(artifactsOf(batch)).resolves.toHaveLength(0);
      await expect(batchRow(batch)).resolves.toMatchObject({
        status: 'SUPERSEDED',
        controlRevision: 'rev-1',
        claimId: null,
      });
    },
  );

  it('returns the same stored content to concurrent and later attempts and never overwrites it', async () => {
    const batch = await seedBatch();
    const [first, second] = await Promise.all([
      newStore().prepareDraft(batch, null),
      newStore().prepareDraft(batch, null),
    ]);
    expect(first).toEqual({ id: expect.any(String), offeredSlots: [] });
    expect(second).toEqual(first);
    // A new process reads exactly what was written.
    const restarted = newStore();
    await expect(
      restarted.resolveReplyText({ batch, artifactId: first!.id }),
    ).resolves.toBe('Hola, ¿en qué te puedo ayudar?');
    // A different content for the same attempt is refused, not overwritten.
    await expect(
      restarted.prepareDraft(batch, {
        kind: 'ok',
        tool: 'listServices',
        value: { items: [] },
      }),
    ).resolves.toBeNull();
    // So is the same attempt rebuilt from different trusted input.
    await expect(
      restarted.prepareDraft({ ...batch, messageIds: [randomUUID()] }, null),
    ).resolves.toBeNull();
    const rows = await artifactsOf(batch);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe('Hola, ¿en qué te puedo ayudar?');
  });

  it('scopes reads by tenant, conversation, batch, kind and control revision', async () => {
    const batch = await seedBatch();
    const other = await seedBatch();
    const store = newStore();
    const { id: draftId } = (await store.prepareDraft(batch, null))!;
    const foreign: ConversationBatch[] = [
      other,
      {
        ...batch,
        context: { ...batch.context, tenantId: other.context.tenantId },
      },
      {
        ...batch,
        context: {
          ...batch.context,
          conversationId: other.context.conversationId,
        },
      },
      { ...batch, batchId: other.batchId },
      { ...batch, context: { ...batch.context, controlRevision: 'rev-2' } },
    ];
    for (const candidate of foreign)
      await expect(
        store.resolveReplyText({ batch: candidate, artifactId: draftId }),
      ).resolves.toBeNull();
    await expect(
      store.resolveSummaryText({ batch, artifactId: draftId }),
    ).resolves.toBeNull();
    // The database refuses an artifact pointing at another tenant's batch.
    await expect(
      store.prepareDraft({ ...batch, batchId: other.batchId }, null),
    ).rejects.toThrow();
    await expect(artifactsOf(other)).resolves.toEqual([]);
  });

  it('recovers a draft written before a crash without running again or duplicating the reply', async () => {
    const batch = await seedBatch();
    // Persist the state left by TX1, then by artifact preparation. A process
    // loss here leaves no TX2 write or outbound attempt.
    await transactions.runInTenant(batch.context.tenantId, async (scope) => {
      const intake = new DrizzleMessagingIntakeRepository(database.db);
      const { tenantId, conversationId } = batch.context;
      const now = new Date();
      await intake.findConversationForUpdate(scope, tenantId, conversationId);
      await intake.updateBatchStatus(scope, tenantId, batch.batchId, {
        status: 'RUNNING',
        claimId: randomUUID(),
        now,
      });
      await intake.updateConversationState(scope, tenantId, conversationId, {
        activeBatchId: batch.batchId,
        now,
      });
    });
    const { id: draftId } = (await newStore().prepareDraft(batch, null))!;
    await expect(batchRow(batch)).resolves.toMatchObject({ status: 'RUNNING' });
    const resolvePending = resolvePendingAgentBatch(
      transactions,
      new DrizzleMessagingIntakeRepository(database.db),
      newStore(),
    );
    const lookup = () =>
      resolvePending(
        {
          tenantId: batch.context.tenantId,
          conversationId: batch.context.conversationId,
          batchId: batch.batchId,
        },
        new AbortController().signal,
      );
    await expect(lookup()).resolves.toEqual(batch);
    await reconcile().run();
    await expect(batchRow(batch)).resolves.toMatchObject({ status: 'READY' });
    const runBatch = vi.fn();
    const { run, enqueueAiReplyInScope } = orchestrate({ runBatch });
    await expect(run(batch)).resolves.toMatchObject({
      kind: 'reply_prepared',
      draftId,
    });
    await expect(run(batch)).resolves.toBeNull();
    expect(runBatch).not.toHaveBeenCalled();
    expect(enqueueAiReplyInScope).toHaveBeenCalledOnce();
    await expect(batchRow(batch)).resolves.toMatchObject({
      status: 'COMPLETED',
      draftId,
    });
    await expect(artifactsOf(batch)).resolves.toHaveLength(1);
    await expect(lookup()).resolves.toEqual({ batch, proof: 'terminal' });
    await database.db
      .update(conversationBatches)
      .set({ draftId: randomUUID() })
      .where(eq(conversationBatches.id, batch.batchId));
    await expect(lookup()).resolves.toEqual(batch);
  });

  it('persists the summary before escalating and recovers it exactly', async () => {
    const batch = await seedBatch();
    const runtime = new GraphConversationRuntime({
      checkpointer: new MemorySaver(),
      profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
      model: new ScriptedModel({ kind: 'throw' }),
      artifacts: newStore(),
    });
    const outcome = await runtime.execute(batch);
    expect(outcome.kind).toBe('handed_off');
    const [summary] = await artifactsOf(batch);
    expect(summary?.kind).toBe('HANDOFF_SUMMARY');

    const runBatch = vi.fn();
    const {
      run,
      enqueueAiReplyInScope,
      escalateToHumanInScope,
      projectPending,
    } = orchestrate({ runBatch });
    await expect(run(batch)).resolves.toEqual(outcome);
    expect(runBatch).not.toHaveBeenCalled();
    expect(escalateToHumanInScope).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ summary: summary?.content }),
    );
    // The closing message carries the revision of this very escalation.
    expect(enqueueAiReplyInScope).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        text: HANDOFFS.invalid_response.closing,
        authorizationRevision: 'rev-2',
      }),
    );
    expect(projectPending).toHaveBeenCalledExactlyOnceWith(
      batch.context.tenantId,
    );
  });

  it('does not let an old summary replace a concurrent human takeover', async () => {
    const batch = await seedBatch();
    const { run, escalateToHumanInScope } = orchestrate({
      runBatch: async () => {
        const summaryId = await newStore().prepareSummary(
          batch,
          'invalid_response',
        );
        await database.db
          .update(conversations)
          .set({
            controlRevision: 2,
            controlMode: 'HUMAN',
            handoffKind: 'TIMED',
            handoffExpiresAt: new Date(Date.now() + 900_000),
          })
          .where(eq(conversations.id, batch.context.conversationId));
        return { kind: 'handed_off', summaryId: summaryId! };
      },
    });
    await expect(run(batch)).resolves.toEqual({ kind: 'superseded' });
    await expect(batchRow(batch)).resolves.toMatchObject({
      status: 'SUPERSEDED',
    });
    expect(escalateToHumanInScope).not.toHaveBeenCalled();
  });

  it.each(['reply_prepared', 'handed_off'] as const)(
    'fails the batch on a %s outcome whose artifact is missing',
    async (kind) => {
      const batch = await seedBatch();
      const { run, enqueueAiReplyInScope, escalateToHumanInScope } =
        orchestrate({
          runBatch: () =>
            Promise.resolve(
              kind === 'reply_prepared'
                ? { kind, draftId: randomUUID(), sourceMessageIds: [] }
                : { kind, summaryId: randomUUID() },
            ),
        });
      await expect(run(batch)).resolves.toEqual({
        kind: 'failed',
        failure: { code: 'unavailable' },
      });
      expect(enqueueAiReplyInScope).not.toHaveBeenCalled();
      expect(escalateToHumanInScope).not.toHaveBeenCalled();
      await expect(batchRow(batch)).resolves.toMatchObject({
        status: 'FAILED',
        draftText: null,
      });
    },
  );

  it('does not checkpoint a reply when the artifact write fails', async () => {
    const batch = await seedBatch();
    const unknownBatch = { ...batch, batchId: randomUUID() };
    const runtime = new GraphConversationRuntime({
      checkpointer: new MemorySaver(),
      profile: { provider: 'fake', model: 'scripted-v1', profile: 'direct' },
      artifacts: newStore(),
    });
    await expect(runtime.execute(unknownBatch)).resolves.toEqual({
      kind: 'failed',
      failure: { code: 'unavailable' },
    });
    const { tenantId, conversationId } = batch.context;
    await expect(
      runtime.readThread(tenantId, conversationId),
    ).resolves.toMatchObject({
      values: { route: 'failed', artifactId: '' },
    });
  });

  it('routes disabled changes to the inbox and tells the customer who will help', async () => {
    const batch = await seedBatch();
    const { run, escalateToHumanInScope, enqueueAiReplyInScope } = orchestrate({
      runBatch: async (b) => ({
        kind: 'handed_off',
        summaryId: (await newStore().prepareSummary(
          b,
          'booking_changes_disabled',
        ))!,
      }),
    });
    await expect(run(batch)).resolves.toMatchObject({ kind: 'handed_off' });
    expect(escalateToHumanInScope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        reason: 'BOOKING_CHANGES_DISABLED',
        summary: HANDOFFS.booking_changes_disabled.summary,
      }),
    );
    expect(enqueueAiReplyInScope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        text: expect.stringContaining('Una persona del equipo'),
      }),
    );
    expect(HANDOFFS.booking_changes_disabled.closing).not.toContain(
      'no pude resolverlo',
    );
  });

  it('records deletionStatus=REQUESTED (never EXECUTED) on deletion_requested handoff and routes tool_failure with TOOL_FAILURE', async () => {
    const deletionBatch = await seedBatch();
    const {
      run: runDeletion,
      enqueueAiReplyInScope: enqueueDeletion,
      escalateToHumanInScope: escalateDeletion,
    } = orchestrate({
      runBatch: async (b) => ({
        kind: 'handed_off',
        summaryId: (await newStore().prepareSummary(b, 'deletion_requested'))!,
      }),
    });
    await expect(runDeletion(deletionBatch)).resolves.toMatchObject({
      kind: 'handed_off',
    });
    const [cust] = await database.db
      .select()
      .from(customers)
      .where(eq(customers.id, deletionBatch.context.requesterId));
    expect(cust?.deletionStatus).toBe('REQUESTED');
    expect(cust?.deletionRequestedAt).toBeInstanceOf(Date);
    expect(cust?.deletionDueAt).toBeInstanceOf(Date);
    expect(cust?.anonymizedAt).toBeNull();
    // Repeated invocation is idempotent and preserves original timestamps.
    const recorder = new DrizzleCustomerDeletionRequestRecorder();
    await expect(
      transactions.runInTenant(deletionBatch.context.tenantId, (scope) =>
        recorder.recordDeletionRequestInScope(scope, {
          tenantId: deletionBatch.context.tenantId,
          customerId: deletionBatch.context.requesterId,
          now: new Date(Date.now() + 60_000),
        }),
      ),
    ).resolves.toEqual({ recorded: false });
    const [afterReplay] = await database.db
      .select()
      .from(customers)
      .where(eq(customers.id, deletionBatch.context.requesterId));
    expect(afterReplay?.deletionRequestedAt?.getTime()).toBe(
      cust?.deletionRequestedAt?.getTime(),
    );
    expect(afterReplay?.deletionDueAt?.getTime()).toBe(
      cust?.deletionDueAt?.getTime(),
    );
    expect(escalateDeletion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'REQUESTED' }),
    );
    expect(enqueueDeletion).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ text: HANDOFFS.deletion_requested.closing }),
    );

    const toolFailBatch = await seedBatch();
    const { run: runToolFail, escalateToHumanInScope: escalateToolFail } =
      orchestrate({
        runBatch: async (b) => ({
          kind: 'handed_off',
          summaryId: (await newStore().prepareSummary(b, 'tool_failure'))!,
        }),
      });
    await expect(runToolFail(toolFailBatch)).resolves.toMatchObject({
      kind: 'handed_off',
    });
    const [otherCust] = await database.db
      .select()
      .from(customers)
      .where(eq(customers.id, toolFailBatch.context.requesterId));
    expect(otherCust?.deletionStatus).toBe('NONE');
    expect(escalateToolFail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'TOOL_FAILURE' }),
    );
  });
});
