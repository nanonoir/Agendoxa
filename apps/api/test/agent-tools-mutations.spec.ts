import { MemorySaver } from '@langchain/langgraph';
import {
  GraphConversationRuntime,
  deriveBatchOperationId,
} from '../src/modules/agent/runtime/conversation-graph.js';
import { ScriptedModel } from '../src/modules/agent/runtime/scripted-model.js';
import {
  CentralizedCustomerToolExecutor,
  computeOperationFingerprint,
  type OperationContext,
  type RefusalCode,
} from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import { FakeBookingMutationEnvironment } from './doubles/agent-mutation-facades.double.js';
import {
  DRAFT_ID,
  SUMMARY_ID,
  replyBatch,
} from './doubles/scripted-conversation-runtime.fixtures.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const CONN_GEN = '33333333-3333-4333-8333-333333333331';
const CONN_RES = '33333333-3333-4333-8333-333333333332';
const CONV_1 = '44444444-4444-4444-8444-444444444441';
const REQ_A1 = '55555555-5555-4555-8555-555555555551';
const REQ_A2 = '55555555-5555-4555-8555-555555555552';
const MSG_1 = '66666666-6666-4666-8666-666666666661';
const REQUEST_ID = '77777777-7777-4777-8777-777777777771';
const OP_1 = '77777777-7777-4777-8777-777777777781';
const OP_2 = '77777777-7777-4777-8777-777777777782';
const RES_1 = '88888888-8888-4888-8888-888888888881';
const RES_2 = '88888888-8888-4888-8888-888888888882';
const SVC_FREE = '99999999-9999-4999-8999-999999999991';
const SVC_DEPOSIT = '99999999-9999-4999-8999-999999999992';
const BK_CONFIRMED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const BK_FOREIGN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const BK_RES2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const NOW_ISO = '2026-12-10T10:00:00Z';

const refused = (code: RefusalCode, reason?: string) => ({
  kind: 'refused',
  error: { code, ...(reason ? { reason } : {}), requestId: REQUEST_ID },
});

function makeContext(
  overrides: Partial<OperationContext['customer']> = {},
  operationId: string | null = OP_1,
): OperationContext {
  return {
    requestId: REQUEST_ID,
    ...(operationId !== null ? { operationId } : {}),
    customer: {
      tenantId: TENANT_A,
      connectionId: CONN_GEN,
      conversationId: CONV_1,
      requesterId: REQ_A1,
      sourceMessageIds: [MSG_1],
      controlRevision: 'rev-1',
      ...overrides,
    },
  };
}

function setup() {
  const authority = new FakeCustomerAuthorityResolver([
    {
      tenantId: TENANT_A,
      connectionId: CONN_GEN,
      scope: { kind: 'GENERAL' },
      activeRequesters: [REQ_A1, REQ_A2],
      currentControlRevision: 'rev-1',
    },
    {
      tenantId: TENANT_A,
      connectionId: CONN_RES,
      scope: { kind: 'RESTRICTED', resourceIds: [RES_1] },
      activeRequesters: [REQ_A1, REQ_A2],
      currentControlRevision: 'rev-1',
    },
  ]);

  const env = new FakeBookingMutationEnvironment(NOW_ISO);
  env.setResourceName(RES_1, 'Martin');
  env.setResourceName(RES_2, 'Sofia');
  env.addService({
    tenantId: TENANT_A,
    id: SVC_FREE,
    name: 'Corte',
    durationMinutes: 30,
    price: '8000.00',
    requiredDeposit: '0.00',
    compatibleResourceIds: [RES_1, RES_2],
  });
  env.addService({
    tenantId: TENANT_A,
    id: SVC_DEPOSIT,
    name: 'Color',
    durationMinutes: 90,
    price: '15000.00',
    requiredDeposit: '3000.00',
    compatibleResourceIds: [RES_1],
  });

  const baseBooking = {
    tenantId: TENANT_A,
    serviceId: SVC_FREE,
    serviceName: 'Corte',
    status: 'CONFIRMED' as const,
    requiredDeposit: '0.00',
    price: '8000.00',
    rescheduleCount: 0,
    maxReschedules: 2,
    lateNoticeMs: 10 * 60 * 60_000,
  };
  env.addBooking({
    ...baseBooking,
    id: BK_CONFIRMED,
    requesterId: REQ_A1,
    resourceId: RES_1,
    resourceName: 'Martin',
    startAt: '2026-12-11T14:00:00Z',
    endAt: '2026-12-11T14:30:00Z',
  });
  env.addBooking({
    ...baseBooking,
    id: BK_FOREIGN,
    requesterId: REQ_A2,
    resourceId: RES_1,
    resourceName: 'Martin',
    startAt: '2026-12-11T15:00:00Z',
    endAt: '2026-12-11T15:30:00Z',
  });
  env.addBooking({
    ...baseBooking,
    id: BK_RES2,
    requesterId: REQ_A1,
    resourceId: RES_2,
    resourceName: 'Sofia',
    startAt: '2026-12-11T16:00:00Z',
    endAt: '2026-12-11T16:30:00Z',
  });

  const executor = new CentralizedCustomerToolExecutor({
    authority,
    ports: env.asPorts(),
  });
  return { authority, env, executor };
}

it('fails closed for HOLD and confirmation without operation recovery', async () => {
  const { authority, env, executor } = setup();
  const slot = {
    serviceId: SVC_FREE,
    resource: { mode: 'SPECIFIC' as const, resourceId: RES_1 },
    startAt: '2026-12-12T12:00:00Z',
  };
  const hold = await executor.execute('createHold', { slot }, makeContext());
  if (hold.kind !== 'ok') throw new Error('Expected a valid HOLD');
  const createHold = vi.spyOn(env.bookingMutations, 'createHold');
  const confirm = vi.spyOn(env.bookingMutations, 'confirmHoldWithoutDeposit');
  const withoutRecovery = new CentralizedCustomerToolExecutor({
    authority,
    ports: { bookingMutations: env.bookingMutations },
  });
  const before = structuredClone([
    env.bookings,
    env.occupiedSlots,
    env.confirmations,
    env.effectCounts,
  ]);
  await expect(
    withoutRecovery.execute(
      'createHold',
      {
        slot: { ...slot, startAt: '2026-12-12T13:00:00Z' },
      },
      makeContext({}, OP_2),
    ),
  ).resolves.toEqual(refused('external_dependency', 'tool_unavailable'));
  await expect(
    withoutRecovery.execute(
      'confirmHoldWithoutDeposit',
      {
        bookingId: hold.value.booking.id,
        confirmationId: hold.value.confirmationId,
      },
      makeContext({}, OP_2),
    ),
  ).resolves.toEqual(refused('external_dependency', 'tool_unavailable'));
  expect(createHold).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect([
    env.bookings,
    env.occupiedSlots,
    env.confirmations,
    env.effectCounts,
  ]).toEqual(before);
});

it.each([
  ['price', { price: '9000.00' }, 'conflict', 'state_changed'],
  ['resource', { resourceId: RES_2 }, 'conflict', 'state_changed'],
  ['start', { startAt: '2026-12-12T13:00:00Z' }, 'conflict', 'state_changed'],
  [
    'deposit',
    { requiredDeposit: '1000.00' },
    'rule_violation',
    'deposit_required',
  ],
] as const)(
  'preserves an unconfirmed HOLD when its %s changes after preparation',
  async (_field, change, code, reason) => {
    const { executor, env } = setup();
    const hold = await executor.execute(
      'createHold',
      {
        slot: {
          serviceId: SVC_FREE,
          resource: { mode: 'SPECIFIC', resourceId: RES_1 },
          startAt: '2026-12-12T12:00:00Z',
        },
      },
      makeContext(),
    );
    if (hold.kind !== 'ok') throw new Error('Expected a valid HOLD');
    const bookingId = hold.value.booking.id;
    const prep = await executor.execute(
      'prepareCustomerAction',
      {
        action: { kind: 'CONFIRM_HOLD', bookingId },
      },
      makeContext(),
    );
    if (prep.kind !== 'ok') throw new Error('Expected HOLD preparation');
    const booking = env.bookings.get(bookingId);
    if (!booking) throw new Error('Missing HOLD fixture');
    Object.assign(booking, change);
    const before = structuredClone([
      env.bookings,
      env.occupiedSlots,
      env.confirmations,
      env.effectCounts,
    ]);
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        {
          bookingId,
          confirmationId: prep.value.confirmationId,
        },
        makeContext({}, OP_2),
      ),
    ).resolves.toEqual(refused(code, reason));
    expect([
      env.bookings,
      env.occupiedSlots,
      env.confirmations,
      env.effectCounts,
    ]).toEqual(before);
  },
);

describe('AGT-02 I4 — prepareCustomerAction & createHold (doubles)', () => {
  it.each([
    {
      kind: 'JOIN_WAITLIST',
      serviceId: SVC_FREE,
      resource: { mode: 'ANY' },
      from: NOW_ISO,
      to: NOW_ISO,
    },
    { kind: 'CLAIM_INVITATION', invitationId: BK_CONFIRMED },
    { kind: 'LEAVE_WAITLIST', entryId: BK_CONFIRMED },
    { kind: 'NOTICE_PREFERENCES', choice: 'BOTH' },
    { kind: 'REPORT_INABILITY_TO_ATTACH', sourceMessageId: MSG_1 },
    { kind: 'REQUEST_DELETION' },
    { kind: 'WITHDRAW_DELETION' },
  ])('rejects deferred CustomerAction %j with zero calls', async (action) => {
    const { executor, authority, env } = setup();
    await expect(
      executor.execute('prepareCustomerAction', { action }, makeContext()),
    ).resolves.toEqual(refused('validation', 'invalid_arguments'));
    expect(authority.calls).toHaveLength(0);
    expect(env.prepareCalls).toBe(0);
  });

  it('prepares available action without occupancy and enforces scope, restriction, takeover, and ambiguity in createHold', async () => {
    const { executor, authority, env } = setup();
    const bookingsBefore = env.bookings.size;
    const prepared = await executor.execute(
      'prepareCustomerAction',
      { action: { kind: 'CANCEL', bookingId: BK_CONFIRMED } },
      makeContext(),
    );
    expect(prepared.kind).toBe('ok');
    expect(JSON.stringify(prepared)).not.toContain('PREP-INTERNAL-SENTINEL');
    expect(env.bookings.size).toBe(bookingsBefore);

    const slot = {
      serviceId: SVC_FREE,
      resource: { mode: 'SPECIFIC' as const, resourceId: RES_2 },
      startAt: '2026-12-12T13:00:00Z',
    };
    await expect(
      executor.execute(
        'createHold',
        { slot },
        makeContext({ connectionId: CONN_RES }, OP_1),
      ),
    ).resolves.toEqual(refused('not_found'));

    // Incompatible service/resource selection -> incompatible_resource
    await expect(
      executor.execute(
        'createHold',
        {
          slot: {
            serviceId: SVC_DEPOSIT,
            resource: { mode: 'SPECIFIC', resourceId: RES_2 },
            startAt: '2026-12-12T13:00:00Z',
          },
        },
        makeContext({}, OP_1),
      ),
    ).resolves.toEqual(refused('rule_violation', 'incompatible_resource'));

    // Missing backend operationId fails closed before authority
    await expect(
      executor.execute('createHold', { slot }, makeContext({}, null)),
    ).resolves.toEqual(refused('unauthorized', 'invalid_context'));

    // BLOCKED requester -> requester_not_eligible without internal label
    env.setRestriction(TENANT_A, REQ_A1, 'BLOCKED');
    const blocked = await executor.execute(
      'createHold',
      { slot },
      makeContext({}, OP_1),
    );
    expect(blocked).toEqual(
      refused('rule_violation', 'requester_not_eligible'),
    );
    expect(JSON.stringify(blocked)).not.toContain('BLOCKED');
    env.setRestriction(TENANT_A, REQ_A1, null);

    // Takeover blocks new admission; ambiguity suspension alone does not
    authority.patchConnection(TENANT_A, CONN_GEN, { takeoverActive: true });
    await expect(
      executor.execute('createHold', { slot }, makeContext({}, OP_1)),
    ).resolves.toEqual(refused('conflict', 'takeover_active'));
    expect(env.effectCounts.createHold).toBe(0);

    authority.patchConnection(TENANT_A, CONN_GEN, {
      takeoverActive: false,
      ambiguitySuspended: true,
    });
    const hold = await executor.execute(
      'createHold',
      { slot, attendeeName: 'Ana' },
      makeContext({}, OP_1),
    );
    expect(hold.kind).toBe('ok');
    if (hold.kind === 'ok') {
      expect(hold.value.booking.status).toBe('HOLD');
      expect(hold.value.payment).toEqual({ kind: 'NOT_REQUIRED' });
    }
    expect(JSON.stringify(hold)).not.toContain('NEVER-EXPOSE');
    expect(env.effectCounts.createHold).toBe(1);
  });
});

describe('AGT-02 I5 — confirmHoldWithoutDeposit & D3A recovery', () => {
  it('enforces deposit gate, confirmation freshness, replay/conflict, reconciliation, and takeover recovery', async () => {
    const { executor, authority, env } = setup();

    const depHold = await executor.execute(
      'createHold',
      {
        slot: {
          serviceId: SVC_DEPOSIT,
          resource: { mode: 'SPECIFIC', resourceId: RES_1 },
          startAt: '2026-12-12T10:00:00Z',
        },
      },
      makeContext({}, OP_1),
    );
    expect(depHold.kind).toBe('ok');
    if (depHold.kind === 'ok') {
      await expect(
        executor.execute(
          'confirmHoldWithoutDeposit',
          {
            bookingId: depHold.value.booking.id,
            confirmationId: depHold.value.confirmationId,
          },
          makeContext({}, OP_2),
        ),
      ).resolves.toEqual(refused('rule_violation', 'deposit_required'));
    }

    const holdOp = '77777777-7777-4777-8777-777777777783';
    const confirmOp = '77777777-7777-4777-8777-777777777784';
    const freeHold = await executor.execute(
      'createHold',
      {
        slot: {
          serviceId: SVC_FREE,
          resource: { mode: 'SPECIFIC', resourceId: RES_1 },
          startAt: '2026-12-12T11:00:00Z',
        },
      },
      makeContext({}, holdOp),
    );
    expect(freeHold.kind).toBe('ok');
    if (freeHold.kind !== 'ok') return;

    const confirmArgs = {
      bookingId: freeHold.value.booking.id,
      confirmationId: freeHold.value.confirmationId,
    };
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmArgs,
        makeContext({ requesterId: REQ_A2 }, confirmOp),
      ),
    ).resolves.toEqual(refused('not_found'));

    // Expired confirmation fails with confirmation_expired (prepared token has 5m TTL)
    const expPrep = await executor.execute(
      'prepareCustomerAction',
      {
        action: { kind: 'CONFIRM_HOLD', bookingId: freeHold.value.booking.id },
      },
      makeContext(),
    );
    expect(expPrep.kind).toBe('ok');
    if (expPrep.kind === 'ok') {
      const savedNow = env.nowMs;
      env.nowMs += 6 * 60_000;
      await expect(
        executor.execute(
          'confirmHoldWithoutDeposit',
          {
            bookingId: freeHold.value.booking.id,
            confirmationId: expPrep.value.confirmationId,
          },
          makeContext({}, confirmOp),
        ),
      ).resolves.toEqual(refused('conflict', 'confirmation_expired'));
      env.nowMs = savedNow;
    }

    const confirmed = await executor.execute(
      'confirmHoldWithoutDeposit',
      confirmArgs,
      makeContext({}, confirmOp),
    );
    expect(confirmed).toEqual({
      kind: 'ok',
      value: { bookingId: freeHold.value.booking.id, status: 'CONFIRMED' },
    });
    expect(env.effectCounts.confirmHoldWithoutDeposit).toBe(1);

    // Replay under takeover recovers recorded result with no second effect
    authority.patchConnection(TENANT_A, CONN_GEN, { takeoverActive: true });
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmArgs,
        makeContext({}, confirmOp),
      ),
    ).resolves.toEqual(confirmed);
    // Different fingerprint on same operationId -> operation_id_conflict
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        {
          bookingId: BK_CONFIRMED,
          confirmationId: freeHold.value.confirmationId,
        },
        makeContext({}, confirmOp),
      ),
    ).resolves.toEqual(refused('conflict', 'operation_id_conflict'));

    // Uncertain outcome reconciles without blind retry
    const uncertainOp = '77777777-7777-4777-8777-777777777785';
    const uCtx = makeContext({}, uncertainOp);
    env.seedOperation(
      TENANT_A,
      REQ_A1,
      'confirmHoldWithoutDeposit',
      uncertainOp,
      {
        state: 'uncertain',
        inputFingerprint: computeOperationFingerprint(
          uCtx.customer,
          'confirmHoldWithoutDeposit',
          confirmArgs,
        ),
        resolvedResult: confirmed,
      },
    );
    await expect(
      executor.execute('confirmHoldWithoutDeposit', confirmArgs, uCtx),
    ).resolves.toEqual(confirmed);
    expect(env.reconcileCalls).toBe(1);

    // Expired retention stops for reconciliation
    const expiredOp = '77777777-7777-4777-8777-777777777786';
    env.seedOperation(
      TENANT_A,
      REQ_A1,
      'confirmHoldWithoutDeposit',
      expiredOp,
      { state: 'retention_expired' },
    );
    await expect(
      executor.execute(
        'confirmHoldWithoutDeposit',
        confirmArgs,
        makeContext({}, expiredOp),
      ),
    ).resolves.toEqual(refused('conflict', 'reconciliation_required'));
    expect(env.effectCounts.confirmHoldWithoutDeposit).toBe(1);
  });

  it('does not replay a recorded operation from the graph without dialogue evidence', async () => {
    const env = new FakeBookingMutationEnvironment(NOW_ISO);
    const batch = { ...replyBatch, deadlineAt: '2026-12-10T10:05:00Z' };
    const opId = deriveBatchOperationId(batch, 0);
    const args = {
      bookingId: BK_CONFIRMED,
      confirmationId: '77777777-7777-4777-8777-777777777799',
    };
    const authority = new FakeCustomerAuthorityResolver([
      {
        tenantId: batch.context.tenantId,
        connectionId: batch.context.connectionId,
        scope: { kind: 'GENERAL' },
        activeRequesters: [batch.context.requesterId],
        takeoverActive: true,
      },
    ]);
    env.seedOperation(
      batch.context.tenantId,
      batch.context.requesterId,
      'confirmHoldWithoutDeposit',
      opId,
      {
        state: 'recorded',
        inputFingerprint: computeOperationFingerprint(
          batch.context,
          'confirmHoldWithoutDeposit',
          args,
        ),
        result: {
          kind: 'ok',
          value: { bookingId: BK_CONFIRMED, status: 'CONFIRMED' },
        },
      },
    );
    const prepareDraft = vi.fn(() => DRAFT_ID);
    const runtime = new GraphConversationRuntime({
      checkpointer: new MemorySaver(),
      profile: { provider: 'fake', model: 'scripted-v1', profile: 'tools' },
      model: new ScriptedModel({
        kind: 'proposal',
        proposal: { name: 'confirmHoldWithoutDeposit', arguments: args },
      }),
      tools: new CentralizedCustomerToolExecutor({
        authority,
        ports: env.asPorts(),
      }),
      now: () => Date.parse(NOW_ISO),
      artifacts: { prepareDraft, prepareSummary: () => SUMMARY_ID },
    });
    await expect(runtime.execute(batch)).resolves.toMatchObject({
      kind: 'reply_prepared',
    });
    expect(prepareDraft).toHaveBeenCalledWith(
      batch,
      expect.objectContaining({
        kind: 'refused',
        reason: 'confirmation_not_found',
      }),
    );
    expect(authority.calls).toHaveLength(0);
    expect(env.effectCounts.confirmHoldWithoutDeposit).toBe(0);
  });
});

describe('AGT-02 I6 & I7 — cancelOwnBooking & rescheduleOwnBooking', () => {
  const destination = {
    serviceId: SVC_FREE,
    resource: { mode: 'SPECIFIC' as const, resourceId: RES_1 },
    startAt: '2026-12-12T15:00:00Z',
  };
  const destinationTerms = {
    tenantId: TENANT_A,
    id: SVC_FREE,
    name: 'Corte',
    durationMinutes: 30,
    price: '8000.00',
    requiredDeposit: '1000.00',
    compatibleResourceIds: [RES_1, RES_2],
  };

  it.each([
    ['price', { price: '9500.00' }],
    ['duration', { durationMinutes: 45 }],
    ['deposit', { requiredDeposit: '0.00' }],
    ['deposit increase', { requiredDeposit: '1500.00' }],
    ['fresh unsupported deposit increase', null],
  ] as const)(
    'rejects a destination %s without touching the original booking',
    async (_field, change) => {
      const { executor, env } = setup();
      const terms = {
        ...destinationTerms,
        requiredDeposit:
          _field === 'price' || _field === 'duration'
            ? '0.00'
            : destinationTerms.requiredDeposit,
      };
      env.addService(terms);
      const action = {
        kind: 'RESCHEDULE' as const,
        bookingId: BK_CONFIRMED,
        slot: destination,
      };
      const prep = await executor.execute(
        'prepareCustomerAction',
        { action },
        makeContext(),
      );
      if (prep.kind !== 'ok')
        throw new Error('Expected reschedule preparation');
      if (change) env.addService({ ...terms, ...change });
      const before = structuredClone([
        env.bookings,
        env.occupiedSlots,
        env.confirmations,
        env.effectCounts,
      ]);
      await expect(
        executor.execute(
          'rescheduleOwnBooking',
          {
            bookingId: BK_CONFIRMED,
            slot: destination,
            confirmationId: prep.value.confirmationId,
          },
          makeContext(),
        ),
      ).resolves.toEqual(
        change
          ? refused('conflict', 'state_changed')
          : refused('external_dependency', 'tool_unavailable'),
      );
      expect([
        env.bookings,
        env.occupiedSlots,
        env.confirmations,
        env.effectCounts,
      ]).toEqual(before);
    },
  );

  it('never calls cancellation or rescheduling facades without recovery', async () => {
    const { executor, authority, env } = setup();
    const cancel = await executor.execute(
      'prepareCustomerAction',
      {
        action: { kind: 'CANCEL', bookingId: BK_CONFIRMED },
      },
      makeContext(),
    );
    const move = await executor.execute(
      'prepareCustomerAction',
      {
        action: {
          kind: 'RESCHEDULE',
          bookingId: BK_CONFIRMED,
          slot: destination,
        },
      },
      makeContext(),
    );
    if (cancel.kind !== 'ok' || move.kind !== 'ok')
      throw new Error('Expected preparations');
    const cancelCall = vi.spyOn(env.bookingMutations, 'cancelOwnBooking');
    const moveCall = vi.spyOn(env.bookingMutations, 'rescheduleOwnBooking');
    const withoutRecovery = new CentralizedCustomerToolExecutor({
      authority,
      ports: { bookingMutations: env.bookingMutations },
    });
    const before = structuredClone([
      env.bookings,
      env.occupiedSlots,
      env.confirmations,
      env.effectCounts,
    ]);
    await expect(
      withoutRecovery.execute(
        'cancelOwnBooking',
        {
          bookingId: BK_CONFIRMED,
          confirmationId: cancel.value.confirmationId,
        },
        makeContext(),
      ),
    ).resolves.toEqual(refused('external_dependency', 'tool_unavailable'));
    await expect(
      withoutRecovery.execute(
        'rescheduleOwnBooking',
        {
          bookingId: BK_CONFIRMED,
          slot: destination,
          confirmationId: move.value.confirmationId,
        },
        makeContext(),
      ),
    ).resolves.toEqual(refused('external_dependency', 'tool_unavailable'));
    expect(cancelCall).not.toHaveBeenCalled();
    expect(moveCall).not.toHaveBeenCalled();
    expect([
      env.bookings,
      env.occupiedSlots,
      env.confirmations,
      env.effectCounts,
    ]).toEqual(before);
  });

  it.each([
    ['0.00', 'NONE'],
    ['1000.00', 'PERSONNEL_REQUIRED'],
  ])(
    'enforces late cancellation acceptance and replays financial handling with deposit %s',
    async (deposit, financialHandling) => {
      const { executor, authority, env } = setup();
      const booking = env.bookings.get(BK_CONFIRMED);
      if (!booking) throw new Error('Missing cancellation fixture');
      booking.requiredDeposit = deposit;
      await expect(
        executor.execute(
          'cancelOwnBooking',
          {
            bookingId: BK_CONFIRMED,
            confirmationId: OP_1,
            adminException: true,
          },
          makeContext({}, OP_1),
        ),
      ).resolves.toEqual(refused('validation', 'invalid_arguments'));
      expect(authority.calls).toHaveLength(0);

      await expect(
        executor.execute(
          'cancelOwnBooking',
          { bookingId: BK_FOREIGN, confirmationId: OP_1 },
          makeContext({}, OP_1),
        ),
      ).resolves.toEqual(refused('not_found'));

      env.nowMs = Date.parse('2026-12-11T08:00:00Z');
      const prep = await executor.execute(
        'prepareCustomerAction',
        { action: { kind: 'CANCEL', bookingId: BK_CONFIRMED } },
        makeContext(),
      );
      if (prep.kind !== 'ok' || !prep.value.lateConsequence)
        throw new Error('Expected a late cancellation consequence');
      const occupancy = env.occupiedSlots.size;

      await expect(
        executor.execute(
          'cancelOwnBooking',
          {
            bookingId: BK_CONFIRMED,
            confirmationId: prep.value.confirmationId,
          },
          makeContext({}, OP_1),
        ),
      ).resolves.toEqual(
        refused('rule_violation', 'late_change_requires_acceptance'),
      );

      const cancelArgs = {
        bookingId: BK_CONFIRMED,
        confirmationId: prep.value.confirmationId,
        lateAcceptanceId: prep.value.lateConsequence.acceptanceId,
      };
      await expect(
        executor.execute(
          'cancelOwnBooking',
          {
            ...cancelArgs,
            lateAcceptanceId: OP_2,
          },
          makeContext({}, OP_1),
        ),
      ).resolves.toEqual(
        refused('rule_violation', 'late_change_requires_acceptance'),
      );
      expect(env.effectCounts.cancelOwnBooking).toBe(0);
      expect(env.occupiedSlots.size).toBe(occupancy);
      const expectedCancelled = {
        kind: 'ok',
        value: {
          bookingId: BK_CONFIRMED,
          status: 'CANCELLED',
          financialHandling,
        },
      };
      await expect(
        executor.execute('cancelOwnBooking', cancelArgs, makeContext({}, OP_1)),
      ).resolves.toEqual(expectedCancelled);
      // Replay same operationId returns recorded result without a second effect
      await expect(
        executor.execute('cancelOwnBooking', cancelArgs, makeContext({}, OP_1)),
      ).resolves.toEqual(expectedCancelled);
      expect(env.effectCounts.cancelOwnBooking).toBe(1);
      expect(env.occupiedSlots.size).toBe(occupancy - 1);
    },
  );

  it('checks origin/destination scopes, slot conflict, late acceptance, replay, and the reschedule limit', async () => {
    const { executor, env } = setup();
    const newSlotRes1 = {
      serviceId: SVC_FREE,
      resource: { mode: 'SPECIFIC' as const, resourceId: RES_1 },
      startAt: '2026-12-12T15:00:00Z',
    };
    const newSlotRes2 = {
      serviceId: SVC_FREE,
      resource: { mode: 'SPECIFIC' as const, resourceId: RES_2 },
      startAt: '2026-12-12T16:00:00Z',
    };

    // Origin out of scope and destination out of scope both return not_found
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        { bookingId: BK_RES2, slot: newSlotRes1, confirmationId: OP_1 },
        makeContext({ connectionId: CONN_RES }, OP_1),
      ),
    ).resolves.toEqual(refused('not_found'));
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        { bookingId: BK_CONFIRMED, slot: newSlotRes2, confirmationId: OP_1 },
        makeContext({ connectionId: CONN_RES }, OP_1),
      ),
    ).resolves.toEqual(refused('not_found'));
    expect(env.bookings.get(BK_CONFIRMED)?.startAt).toBe(
      '2026-12-11T14:00:00Z',
    );

    // Occupied destination preserves original booking untouched
    const occupiedSlot = {
      serviceId: SVC_FREE,
      resource: { mode: 'SPECIFIC' as const, resourceId: RES_1 },
      startAt: '2026-12-11T15:00:00Z',
    };
    const occPrep = await executor.execute(
      'prepareCustomerAction',
      {
        action: {
          kind: 'RESCHEDULE',
          bookingId: BK_CONFIRMED,
          slot: occupiedSlot,
        },
      },
      makeContext({ connectionId: CONN_RES }),
    );
    expect(occPrep.kind).toBe('ok');
    if (occPrep.kind === 'ok') {
      await expect(
        executor.execute(
          'rescheduleOwnBooking',
          {
            bookingId: BK_CONFIRMED,
            slot: occupiedSlot,
            confirmationId: occPrep.value.confirmationId,
          },
          makeContext({ connectionId: CONN_RES }, OP_1),
        ),
      ).resolves.toEqual(refused('conflict', 'slot_unavailable'));
      expect(env.bookings.get(BK_CONFIRMED)?.startAt).toBe(
        '2026-12-11T14:00:00Z',
      );
    }

    // Fresh confirmation succeeds, strips internal fields, and replays via operationId
    const freshPrep = await executor.execute(
      'prepareCustomerAction',
      {
        action: {
          kind: 'RESCHEDULE',
          bookingId: BK_CONFIRMED,
          slot: newSlotRes1,
        },
      },
      makeContext({ connectionId: CONN_RES }),
    );
    if (freshPrep.kind !== 'ok')
      throw new Error('Expected fresh reschedule preparation');

    const moveArgs = {
      bookingId: BK_CONFIRMED,
      slot: newSlotRes1,
      confirmationId: freshPrep.value.confirmationId,
    };
    const moved = await executor.execute(
      'rescheduleOwnBooking',
      moveArgs,
      makeContext({ connectionId: CONN_RES }, OP_2),
    );
    expect(moved).toEqual({
      kind: 'ok',
      value: {
        booking: {
          id: BK_CONFIRMED,
          serviceName: 'Corte',
          resourceName: 'Martin',
          startAt: '2026-12-12T15:00:00Z',
          endAt: '2026-12-12T15:30:00.000Z',
          status: 'CONFIRMED',
        },
        terms: {
          totalPrice: '8000.00',
          currency: 'ARS',
          requiredDeposit: '0.00',
          cancellationPolicy: 'Aviso con 10 horas de anticipacion',
          reschedulePolicy: 'Hasta 2 reprogramaciones permitidas',
        },
        supplementalDeposit: null,
      },
    });
    expect(JSON.stringify(moved)).not.toContain('RESCHEDULE-INTERNAL-SENTINEL');
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        moveArgs,
        makeContext({ connectionId: CONN_RES }, OP_2),
      ),
    ).resolves.toEqual(moved);
    expect(env.effectCounts.rescheduleOwnBooking).toBe(1);

    // Late reschedule requires explicit lateAcceptanceId; reaching maxReschedules returns reschedule_limit_reached
    env.nowMs = Date.parse('2026-12-12T08:00:00Z');
    const lateSlot = {
      serviceId: SVC_FREE,
      resource: { mode: 'SPECIFIC' as const, resourceId: RES_1 },
      startAt: '2026-12-12T17:00:00Z',
    };
    const latePrep = await executor.execute(
      'prepareCustomerAction',
      {
        action: { kind: 'RESCHEDULE', bookingId: BK_CONFIRMED, slot: lateSlot },
      },
      makeContext({ connectionId: CONN_RES }),
    );
    if (latePrep.kind !== 'ok' || !latePrep.value.lateConsequence)
      throw new Error('Expected a late reschedule consequence');

    const op3 = '77777777-7777-4777-8777-777777777787';
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        {
          bookingId: BK_CONFIRMED,
          slot: lateSlot,
          confirmationId: latePrep.value.confirmationId,
        },
        makeContext({ connectionId: CONN_RES }, op3),
      ),
    ).resolves.toEqual(
      refused('rule_violation', 'late_change_requires_acceptance'),
    );
    const lateArgs = {
      bookingId: BK_CONFIRMED,
      slot: lateSlot,
      confirmationId: latePrep.value.confirmationId,
      lateAcceptanceId: latePrep.value.lateConsequence.acceptanceId,
    };
    const lateContext = makeContext({ connectionId: CONN_RES }, op3);
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        {
          ...lateArgs,
          lateAcceptanceId: OP_2,
        },
        lateContext,
      ),
    ).resolves.toEqual(
      refused('rule_violation', 'late_change_requires_acceptance'),
    );
    expect(env.effectCounts.rescheduleOwnBooking).toBe(1);
    const lateResult = await executor.execute(
      'rescheduleOwnBooking',
      lateArgs,
      lateContext,
    );
    expect(lateResult).toMatchObject({
      kind: 'ok',
      value: { booking: { startAt: '2026-12-12T17:00:00Z' } },
    });
    await expect(
      executor.execute('rescheduleOwnBooking', lateArgs, lateContext),
    ).resolves.toEqual(lateResult);
    expect(env.effectCounts.rescheduleOwnBooking).toBe(2);

    const op4 = '77777777-7777-4777-8777-777777777788';
    const limitPrep = await executor.execute(
      'prepareCustomerAction',
      {
        action: {
          kind: 'RESCHEDULE',
          bookingId: BK_CONFIRMED,
          slot: newSlotRes1,
        },
      },
      makeContext(),
    );
    if (limitPrep.kind !== 'ok' || !limitPrep.value.lateConsequence)
      throw new Error('Expected a fresh preparation at the limit');
    await expect(
      executor.execute(
        'rescheduleOwnBooking',
        {
          bookingId: BK_CONFIRMED,
          slot: newSlotRes1,
          confirmationId: limitPrep.value.confirmationId,
          lateAcceptanceId: limitPrep.value.lateConsequence.acceptanceId,
        },
        makeContext({ connectionId: CONN_RES }, op4),
      ),
    ).resolves.toEqual(refused('rule_violation', 'reschedule_limit_reached'));
    expect(env.effectCounts.rescheduleOwnBooking).toBe(2);
  });
});
