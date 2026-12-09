import {
  CentralizedCustomerToolExecutor,
  type OperationContext,
} from '../src/modules/agent/tools/index.js';
import { FakeCustomerAuthorityResolver } from './doubles/agent-authority.double.js';
import {
  FakeBusinessInformationReadPort,
  FakeServiceCatalogReadPort,
} from './doubles/agent-read-facades.double.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const CONN_GENERAL = '33333333-3333-4333-8333-333333333331';
const CONN_RESTRICTED = '33333333-3333-4333-8333-333333333332';
const CONV_A = '44444444-4444-4444-8444-444444444441';
const REQUESTER_A = '55555555-5555-4555-8555-555555555551';
const MSG_A = '66666666-6666-4666-8666-666666666661';
const REQ_ID = '77777777-7777-4777-8777-777777777771';
const RESOURCE_1 = '88888888-8888-4888-8888-888888888881';
const RESOURCE_2 = '88888888-8888-4888-8888-888888888882';
const SERVICE_1 = '99999999-9999-4999-8999-999999999991';
const SERVICE_2 = '99999999-9999-4999-8999-999999999992';
const SERVICE_INACTIVE = '99999999-9999-4999-8999-999999999993';
const SERVICE_B = '99999999-9999-4999-8999-999999999994';

function makeContext(
  overrides: Partial<OperationContext['customer']> = {},
): OperationContext {
  return {
    requestId: REQ_ID,
    customer: {
      tenantId: TENANT_A,
      connectionId: CONN_GENERAL,
      conversationId: CONV_A,
      requesterId: REQUESTER_A,
      sourceMessageIds: [MSG_A],
      controlRevision: 'rev-1',
      ...overrides,
    },
  };
}

function setup() {
  const authority = new FakeCustomerAuthorityResolver([
    {
      tenantId: TENANT_A,
      connectionId: CONN_GENERAL,
      scope: { kind: 'GENERAL' },
      activeRequesters: [REQUESTER_A],
      currentControlRevision: 'rev-1',
    },
    {
      tenantId: TENANT_A,
      connectionId: CONN_RESTRICTED,
      scope: { kind: 'RESTRICTED', resourceIds: [RESOURCE_1] },
      activeRequesters: [REQUESTER_A],
      currentControlRevision: 'rev-1',
    },
  ]);

  const businessInformation = new FakeBusinessInformationReadPort([
    {
      tenantId: TENANT_A,
      name: 'Barberia Centro',
      timezone: 'America/Argentina/Buenos_Aires',
      informationalHours: ['Lun-Vie 09:00-18:00'],
      whatsappLink: 'https://wa.me/5491100000001',
      internalNotes: 'INTERNAL-NOTE-SENTINEL',
      providerSecret: 'WAHA-SECRET-SENTINEL',
    },
    {
      tenantId: TENANT_B,
      name: 'Salon Ajeno',
      timezone: 'America/Argentina/Buenos_Aires',
      informationalHours: ['Mar-Sab 10:00-19:00'],
    },
  ]);

  const serviceCatalog = new FakeServiceCatalogReadPort([
    {
      tenantId: TENANT_A,
      id: SERVICE_1,
      name: 'Corte',
      durationMinutes: 30,
      price: '8000.00',
      active: true,
      compatibleResourceIds: [RESOURCE_1],
      internalCost: '2000.00',
      staffOnlyNotes: 'STAFF-NOTE-SENTINEL',
    },
    {
      tenantId: TENANT_A,
      id: SERVICE_2,
      name: 'Color',
      durationMinutes: 90,
      price: '15000.00',
      active: true,
      compatibleResourceIds: [RESOURCE_2],
    },
    {
      tenantId: TENANT_A,
      id: SERVICE_INACTIVE,
      name: 'Archivado',
      durationMinutes: 45,
      price: '5000.00',
      active: false,
      compatibleResourceIds: [RESOURCE_1],
    },
    {
      tenantId: TENANT_B,
      id: SERVICE_B,
      name: 'Servicio Ajeno',
      durationMinutes: 60,
      price: '12000.00',
      active: true,
      compatibleResourceIds: [RESOURCE_1],
    },
  ]);

  const executor = new CentralizedCustomerToolExecutor({
    authority,
    ports: { businessInformation, serviceCatalog },
  });

  return { authority, businessInformation, serviceCatalog, executor };
}

describe('AGT-02 I1 — CentralizedCustomerToolExecutor (profile & catalog)', () => {
  it('keeps authorized profile and scoped catalog reads available during takeover', async () => {
    const { executor, authority } = setup();
    authority.patchConnection(TENANT_A, CONN_RESTRICTED, {
      takeoverActive: true,
    });
    const ctx = makeContext({ connectionId: CONN_RESTRICTED });
    const profile = await executor.execute('getBusinessInformation', {}, ctx);
    const services = await executor.execute('listServices', {}, ctx);
    expect(profile).toMatchObject({
      kind: 'ok',
      value: { name: 'Barberia Centro' },
    });
    expect(services).toEqual({
      kind: 'ok',
      value: {
        items: [
          {
            id: SERVICE_1,
            name: 'Corte',
            durationMinutes: 30,
            price: '8000.00',
          },
        ],
      },
    });
    await expect(
      authority.resolve(ctx.customer, { tool: 'listServices', kind: 'read' }),
    ).resolves.toMatchObject({
      kind: 'authorized',
      canAdmitNewMutations: false,
    });
  });

  it('projects allowlisted business info and strips internal fields', async () => {
    const { executor, authority, businessInformation } = setup();
    const result = await executor.execute(
      'getBusinessInformation',
      {},
      makeContext(),
    );
    expect(result).toEqual({
      kind: 'ok',
      value: {
        name: 'Barberia Centro',
        timezone: 'America/Argentina/Buenos_Aires',
        informationalHours: ['Lun-Vie 09:00-18:00'],
        whatsappLink: 'https://wa.me/5491100000001',
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /INTERNAL-NOTE-SENTINEL|WAHA-SECRET-SENTINEL/,
    );
    expect(authority.calls).toHaveLength(1);
    expect(businessInformation.calls).toHaveLength(1);
  });

  it('scopes listServices by tenant and connection resource scope without leaking internal fields', async () => {
    const { executor } = setup();
    const general = await executor.execute('listServices', {}, makeContext());
    expect(general).toEqual({
      kind: 'ok',
      value: {
        items: [
          {
            id: SERVICE_1,
            name: 'Corte',
            durationMinutes: 30,
            price: '8000.00',
          },
          {
            id: SERVICE_2,
            name: 'Color',
            durationMinutes: 90,
            price: '15000.00',
          },
        ],
      },
    });
    expect(JSON.stringify(general)).not.toMatch(
      /STAFF-NOTE-SENTINEL|internalCost/,
    );

    const restricted = await executor.execute(
      'listServices',
      {},
      makeContext({ connectionId: CONN_RESTRICTED }),
    );
    expect(restricted).toEqual({
      kind: 'ok',
      value: {
        items: [
          {
            id: SERVICE_1,
            name: 'Corte',
            durationMinutes: 30,
            price: '8000.00',
          },
        ],
      },
    });
  });

  it('revalidates authority on every call without caching (C2A/C3A)', async () => {
    const { executor, authority, serviceCatalog } = setup();
    const ctx = makeContext();
    await expect(
      executor.execute('listServices', {}, ctx),
    ).resolves.toMatchObject({
      kind: 'ok',
    });

    authority.patchConnection(TENANT_A, CONN_GENERAL, { paused: true });
    await expect(executor.execute('listServices', {}, ctx)).resolves.toEqual({
      kind: 'refused',
      error: {
        code: 'forbidden',
        reason: 'connection_paused',
        requestId: REQ_ID,
      },
    });
    expect(authority.calls).toHaveLength(2);
    expect(serviceCatalog.calls).toHaveLength(1);
  });

  it.each([
    null,
    undefined,
    {},
    { requestId: 'not-a-uuid', customer: makeContext().customer },
    {
      requestId: REQ_ID,
      customer: { ...makeContext().customer, tenantId: 'bad-uuid' },
    },
    {
      requestId: REQ_ID,
      customer: { ...makeContext().customer, role: 'ADMIN' },
    },
  ])(
    'rejects missing or malformed OperationContext %j with zero downstream calls',
    async (badContext) => {
      const { executor, authority, businessInformation, serviceCatalog } =
        setup();
      const result = await executor.execute(
        'listServices',
        {},
        badContext as unknown as OperationContext,
      );
      expect(result.kind).toBe('refused');
      if (result.kind === 'refused') {
        expect(result.error.code).toBe('unauthorized');
        expect(result.error.reason).toBe('invalid_context');
      }
      expect(authority.calls).toHaveLength(0);
      expect(businessInformation.calls).toHaveLength(0);
      expect(serviceCatalog.calls).toHaveLength(0);
    },
  );

  it.each([
    'unknownTool',
    'demo_sum',
    // Staff / privileged operations never available to customer agent
    'approvePaymentReview',
    'rejectPaymentReview',
    'recordPayment',
    'allocatePayment',
    'applyCustomerRestriction',
    'recordBookingOutcome',
    'openCashSession',
    'updateRoles',
    // Deferred CON-03 tools excluded from this increment
    'joinWaitlist',
    'claimInvitation',
    'leaveWaitlist',
    'listOwnWaitlistEntries',
    'getOwnPaymentStatus',
    'submitReceiptEvidence',
    'relinkLateReceipt',
    'getOwnNoticePreferences',
    'setNoticePreferences',
    'requestDataDeletion',
    'withdrawDataDeletion',
    // Escalation kept disabled per D6A
    'escalateToHuman',
  ])(
    'rejects unknown, staff, deferred, or disabled tool %s with zero port calls',
    async (toolName) => {
      const { executor, authority, businessInformation, serviceCatalog } =
        setup();
      const outcome = await executor.executeProposal(
        { name: toolName, arguments: {} },
        makeContext(),
      );
      expect(outcome).toEqual({
        kind: 'refused',
        error: {
          code: 'validation',
          reason: 'unknown_tool',
          requestId: REQ_ID,
        },
      });
      expect(authority.calls).toHaveLength(0);
      expect(businessInformation.calls).toHaveLength(0);
      expect(serviceCatalog.calls).toHaveLength(0);
    },
  );

  it.each([
    { tenantId: TENANT_B },
    { requesterId: REQUESTER_A },
    { roles: ['ADMIN'] },
    { permissions: ['catalog.manage'] },
    { price: '0.00' },
    { adminException: true },
  ])(
    'rejects unexpected model arguments %j before authority or facade calls',
    async (extraArgs) => {
      const { executor, authority, serviceCatalog } = setup();
      const outcome = await executor.executeProposal(
        { name: 'listServices', arguments: extraArgs },
        makeContext(),
      );
      expect(outcome).toEqual({
        kind: 'refused',
        tool: 'listServices',
        error: {
          code: 'validation',
          reason: 'invalid_arguments',
          requestId: REQ_ID,
        },
      });
      expect(authority.calls).toHaveLength(0);
      expect(serviceCatalog.calls).toHaveLength(0);
    },
  );

  it('distinguishes technical failures from business refusals without leaking raw errors', async () => {
    const { executor, authority, businessInformation, serviceCatalog } =
      setup();

    authority.setTechnicalFailure(
      new Error('PG-PASSWORD-SENTINEL connection refused'),
    );
    const authFail = await executor.execute('listServices', {}, makeContext());
    expect(authFail).toEqual({
      kind: 'refused',
      error: {
        code: 'external_dependency',
        reason: 'authority_unavailable',
        requestId: REQ_ID,
      },
    });
    expect(JSON.stringify(authFail)).not.toContain('PG-PASSWORD-SENTINEL');

    authority.setTechnicalFailure(null);
    serviceCatalog.setFailure(new Error('SQL-TABLE-SENTINEL deadlock'));
    const portFail = await executor.execute('listServices', {}, makeContext());
    expect(portFail).toEqual({
      kind: 'refused',
      error: {
        code: 'external_dependency',
        reason: 'tool_execution_failed',
        requestId: REQ_ID,
      },
    });
    expect(JSON.stringify(portFail)).not.toContain('SQL-TABLE-SENTINEL');

    // Business refusal from port (missing business record) stays distinct
    serviceCatalog.setFailure(null);
    authority.setConnection({
      tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      connectionId: CONN_GENERAL,
      scope: { kind: 'GENERAL' },
      activeRequesters: [REQUESTER_A],
      currentControlRevision: 'rev-1',
    });
    const businessRefusal = await executor.execute(
      'getBusinessInformation',
      {},
      makeContext({ tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
    );
    expect(businessRefusal).toEqual({
      kind: 'refused',
      error: { code: 'not_found', requestId: REQ_ID },
    });
    expect(businessInformation.calls).toHaveLength(1);
  });

  it('sanitizes internal restriction labels out of port refusals', async () => {
    const { authority } = setup();
    const leakyPort = {
      getBusinessInformation: () =>
        Promise.resolve({
          kind: 'refused' as const,
          error: {
            code: 'rule_violation' as const,
            reason: 'BLOCKED: customer insulted staff',
            requestId: REQ_ID,
          },
        }),
    };
    const executor = new CentralizedCustomerToolExecutor({
      authority,
      ports: { businessInformation: leakyPort },
    });
    const res = await executor.execute(
      'getBusinessInformation',
      {},
      makeContext(),
    );
    expect(res).toEqual({
      kind: 'refused',
      error: {
        code: 'rule_violation',
        requestId: REQ_ID,
      },
    });
    expect(JSON.stringify(res)).not.toMatch(/BLOCKED|insulted/);
  });
});
