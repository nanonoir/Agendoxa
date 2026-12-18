import { MemorySaver } from '@langchain/langgraph';
import type { RuntimeOutcome } from '../../modules/agent/conversation-runtime.js';
import { GraphConversationRuntime } from '../../modules/agent/runtime/conversation-graph.js';
import { ScriptedModel } from '../../modules/agent/runtime/scripted-model.js';
import type { CustomerToolExecutor } from '../../modules/agent/tools/index.js';
import { createScheduledAction } from '../../platform/jobs/index.js';
import { ConversationOrchestrationService } from './conversation-orchestration.service.js';

type Deps = ConstructorParameters<typeof ConversationOrchestrationService>;

const TENANT = '00000000-0000-4000-8000-000000000001';
const BATCH = '00000000-0000-4000-8000-000000000002';
const DRAFT = '00000000-0000-4000-8000-000000000003';

interface Options {
  readonly outcome: RuntimeOutcome | Deps[4]['runBatch'];
  readonly recovered?: RuntimeOutcome;
  /** Eligible customer messages received after this batch was grouped. */
  readonly newer?: number;
  readonly presenting?: boolean;
}

function setup({ outcome, recovered, newer = 0, presenting = false }: Options) {
  let status = 'READY';
  let claimId: string | null = null;
  let activeBatchId: string | null = null;
  const intake = {
    findBatchById: () =>
      Promise.resolve({
        id: BATCH,
        tenantId: TENANT,
        connectionId: 'connection',
        conversationId: 'conversation',
        controlRevision: 'rev-1',
        messageIds: ['message-1'],
        deadlineAt: new Date(Date.now() + 30_000),
        inboundGeneration: 3,
        status,
        claimId,
      }),
    findConversationForUpdate: () =>
      Promise.resolve({
        id: 'conversation',
        connectionId: 'connection',
        externalSenderId: 'sender@lid',
        customerId: 'customer',
        controlMode: 'AI',
        controlRevision: 1,
        inboundGeneration: 3 + (activeBatchId ? newer : 0),
        activeBatchId,
      }),
    readConnectionRuntimeControl: () =>
      Promise.resolve({
        lifecycle: 'ACTIVE',
        aiEnabled: true,
        providerInstanceKey: 'instance',
      }),
    readTenantAiState: () =>
      Promise.resolve({ aiEnabled: true, aiDisabledUntil: null }),
    updateBatchStatus: (
      _scope: unknown,
      _tenantId: unknown,
      _batchId: unknown,
      patch: { status: string; claimId?: string },
    ) => {
      status = patch.status;
      claimId = patch.claimId ?? claimId;
      return Promise.resolve();
    },
    updateConversationState: (
      _scope: unknown,
      _tenantId: unknown,
      _conversationId: unknown,
      patch: { activeBatchId: string | null },
    ) => {
      activeBatchId = patch.activeBatchId;
      return Promise.resolve();
    },
    findNextReadyBatchForConversation: () => Promise.resolve(null),
  };
  const enqueueAiReplyInScope = vi.fn(() =>
    Promise.resolve({ id: 'dispatch' }),
  );
  const service = new ConversationOrchestrationService(
    null,
    {
      runInTenant: (_tenantId: string, work: (scope: object) => unknown) =>
        Promise.resolve(work({})),
    } as unknown as Deps[1],
    intake as unknown as Deps[2],
    {} as Deps[3],
    {
      runBatch:
        typeof outcome === 'function'
          ? outcome
          : () => Promise.resolve(outcome),
    },
    { enqueueAiReplyInScope } as unknown as Deps[5],
    {} as Deps[6],
    {
      recoverOutcome: () => Promise.resolve(recovered ?? null),
      resolveReplyText: () => Promise.resolve('¡Hola! ¿En qué te ayudo?'),
    } as unknown as Deps[7],
    {
      bindDispatchInScope: () => Promise.resolve(),
      hasUndispatchedInScope: () => Promise.resolve(presenting),
    },
    { projectPending: () => Promise.resolve() } as unknown as Deps[9],
  );
  const run = () =>
    service.handleBatchReady(
      createScheduledAction({
        tenantId: TENANT,
        kind: 'conversation.batch-ready.v1',
        targetId: BATCH,
        generation: '3',
        dueAt: new Date().toISOString(),
      }),
    );
  return { run, enqueueAiReplyInScope, batchStatus: () => status };
}

const conversational: RuntimeOutcome = {
  kind: 'reply_prepared',
  draftId: DRAFT,
  sourceMessageIds: [],
  conversational: true,
};

describe('ConversationOrchestrationService outdated replies', () => {
  it('drops a catalog clarification when a correction arrives between TX1 and TX2', async () => {
    const execute = vi.fn(async () => ({ kind: 'ok', value: { items: [] } }));
    const runtime = new GraphConversationRuntime({
      checkpointer: new MemorySaver(),
      profile: { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
      model: new ScriptedModel([
        { kind: 'proposal', proposal: { name: 'listServices', arguments: {} } },
        { kind: 'reply', text: '¿Qué servicio preferís?' },
      ]),
      tools: { execute } as unknown as CustomerToolExecutor,
      artifacts: { prepareDraft: () => DRAFT, prepareSummary: () => null },
    });
    const { run, enqueueAiReplyInScope } = setup({
      outcome: (batch) => runtime.execute(batch),
      newer: 1,
    });
    await expect(run()).resolves.toEqual({ kind: 'superseded' });
    expect(execute).toHaveBeenCalledOnce();
    expect(enqueueAiReplyInScope).not.toHaveBeenCalled();
  });

  it('does not discard a recovered draft without proof of safe supersession', async () => {
    const runBatch = vi.fn();
    const { run, enqueueAiReplyInScope } = setup({
      outcome: runBatch,
      recovered: {
        kind: 'reply_prepared',
        draftId: DRAFT,
        sourceMessageIds: [],
      },
      newer: 1,
    });
    await expect(run()).resolves.toMatchObject({ kind: 'reply_prepared' });
    expect(runBatch).not.toHaveBeenCalled();
    expect(enqueueAiReplyInScope).toHaveBeenCalledOnce();
  });

  it('drops a conversational reply once the customer wrote again', async () => {
    const { run, enqueueAiReplyInScope, batchStatus } = setup({
      outcome: conversational,
      newer: 1,
    });

    await expect(run()).resolves.toEqual({ kind: 'superseded' });

    expect(batchStatus()).toBe('SUPERSEDED');
    expect(enqueueAiReplyInScope).not.toHaveBeenCalled();
  });

  it.each<[string, Options]>([
    ['nothing newer arrived', { outcome: conversational }],
    [
      'the run went beyond catalog reads or offered',
      {
        outcome: {
          kind: 'reply_prepared',
          draftId: DRAFT,
          sourceMessageIds: [],
        },
        newer: 1,
      },
    ],
    [
      'it presents a confirmation',
      { outcome: conversational, newer: 1, presenting: true },
    ],
  ])('still sends the reply when %s', async (_case, options) => {
    const { run, enqueueAiReplyInScope, batchStatus } = setup(options);

    await expect(run()).resolves.toMatchObject({ kind: 'reply_prepared' });

    expect(batchStatus()).toBe('COMPLETED');
    expect(enqueueAiReplyInScope).toHaveBeenCalledOnce();
  });
});
