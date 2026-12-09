import {
  CentralizedCustomerToolExecutor,
  type OperationContext,
} from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import {
  FakeAvailabilityReadPort,
  FakeOwnBookingsReadPort,
} from './doubles/agent-read-facades.double.js';
import { CustomerIdentityDouble } from './doubles/customer-identity.double.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const CONN_A_GEN = '33333333-3333-4333-8333-333333333331';
const CONN_A_RES = '33333333-3333-4333-8333-333333333332';
const CONN_B_GEN = '33333333-3333-4333-8333-333333333333';
const CONV_1 = '44444444-4444-4444-8444-444444444441';
const REQ_A1 = '55555555-5555-4555-8555-555555555551';
const REQ_A2 = '55555555-5555-4555-8555-555555555552';
const REQ_B1 = '55555555-5555-4555-8555-555555555553';
const MSG_1 = '66666666-6666-4666-8666-666666666661';
const REQUEST_ID = '77777777-7777-4777-8777-777777777771';
const RES_1 = '88888888-8888-4888-8888-888888888881';
const RES_2 = '88888888-8888-4888-8888-888888888882';
const SVC_1 = '99999999-9999-4999-8999-999999999991';
const BK_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const BK_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const BK_3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const BK_4 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const BK_5 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';

function makeContext(
  overrides: Partial<OperationContext['customer']> = {},
): OperationContext {
  return {
    requestId: REQUEST_ID,
    customer: {
      tenantId: TENANT_A,
      connectionId: CONN_A_GEN,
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
      connectionId: CONN_A_GEN,
      scope: { kind: 'GENERAL' },
      activeRequesters: [REQ_A1, REQ_A2],
      currentControlRevision: 'rev-1',
    },
    {
      tenantId: TENANT_A,
      connectionId: CONN_A_RES,
      scope: { kind: 'RESTRICTED', resourceIds: [RES_1] },
      activeRequesters: [REQ_A1, REQ_A2],
      currentControlRevision: 'rev-1',
    },
    {
      tenantId: TENANT_B,
      connectionId: CONN_B_GEN,
      scope: { kind: 'GENERAL' },
      activeRequesters: [REQ_B1],
      currentControlRevision: 'rev-1',
    },
  ]);

  const availability = new FakeAvailabilityReadPort([
    {
      tenantId: TENANT_A,
      serviceId: SVC_1,
      resourceId: RES_1,
      startAt: '2026-12-10T13:00:00Z',
      endAt: '2026-12-10T13:30:00Z',
      price: '8000.00',
      internalNote: 'AVAIL-INTERNAL-SENTINEL',
    },
    {
      tenantId: TENANT_A,
      serviceId: SVC_1,
      resourceId: RES_2,
      startAt: '2026-12-10T14:00:00Z',
      endAt: '2026-12-10T14:30:00Z',
      price: '8000.00',
    },
    {
      tenantId: TENANT_B,
      serviceId: SVC_1,
      resourceId: RES_1,
      startAt: '2026-12-10T15:00:00Z',
      endAt: '2026-12-10T15:30:00Z',
      price: '9000.00',
    },
  ]);

  const ownBookings = new FakeOwnBookingsReadPort([
    {
      tenantId: TENANT_A,
      requesterId: REQ_A1,
      resourceId: RES_1,
      id: BK_1,
      serviceName: 'Corte',
      resourceName: 'Martin',
      startAt: '2026-12-12T14:00:00Z',
      endAt: '2026-12-12T14:30:00Z',
      status: 'CONFIRMED',
      currentRestriction: 'BLOCKED',
      blockedException: true,
      staffNotes: 'BOOKING-INTERNAL-SENTINEL',
    },
    {
      tenantId: TENANT_A,
      requesterId: REQ_A1,
      resourceId: RES_2,
      id: BK_2,
      serviceName: 'Color',
      resourceName: 'Sofia',
      startAt: '2026-12-13T14:00:00Z',
      endAt: '2026-12-13T15:30:00Z',
      status: 'HOLD',
    },
    {
      tenantId: TENANT_A,
      requesterId: REQ_A2,
      resourceId: RES_1,
      id: BK_3,
      serviceName: 'Corte',
      resourceName: 'Martin',
      startAt: '2026-12-14T14:00:00Z',
      endAt: '2026-12-14T14:30:00Z',
      status: 'CONFIRMED',
    },
    {
      tenantId: TENANT_A,
      requesterId: REQ_A1,
      resourceId: RES_1,
      id: BK_4,
      serviceName: 'Corte',
      resourceName: 'Martin',
      startAt: '2026-12-15T14:00:00Z',
      endAt: '2026-12-15T14:30:00Z',
      status: 'CANCELLED',
    },
    {
      tenantId: TENANT_B,
      requesterId: REQ_B1,
      resourceId: RES_1,
      id: BK_5,
      serviceName: 'Corte B',
      resourceName: 'Laura',
      startAt: '2026-12-16T14:00:00Z',
      endAt: '2026-12-16T14:30:00Z',
      status: 'CONFIRMED',
    },
  ]);

  const executor = new CentralizedCustomerToolExecutor({
    authority,
    ports: { availability, ownBookings },
  });

  return { authority, availability, ownBookings, executor };
}

describe('AGT-02 I2 — findFreeSlots & listOwnBookings isolation', () => {
  it('bounds ANY resource selection to restricted connection scope and hides foreign SPECIFIC resources', async () => {
    const { executor, availability } = setup();
    const args = {
      serviceId: SVC_1,
      resource: { mode: 'ANY' as const },
      from: '2026-12-10',
      to: '2026-12-10',
    };

    const general = await executor.execute(
      'findFreeSlots',
      args,
      makeContext(),
    );
    expect(general.kind).toBe('ok');
    if (general.kind === 'ok') {
      expect(general.value.items).toHaveLength(2);
    }
    expect(JSON.stringify(general)).not.toContain('AVAIL-INTERNAL-SENTINEL');

    // ANY on a restricted connection only returns RES_1, never RES_2
    const restricted = await executor.execute(
      'findFreeSlots',
      args,
      makeContext({ connectionId: CONN_A_RES }),
    );
    expect(restricted).toEqual({
      kind: 'ok',
      value: {
        items: [
          {
            selection: {
              serviceId: SVC_1,
              resource: { mode: 'SPECIFIC', resourceId: RES_1 },
              startAt: '2026-12-10T13:00:00Z',
            },
            endAt: '2026-12-10T13:30:00Z',
            price: '8000.00',
          },
        ],
      },
    });

    // Requesting a resource outside connection scope returns not_found
    const foreignResource = await executor.execute(
      'findFreeSlots',
      { ...args, resource: { mode: 'SPECIFIC', resourceId: RES_2 } },
      makeContext({ connectionId: CONN_A_RES }),
    );
    expect(foreignResource).toEqual({
      kind: 'refused',
      error: { code: 'not_found', requestId: REQUEST_ID },
    });

    // Facade received trusted context separated from validated arguments
    expect(availability.calls[0]?.context.customer.tenantId).toBe(TENANT_A);
    expect(availability.calls[0]?.input).toEqual(args);
  });

  it('rejects invalid date ranges and extra fields in findFreeSlots before calling authority', async () => {
    const { executor, authority, availability } = setup();
    const invalidInputs = [
      {
        serviceId: SVC_1,
        resource: { mode: 'ANY' },
        from: '2026-12-12',
        to: '2026-12-10',
      },
      {
        serviceId: SVC_1,
        resource: { mode: 'ANY' },
        from: '2026-02-30',
        to: '2026-03-01',
      },
      {
        serviceId: SVC_1,
        resource: { mode: 'ANY', tenantId: TENANT_B },
        from: '2026-12-10',
        to: '2026-12-10',
      },
    ];
    for (const bad of invalidInputs) {
      const res = await executor.execute('findFreeSlots', bad, makeContext());
      expect(res).toEqual({
        kind: 'refused',
        error: {
          code: 'validation',
          reason: 'invalid_arguments',
          requestId: REQUEST_ID,
        },
      });
    }
    expect(authority.calls).toHaveLength(0);
    expect(availability.calls).toHaveLength(0);
  });

  it('isolates listOwnBookings across tenants, requesters, connection scope, and strips internal labels', async () => {
    const { executor, authority, ownBookings } = setup();

    const genA1 = await executor.execute('listOwnBookings', {}, makeContext());
    expect(genA1.kind).toBe('ok');
    if (genA1.kind === 'ok') {
      expect(genA1.value.items.map((item) => item.id)).toEqual([BK_1, BK_2]);
    }
    expect(JSON.stringify(genA1)).not.toMatch(
      /BLOCKED|blockedException|BOOKING-INTERNAL-SENTINEL/,
    );

    // Restricted connection only exposes bookings within [RES_1]
    const resA1 = await executor.execute(
      'listOwnBookings',
      {},
      makeContext({ connectionId: CONN_A_RES }),
    );
    expect(resA1.kind).toBe('ok');
    if (resA1.kind === 'ok') {
      expect(resA1.value.items.map((item) => item.id)).toEqual([BK_1]);
    }

    // Second requester in same tenant only sees BK_3
    const genA2 = await executor.execute(
      'listOwnBookings',
      {},
      makeContext({ requesterId: REQ_A2 }),
    );
    expect(genA2.kind).toBe('ok');
    if (genA2.kind === 'ok') {
      expect(genA2.value.items.map((item) => item.id)).toEqual([BK_3]);
    }

    // Second tenant only sees BK_5
    const genB1 = await executor.execute(
      'listOwnBookings',
      {},
      makeContext({
        tenantId: TENANT_B,
        connectionId: CONN_B_GEN,
        requesterId: REQ_B1,
      }),
    );
    expect(genB1.kind).toBe('ok');
    if (genB1.kind === 'ok') {
      expect(genB1.value.items.map((item) => item.id)).toEqual([BK_5]);
    }

    // Stale control revision is rejected before reaching ownBookings port
    const callsBefore = ownBookings.calls.length;
    authority.patchConnection(TENANT_A, CONN_A_GEN, {
      currentControlRevision: 'rev-2',
    });
    const stale = await executor.execute('listOwnBookings', {}, makeContext());
    expect(stale).toEqual({
      kind: 'refused',
      error: {
        code: 'conflict',
        reason: 'control_superseded',
        requestId: REQUEST_ID,
      },
    });
    expect(ownBookings.calls).toHaveLength(callsBefore);
  });

  it('aligns requester identity from CLI-01 CustomerIdentityDouble across connections and tenants', async () => {
    const { executor } = setup();
    const phone = '+5491155550100';
    const identity = new CustomerIdentityDouble([
      { id: REQ_A1, tenantId: TENANT_A, phone },
      { id: REQ_B1, tenantId: TENANT_B, phone },
    ]);

    const resolvedA = identity.resolve(TENANT_A, {
      provider: 'WAHA',
      providerInstanceKey: 'inst-a',
      connectionId: CONN_A_RES,
      externalSenderId: 'lid-1',
      verifiedPhoneE164: phone,
    });
    const resolvedB = identity.resolve(TENANT_B, {
      provider: 'WAHA',
      providerInstanceKey: 'inst-b',
      connectionId: CONN_B_GEN,
      externalSenderId: 'lid-1',
      verifiedPhoneE164: phone,
    });

    expect(resolvedA).toBe(REQ_A1);
    expect(resolvedB).toBe(REQ_B1);

    const aRes = await executor.execute(
      'listOwnBookings',
      {},
      makeContext({ connectionId: CONN_A_RES, requesterId: resolvedA }),
    );
    const bRes = await executor.execute(
      'listOwnBookings',
      {},
      makeContext({
        tenantId: TENANT_B,
        connectionId: CONN_B_GEN,
        requesterId: resolvedB,
      }),
    );
    expect(aRes.kind === 'ok' && aRes.value.items.map((b) => b.id)).toEqual([
      BK_1,
    ]);
    expect(bRes.kind === 'ok' && bRes.value.items.map((b) => b.id)).toEqual([
      BK_5,
    ]);
  });
});
