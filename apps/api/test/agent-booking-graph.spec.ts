import { MemorySaver } from '@langchain/langgraph';
import { DialogueModel } from '../src/modules/agent/models/dialogue-model.js';
import {
  GraphConversationRuntime,
  deriveBatchOperationId,
  type BookingEvidence,
  type GraphRuntimeOptions,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { DurableConversationRuntime } from '../src/modules/agent/runtime/durable-conversation-runtime.js';
import {
  ModelTransientFailure,
  RunModelRetry,
  type ModelInput,
  type ModelPort,
} from '../src/modules/agent/runtime/model-port.js';
import { conversationThreadKey } from '../src/modules/agent/runtime/runtime-state.js';
import {
  ScriptedModel,
  type ModelScript,
} from '../src/modules/agent/runtime/scripted-model.js';
import type {
  CustomerToolExecutor,
  EnabledToolName,
  ToolResult,
} from '../src/modules/agent/tools/index.js';
import {
  CLOCK,
  DRAFT_ID,
  SUMMARY_ID,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const SERVICE = '99999999-9999-4999-8999-999999999991';
const BOOKING = '99999999-9999-4999-8999-999999999992';
const CONFIRMATION = '99999999-9999-4999-8999-999999999993';
const { tenantId, conversationId } = replyBatch.context;
const thread = conversationThreadKey(tenantId, conversationId);
const profile = {
  provider: 'fake',
  model: 'scripted-v1',
  profile: 'tools',
} as const;
const unavailable = { kind: 'failed', failure: { code: 'unavailable' } };
const timeout = { kind: 'failed', failure: { code: 'timeout' } };
const slot = {
  serviceId: SERVICE,
  resource: { mode: 'ANY' as const },
  startAt: '2026-12-12T15:00:00Z',
};
const propose = (name: EnabledToolName, args: unknown): ModelScript => ({
  kind: 'proposal',
  proposal: { name, arguments: args },
});
const search = propose('findFreeSlots', {
  serviceId: SERVICE,
  resource: { mode: 'ANY' },
  from: '2026-12-12',
  to: '2026-12-12',
});
const hold = propose('createHold', { slot, attendeeName: 'Ana' });
const confirm = propose('confirmHoldWithoutDeposit', {
  bookingId: BOOKING,
  confirmationId: CONFIRMATION,
});
const batchNumber = (n: number) => {
  const messageId = `00000000-0000-4000-8000-00000000020${n}`;
  return {
    ...replyBatch,
    batchId: `00000000-0000-4000-8000-00000000010${n}`,
    messageIds: [messageId],
    context: { ...replyBatch.context, sourceMessageIds: [messageId] },
  };
};

/** Port results only; the real executor is covered by the AGT-02 suites. */
function world(
  payment: 'NOT_REQUIRED' | 'PERSONNEL_REQUIRED' = 'NOT_REQUIRED',
) {
  const calls: { name: string; operationId?: string }[] = [];
  const overrides: Partial<Record<EnabledToolName, ToolResult<never>>> = {};
  const values: Partial<Record<EnabledToolName, unknown>> = {
    listServices: { items: [] },
    findFreeSlots: {
      items: [
        { selection: slot, endAt: slot.startAt, price: 'PRICE-SENTINEL' },
      ],
    },
    createHold: {
      booking: { id: BOOKING },
      holdExpiresAt: new Date(Date.parse(CLOCK) + 600_000).toISOString(),
      confirmationId: CONFIRMATION,
      payment: { kind: payment },
      terms: { cancellationPolicy: 'POLICY-SENTINEL' },
    },
    confirmHoldWithoutDeposit: { bookingId: BOOKING, status: 'CONFIRMED' },
  };
  const tools = {
    execute: (
      name: EnabledToolName,
      _input: unknown,
      context: { operationId?: string },
    ) => {
      calls.push({ name, operationId: context.operationId });
      return Promise.resolve(
        overrides[name] ?? { kind: 'ok', value: values[name] },
      );
    },
  } as unknown as CustomerToolExecutor;
  return { calls, overrides, tools };
}

function harness(
  env = world(),
  extra: Partial<GraphRuntimeOptions> = {},
  durable = false,
) {
  const saver = new MemorySaver();
  const clock = { now: Date.parse(CLOCK) };
  const prepareDraft = vi.fn((_batch: unknown, outcome: unknown) =>
    typeof outcome === 'object' &&
    outcome !== null &&
    'tool' in outcome &&
    outcome.tool === 'findFreeSlots'
      ? { id: DRAFT_ID, offeredSlots: [slot] }
      : DRAFT_ID,
  );
  const prepareSummary = vi.fn((..._args: unknown[]) => SUMMARY_ID);
  const evidence = new Map<
    string,
    {
      kind: 'selection' | 'confirmation';
      requester: string;
      expiresAt: number;
    }
  >();
  const bookingEvidence: BookingEvidence = (batch, action) => {
    const proof = evidence.get(
      `${batch.batchId}:${batch.messageIds.join(',')}`,
    );
    return (
      proof?.kind === action.kind &&
      proof.requester === batch.context.requesterId &&
      proof.expiresAt > clock.now &&
      (action.kind === 'selection'
        ? action.offer.artifactId === DRAFT_ID &&
          action.slot.startAt === slot.startAt
        : action.hold.confirmationId === CONFIRMATION &&
          action.hold.bookingId === BOOKING)
    );
  };
  const make = (
    script: ModelScript | readonly ModelScript[],
    options?: Partial<GraphRuntimeOptions>,
  ) => {
    const graph = {
      checkpointer: saver,
      profile,
      tools: env.tools,
      model: new ScriptedModel(script),
      artifacts: { prepareDraft, prepareSummary },
      now: () => clock.now,
      bookingEvidence,
      ...extra,
      ...options,
    };
    return durable
      ? new DurableConversationRuntime({
          ...graph,
          control: graph.control ?? (() => true),
          resources: { saver, close: () => Promise.resolve() },
        })
      : new GraphConversationRuntime(graph);
  };
  let n = 0;
  const turn = async (
    script: ModelScript | readonly ModelScript[],
    proof?:
      'selection' | 'confirmation' | 'foreign' | 'expired' | 'unconfigured',
  ) => {
    const runtime = make(
      script,
      proof === 'unconfigured' ? { bookingEvidence: undefined } : undefined,
    );
    const batch = {
      ...batchNumber(++n),
      deadlineAt: new Date(clock.now + 30_000).toISOString(),
    };
    if (proof && proof !== 'unconfigured')
      evidence.set(`${batch.batchId}:${batch.messageIds.join(',')}`, {
        kind: proof === 'selection' ? 'selection' : 'confirmation',
        requester: proof === 'foreign' ? SERVICE : batch.context.requesterId,
        expiresAt: clock.now + (proof === 'expired' ? 0 : 1000),
      });
    try {
      const outcome = await runtime.execute(batch);
      const { values } = await runtime.readThread(tenantId, conversationId);
      return { outcome, values, draft: prepareDraft.mock.lastCall?.[1] };
    } finally {
      if (runtime instanceof DurableConversationRuntime)
        await runtime.shutdown();
    }
  };
  return { env, saver, clock, prepareDraft, prepareSummary, make, turn };
}

it('feeds reads back and books only across separate customer batches', async () => {
  const { env, turn } = harness();
  const offered = await turn([propose('listServices', {}), search]);
  expect(offered.values.booking).toMatchObject({ offered: [slot] });
  const held = await turn([hold, confirm], 'selection');
  expect(env.calls.map((c) => c.name)).toEqual([
    'listServices',
    'findFreeSlots',
    'createHold',
  ]);
  expect(new Set(env.calls.map((c) => c.operationId)).size).toBe(3);
  expect(held.values.booking).toMatchObject({
    intent: 'book',
    stage: 'awaiting_confirmation',
    serviceId: SERVICE,
    date: '2026-12-12',
    startAt: slot.startAt,
    attendeeName: 'Ana',
    hold: { bookingId: BOOKING, confirmationId: CONFIRMATION },
    unresolved: null,
  });
  const done = await turn(confirm, 'confirmation');
  for (const { outcome } of [offered, held, done]) {
    expect(outcome).not.toHaveProperty('conversational');
  }
  expect(done.outcome).toMatchObject({ kind: 'reply_prepared' });
  expect(done.values.booking).toMatchObject({
    stage: 'confirmed',
    hold: null,
    unresolved: null,
  });
});

it('forgets what was offered and asked once a person took part', async () => {
  const { env, make, turn } = harness();
  await turn(search);
  const held = await turn(hold, 'selection');
  expect(held.values.booking).toMatchObject({
    hold: { confirmationId: CONFIRMATION },
  });
  // Takeover and handback: the next batch carries a newer control revision.
  const runtime = make(confirm);
  const batch = batchNumber(3);
  await runtime.execute({
    ...batch,
    context: { ...batch.context, controlRevision: 'after-handback' },
  });
  const { values } = await runtime.readThread(tenantId, conversationId);
  expect(values.booking).toMatchObject({ hold: null, offered: [] });
  expect(env.calls.map(({ name }) => name)).toEqual([
    'findFreeSlots',
    'createHold',
  ]);
});
it('does not equate candidates, a stored offer, or a proposal with customer selection', async () => {
  const { env, turn } = harness();
  const sameBatch = await turn([search, hold], 'selection');
  expect(sameBatch.draft).toMatchObject({ reason: 'option_not_offered' });
  expect(sameBatch.values.booking).toMatchObject({ offered: [] });
  await turn(search);
  const noSelection = await turn(hold);
  expect(noSelection.draft).toMatchObject({
    reason: 'customer_evidence_required',
  });
  expect(env.calls.map(({ name }) => name)).toEqual([
    'findFreeSlots',
    'findFreeSlots',
  ]);
});

it.each([undefined, 'foreign', 'expired', 'unconfigured'] as const)(
  'does not execute confirmation without valid owner evidence (%s)',
  async (proof) => {
    const { env, turn } = harness();
    await turn(search);
    await turn(hold, 'selection');
    const result = await turn(confirm, proof);
    expect(result.draft).toMatchObject({
      reason: 'customer_evidence_required',
    });
    expect(env.calls.map(({ name }) => name)).toEqual([
      'findFreeSlots',
      'createHold',
    ]);
  },
);

it('does not persist port payloads in any intermediate checkpoint or saved write', async () => {
  const { saver, turn } = harness();
  await turn(search);
  await turn(hold, 'selection');
  const saved = [];
  for await (const tuple of saver.list({ configurable: { thread_id: thread } }))
    saved.push(tuple);
  const serialized = JSON.stringify(saved);
  expect(serialized).toContain(CONFIRMATION);
  expect(serialized).toContain(slot.startAt);
  expect(serialized).not.toMatch(
    /PRICE-SENTINEL|POLICY-SENTINEL|"value":\{"items"/,
  );
});

const hanging = () => new Promise<never>(() => {});

it.each(['history', 'model', 'draft', 'summary'] as const)(
  'bounds an uncooperative %s port without publishing an artifact',
  async (port) => {
    const stuck = vi.fn(hanging);
    const h = harness(world(), {
      budgetMs: 250,
      ...(port === 'history' ? { history: stuck } : {}),
      ...(port === 'model' ? { model: { interpret: stuck } } : {}),
      ...(port === 'draft' || port === 'summary'
        ? { artifacts: { prepareDraft: stuck, prepareSummary: stuck } }
        : {}),
    });
    const result = await h.turn(
      port === 'summary'
        ? { kind: 'handoff', cause: 'human_requested' }
        : { kind: 'reply' },
    );
    expect(stuck).toHaveBeenCalledOnce();
    expect(result.outcome).toEqual(timeout);
    expect(result.values).toMatchObject({
      failureCode: 'timeout',
      artifactId: '',
    });
  },
);

it('preserves identity when an admitted HOLD hangs and a new batch arrives', async () => {
  const env = world();
  const h = harness(env, { budgetMs: 250 }, true);
  await h.turn(search);
  const execute = vi.spyOn(env.tools, 'execute').mockImplementation(hanging);
  const result = await h.turn(hold, 'selection');
  const operationId = deriveBatchOperationId(batchNumber(2), 0);
  expect(result.outcome).toEqual(timeout);
  expect(execute.mock.calls[0]?.[2].operationId).toBe(operationId);
  expect(result.values.booking).toMatchObject({
    hold: null,
    unresolved: {
      operationId,
      tool: 'createHold',
      inputFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
  const next = await h.turn(hold, 'selection');
  expect(next.draft).toMatchObject({ reason: 'reconciliation_required' });
  expect(next.values.booking.unresolved).toEqual(
    result.values.booking.unresolved,
  );
  expect(execute).toHaveBeenCalledOnce();
});

it.each([
  ['expired', 'NOT_REQUIRED', 'hold_expired'],
  ['deposit', 'PERSONNEL_REQUIRED', 'deposit_required'],
  ['declined', 'NOT_REQUIRED', 'confirmation_not_found'],
] as const)('does not confirm a %s hold', async (variant, payment, reason) => {
  const { env, turn, clock } = harness(world(payment));
  await turn(search);
  await turn(hold, 'selection');
  if (variant === 'expired') clock.now += 600_000;
  if (variant === 'declined')
    await turn({ kind: 'reply', discardPending: true });
  const result = await turn(confirm);
  expect(result.draft).toMatchObject({ kind: 'refused', reason });
  expect(env.calls.map((c) => c.name)).not.toContain(
    'confirmHoldWithoutDeposit',
  );
});

it('keeps an uncertain operation and admits no further command', async () => {
  const { env, turn } = harness();
  await turn(search);
  await turn(hold, 'selection');
  env.overrides.confirmHoldWithoutDeposit = {
    kind: 'refused',
    error: {
      code: 'external_dependency',
      reason: 'tool_execution_failed',
      requestId: SERVICE,
    },
  };
  const lost = await turn(confirm, 'confirmation');
  // BR-AGT-06: a broken tool ends with a person, not with silence.
  expect(lost.outcome).toMatchObject({ kind: 'handed_off' });
  const operationId = env.calls.at(-1)?.operationId;
  const later = await turn([search, hold]);
  expect(later.values.booking).toMatchObject({
    unresolved: { tool: 'confirmHoldWithoutDeposit', operationId },
  });
  expect(later.draft).toMatchObject({ reason: 'reconciliation_required' });
  expect(env.calls.filter((c) => c.name === 'createHold')).toHaveLength(1);
});

it('records an admitted hold even when control is lost during the call', async () => {
  const env = world();
  let live = true;
  const execute = env.tools.execute.bind(env.tools);
  env.tools.execute = async (...args) => {
    const result = await execute(...args);
    if (args[0] === 'createHold') live = false;
    return result;
  };
  const { turn, prepareDraft } = harness(env, { control: () => live });
  await turn(search);
  prepareDraft.mockClear();
  const result = await turn(hold, 'selection');
  expect(result.outcome).toEqual({ kind: 'superseded' });
  expect(result.values.booking).toMatchObject({
    hold: { bookingId: BOOKING },
    unresolved: null,
  });
  expect(result.values.toolOutcome).toBeNull();
  expect(prepareDraft).not.toHaveBeenCalled();
});

it.each(['human_requested', 'deletion_requested'] as const)(
  'hands off with a stored summary for %s',
  async (cause) => {
    const { env, turn, prepareSummary, prepareDraft } = harness();
    const result = await turn({ kind: 'handoff', cause });
    expect(result.outcome).toEqual({
      kind: 'handed_off',
      summaryId: SUMMARY_ID,
    });
    expect(prepareSummary).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      cause,
    );
    expect(prepareDraft).not.toHaveBeenCalled();
    expect(env.calls).toEqual([]);
  },
);

it('stops after eight tool calls, also when resumed midway', async () => {
  const script = Array.from({ length: 12 }, () => propose('listServices', {}));
  const { env, turn, prepareSummary } = harness();
  const result = await turn(script);
  expect(result.outcome).toMatchObject({ kind: 'handed_off' });
  expect(env.calls).toHaveLength(8);
  expect(prepareSummary).toHaveBeenCalledOnce();

  const paused = harness(world(), { interruptBeforeTool: true });
  const runtime = paused.make(script);
  await runtime.execute(replyBatch);
  await expect(runtime.resume(replyBatch)).resolves.toMatchObject({
    kind: 'handed_off',
  });
  expect(paused.env.calls).toHaveLength(8);
});

it('shares one 30 second budget across the loop', async () => {
  const env = world();
  const h = harness(env);
  const execute = env.tools.execute.bind(env.tools);
  env.tools.execute = (...args) => {
    h.clock.now += 16_000;
    return execute(...args);
  };
  const result = await h.turn([
    propose('listServices', {}),
    propose('listServices', {}),
    propose('listServices', {}),
  ]);
  expect(result.outcome).toEqual(timeout);
  expect(env.calls).toHaveLength(2);
});

it('passes budgeted history to the model without storing it', async () => {
  const seen: ModelInput[] = [];
  const model = new ScriptedModel({ kind: 'reply' });
  const interpret = model.interpret.bind(model);
  vi.spyOn(model, 'interpret').mockImplementation((p, signal, input) => {
    if (input) seen.push(input);
    return interpret(p, signal, input);
  });
  const messages = [{ author: 'CUSTOMER' as const, text: 'HISTORY-SENTINEL' }];
  const business = {
    name: 'BUSINESS-SENTINEL',
    timezone: 'UTC',
    localDate: '2026-12-07',
    localTime: '18:00',
  };
  const { turn } = harness(world(), {
    model,
    history: () => Promise.resolve({ kind: 'ready', messages, business }),
  });
  const result = await turn({ kind: 'reply' });
  expect(seen[0]?.history).toEqual(messages);
  expect(seen[0]?.business).toEqual(business);
  expect(JSON.stringify(result.values)).not.toMatch(
    /HISTORY-SENTINEL|BUSINESS-SENTINEL/,
  );

  const short = harness(world(), {
    history: () =>
      Promise.resolve({ kind: 'unusable', reason: 'missing_evidence' }),
  });
  await expect(short.turn(search)).resolves.toMatchObject({
    outcome: { kind: 'handed_off' },
  });
  expect(short.env.calls).toEqual([]);

  const broken = harness(world(), {
    history: () => Promise.reject(new Error('db')),
  });
  await expect(broken.turn(search)).resolves.toMatchObject({
    outcome: unavailable,
  });
  expect(broken.prepareSummary).not.toHaveBeenCalled();
});

it.each([
  ['false', () => Promise.resolve(false), { kind: 'superseded' }],
  ['a rejection', () => Promise.reject(new Error('db')), unavailable],
  ['no answer', () => new Promise<boolean>(() => {}), timeout],
] as const)(
  'fails closed when async control gives %s',
  async (_, control, expected) => {
    const env = world();
    const model = new ScriptedModel(search);
    const prepareDraft = vi.fn(() => DRAFT_ID);
    const runtime = new DurableConversationRuntime({
      resources: { saver: new MemorySaver(), close: () => Promise.resolve() },
      profile,
      model,
      tools: env.tools,
      control,
      budgetMs: 30,
      now: () => Date.parse(CLOCK),
      artifacts: { prepareDraft, prepareSummary: () => null },
    });
    // The fake clock never moves: only the real timer can end a hung check.
    try {
      await expect(runtime.execute(replyBatch)).resolves.toEqual(expected);
      expect(model.calls).toBe(0);
      expect(env.calls).toEqual([]);
      expect(prepareDraft).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  },
);

it('accepts an async control and keeps pending work when it rejects', async () => {
  const env = world();
  const saver = new MemorySaver();
  let fail = false;
  const control = vi.fn(() =>
    fail ? Promise.reject(new Error('db')) : Promise.resolve(true),
  );
  const options = {
    resources: { saver, close: () => Promise.resolve() },
    profile,
    tools: env.tools,
    model: new ScriptedModel(propose('listServices', {})),
    control,
    resolvePendingBatch: () => replyBatch,
    now: () => Date.parse(CLOCK),
    artifacts: { prepareDraft: () => DRAFT_ID, prepareSummary: () => null },
  };
  const paused = new DurableConversationRuntime({
    ...options,
    interruptBeforeTool: true,
  });
  await paused.execute(replyBatch);
  const config = { configurable: { thread_id: thread } };
  const before = await saver.getTuple(config);
  fail = true;
  await expect(paused.execute(batchNumber(1))).resolves.toEqual(unavailable);
  await expect(paused.resume(replyBatch)).resolves.toEqual(unavailable);
  await expect(saver.getTuple(config)).resolves.toEqual(before);
  fail = false;
  await expect(paused.resume(replyBatch)).resolves.toMatchObject({
    kind: 'reply_prepared',
  });
  expect(control).toHaveBeenCalledWith(
    expect.objectContaining({ requesterId: replyBatch.context.requesterId }),
  );
});

it.each([
  ['finished', { route: 'reply' }, 'reply_prepared'],
  ['interrupted', { route: 'tool', 'branch:to:tool': null }, 'failed'],
  ['pending', { route: 'tool' }, 'failed'],
  [
    'unreconciled',
    {
      route: 'reply',
      toolOutcome: { kind: 'refused', reason: 'reconciliation_required' },
    },
    'failed',
  ],
  ['unknown', { version: 4 }, 'failed'],
] as const)(
  'handles a %s v2-era checkpoint without repeating it',
  async (variant, channels, kind) => {
    const env = world();
    const saver = new MemorySaver();
    const old = batchNumber(9);
    const values = { version: 2, batchId: old.batchId, ...channels };
    const config = {
      configurable: { thread_id: thread, checkpoint_ns: '' },
    };
    const saved = await saver.put(
      config,
      {
        v: 4,
        id: '1ef00000-0000-4000-8000-000000000002',
        ts: CLOCK,
        channel_values: values,
        channel_versions: Object.fromEntries(
          Object.keys(values).map((key) => [key, 1]),
        ),
        versions_seen: {},
      },
      { source: 'loop', step: 1, parents: {} },
    );
    // A stored write that was never committed marks the work as unfinished.
    if (variant === 'pending')
      await saver.putWrites(saved, [['route', 'tool']], 'v2-task');
    const before = await saver.getTuple({
      configurable: { thread_id: thread },
    });
    const model = new ScriptedModel(search);
    const runtime = new GraphConversationRuntime({
      checkpointer: saver,
      profile,
      model,
      tools: env.tools,
      now: () => Date.parse(CLOCK),
      artifacts: { prepareDraft: () => DRAFT_ID, prepareSummary: () => null },
    });
    await expect(runtime.execute(old)).resolves.toEqual(unavailable);
    await expect(runtime.resume(old)).resolves.toEqual(unavailable);
    expect(model.calls).toBe(0);
    await expect(runtime.execute(replyBatch)).resolves.toMatchObject({ kind });
    if (kind === 'failed') {
      expect(env.calls).toEqual([]);
      await expect(
        saver.getTuple({ configurable: { thread_id: thread } }),
      ).resolves.toEqual(before);
    } else
      await expect(
        runtime.readThread(tenantId, conversationId),
      ).resolves.toMatchObject({ values: { version: 3 } });
  },
);

it('keeps a pending confirmation through a voice note and a provider limit', async () => {
  const env = world();
  const said: { text: string | null } = { text: null };
  const complete = vi.fn(() =>
    Promise.reject(
      new ModelTransientFailure('rate_limited', { retryAfterMs: 30_000 }),
    ),
  );
  let port: ModelPort = new ScriptedModel([search]);
  const { turn, prepareDraft } = harness(env, {
    model: {
      interpret: (...args) => port.interpret(...args),
      takeFailure: () => port.takeFailure?.() ?? null,
    },
    history: () =>
      Promise.resolve({
        kind: 'ready',
        messages: [
          { author: 'AI', text: '¿Lo confirmás? Respondeme sí o no.' },
          { author: 'CUSTOMER', text: said.text },
        ],
        business: {
          name: 'Demo',
          timezone: 'America/Argentina/Buenos_Aires',
          localDate: '2026-12-10',
          localTime: '07:00',
        },
      }),
  });
  await turn([]);
  port = new ScriptedModel([hold]);
  await turn([], 'selection');
  env.overrides.prepareCustomerAction = {
    kind: 'ok',
    value: { confirmationId: CONFIRMATION, summary: 'Confirmo tu turno' },
  } as ToolResult<never>;

  port = new RunModelRetry(new DialogueModel({ complete }));
  const audio = await turn([]);
  expect(complete).not.toHaveBeenCalled();
  expect(env.calls.at(-1)?.name).toBe('prepareCustomerAction');
  expect(prepareDraft.mock.lastCall).toMatchObject([
    {},
    { tool: 'prepareCustomerAction' },
    { notice: 'unreadable' },
  ]);
  expect(audio.values.booking).toMatchObject({
    hold: { bookingId: BOOKING },
  });
  expect(audio.values.providerFailure).toBeNull();

  said.text = '¿cuánto sale?';
  port = new RunModelRetry(new DialogueModel({ complete }));
  const limited = await turn([]);
  expect(limited.values.providerFailure).toMatchObject({
    code: 'rate_limited',
    retryAfterMs: 30_000,
  });
  expect(limited.values.booking).toMatchObject({
    hold: { bookingId: BOOKING },
  });
  expect(env.calls.map(({ name }) => name)).not.toContain(
    'confirmHoldWithoutDeposit',
  );
});
