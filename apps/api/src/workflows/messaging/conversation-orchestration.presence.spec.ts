import type { RuntimeOutcome } from '../../modules/agent/conversation-runtime.js';
import type { PresenceSignalResult } from '../../modules/messaging/application/ports/messaging-presence.port.js';
import { createScheduledAction } from '../../platform/jobs/index.js';
import { ConversationOrchestrationService } from './conversation-orchestration.service.js';

type Deps = ConstructorParameters<typeof ConversationOrchestrationService>;

const TENANT = '00000000-0000-4000-8000-000000000001';
const BATCH = '00000000-0000-4000-8000-000000000002';
const CHAT = {
  tenantId: TENANT,
  connectionId: 'connection',
  providerInstanceKey: 'instance',
  chatExternalId: 'sender@lid',
};
const FAILED: RuntimeOutcome = {
  kind: 'failed',
  failure: { code: 'unavailable' },
};

interface Options {
  readonly controlMode?: 'AI' | 'HUMAN';
  readonly aiEnabled?: boolean;
  readonly ambiguitySuspended?: boolean;
  /** Restriction state per runtime-control read, in order (last one repeats). */
  readonly restricted?: readonly boolean[];
  readonly status?: 'READY' | 'SUPERSEDED';
  readonly runBatch?: () => Promise<RuntimeOutcome>;
  readonly signal?: () => Promise<PresenceSignalResult>;
}

function setup(options: Options = {}) {
  const calls: string[] = [];
  let status: string = options.status ?? 'READY';
  let claimId: string | null = null;
  let activeBatchId: string | null = null;
  let controlReads = 0;

  const intake = {
    findBatchById: () =>
      Promise.resolve({
        id: BATCH,
        tenantId: TENANT,
        connectionId: 'connection',
        conversationId: 'conversation',
        controlRevision: 'rev-1',
        messageIds: ['message-1', 'message-2'],
        deadlineAt: new Date(),
        status,
        claimId,
      }),
    findConversationForUpdate: () =>
      Promise.resolve({
        id: 'conversation',
        connectionId: 'connection',
        externalSenderId: 'sender@lid',
        customerId: 'customer',
        controlMode: options.controlMode ?? 'AI',
        ambiguitySuspended: options.ambiguitySuspended ?? false,
        controlRevision: 1,
        activeBatchId,
      }),
    readConnectionRuntimeControl: () =>
      Promise.resolve({
        restricted:
          options.restricted?.[
            Math.min(controlReads++, options.restricted.length - 1)
          ] ?? false,
        lifecycle: 'ACTIVE',
        aiEnabled: options.aiEnabled ?? true,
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
    // Includes a message received while AI was off, outside the claimed batch.
    listInboundProviderMessageIds: vi.fn((..._args: unknown[]) =>
      Promise.resolve(['provider-2', 'provider-1', 'provider-unclaimed']),
    ),
  };

  const signal = (name: string) =>
    vi.fn((_command: unknown) => {
      calls.push(name);
      return (
        options.signal?.() ??
        Promise.resolve<PresenceSignalResult>({ kind: 'applied' })
      );
    });
  const presence = {
    capabilities: {
      provider: 'waha' as const,
      readReceipts: true,
      typingIndicators: true,
    },
    markRead: signal('markRead'),
    startTyping: signal('startTyping'),
    stopTyping: signal('stopTyping'),
  };

  const runBatch = vi.fn(() => {
    calls.push('runBatch');
    return options.runBatch?.() ?? Promise.resolve(FAILED);
  });

  const service = new ConversationOrchestrationService(
    null,
    {
      runInTenant: (_tenantId: string, work: (scope: object) => unknown) =>
        Promise.resolve(work({})),
    } as unknown as Deps[1],
    intake as unknown as Deps[2],
    {} as Deps[3],
    { runBatch },
    {} as Deps[5],
    {} as Deps[6],
    { recoverOutcome: () => Promise.resolve(null) } as unknown as Deps[7],
    {} as Deps[8],
    { projectPending: () => Promise.resolve() } as unknown as Deps[9],
    undefined,
    undefined,
    presence,
  );
  const run = () =>
    service.handleBatchReady(
      createScheduledAction({
        tenantId: TENANT,
        kind: 'conversation.batch-ready.v1',
        targetId: BATCH,
        generation: '1',
        dueAt: new Date().toISOString(),
      }),
    );
  return {
    run,
    runBatch,
    intake,
    presence,
    calls,
    batchStatus: () => status,
  };
}

const signals = (calls: string[]) =>
  calls.filter((name) => name !== 'runBatch');

describe('ConversationOrchestrationService presence', () => {
  it('marks read up to the claimed batch, types and then stops', async () => {
    const { run, intake, presence, calls } = setup();

    await run();

    await vi.waitFor(() => expect(presence.stopTyping).toHaveBeenCalledOnce());
    expect(signals(calls)).toEqual(['markRead', 'startTyping', 'stopTyping']);
    expect(intake.listInboundProviderMessageIds).toHaveBeenCalledWith(
      expect.anything(),
      TENANT,
      'conversation',
      ['message-1', 'message-2'],
    );
    expect(presence.markRead).toHaveBeenCalledWith({
      ...CHAT,
      providerMessageIds: ['provider-2', 'provider-1', 'provider-unclaimed'],
    });
    expect(presence.startTyping).toHaveBeenCalledWith(CHAT);
    expect(presence.stopTyping).toHaveBeenCalledWith(CHAT);
  });

  it('claims no run on a restricted connection', async () => {
    const { run, runBatch, presence } = setup({ restricted: [true] });

    await run();

    expect(runBatch).not.toHaveBeenCalled();
    expect(presence.markRead).not.toHaveBeenCalled();
  });

  it('sends no indication when the restriction arrives after the claim', async () => {
    const { run, runBatch, presence } = setup({ restricted: [false, true] });

    await run();
    await new Promise((resolve) => setImmediate(resolve));

    expect(runBatch).toHaveBeenCalledOnce();
    expect(presence.markRead).not.toHaveBeenCalled();
    expect(presence.startTyping).not.toHaveBeenCalled();
    expect(presence.stopTyping).not.toHaveBeenCalled();
  });

  it('runs a suspended conversation without any indication', async () => {
    const { run, runBatch, calls } = setup({ ambiguitySuspended: true });

    await run();
    await new Promise((resolve) => setImmediate(resolve));

    expect(runBatch).toHaveBeenCalledOnce();
    expect(signals(calls)).toEqual([]);
  });

  it('stops typing when the runtime throws', async () => {
    const { run, presence } = setup({
      runBatch: () => Promise.reject(new Error('model down')),
    });

    await expect(run()).resolves.toEqual(FAILED);

    await vi.waitFor(() => expect(presence.stopTyping).toHaveBeenCalledOnce());
  });

  it.each<Options>([
    { controlMode: 'HUMAN' },
    { aiEnabled: false },
    { status: 'SUPERSEDED' },
  ])('signals nothing for an unclaimed batch (%o)', async (options) => {
    const { run, runBatch, calls } = setup(options);

    await expect(run()).resolves.toBeNull();

    expect(runBatch).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it.each<[string, () => Promise<PresenceSignalResult>]>([
    ['rejects', () => Promise.reject(new Error('provider down'))],
    [
      'reports failure',
      () =>
        Promise.resolve({ kind: 'failed', failure: { code: 'unavailable' } }),
    ],
  ])('keeps the outcome when presence %s', async (_case, signal) => {
    const { run, presence, batchStatus } = setup({ signal });

    await expect(run()).resolves.toEqual(FAILED);

    expect(batchStatus()).toBe('FAILED');
    await vi.waitFor(() => expect(presence.stopTyping).toHaveBeenCalledOnce());
  });

  it('does not wait for a hanging provider and stops only after it', async () => {
    let release!: () => void;
    const hanging = new Promise<PresenceSignalResult>((resolve) => {
      release = () => resolve({ kind: 'applied' });
    });
    const { run, presence } = setup({ signal: () => hanging });

    await expect(run()).resolves.toEqual(FAILED);

    expect(presence.stopTyping).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(presence.stopTyping).toHaveBeenCalledOnce());
  });
});
