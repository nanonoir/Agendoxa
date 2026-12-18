import { describe, expect, it, vi } from 'vitest';
import type { ConversationBatch } from '../../modules/agent/contracts/conversation-runtime.js';
import type { AgentHistoryReader } from '../../modules/messaging/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../platform/transactions/transaction-runner.js';
import {
  createAgentHistoryLoader,
  type AgentContextFacades,
} from './agent-history-loader.js';

const batch: ConversationBatch = {
  version: 1,
  batchId: 'batch',
  deadlineAt: '2026-12-11T01:20:30Z',
  messageIds: ['message'],
  context: {
    tenantId: 'tenant',
    connectionId: 'connection',
    conversationId: 'conversation',
    requesterId: 'requester',
    sourceMessageIds: ['message'],
    controlRevision: 'rev-1',
  },
};

const ownMessage = () =>
  Promise.resolve([
    {
      messageId: 'message',
      text: 'Hola',
      author: 'CUSTOMER' as const,
      currentBatch: true,
    },
  ]);

type Authority = Awaited<
  ReturnType<AgentContextFacades['controls']['resolveConversationAuthority']>
>;

function fixture(
  readInScope: AgentHistoryReader['readInScope'],
  verdict: Authority = {
    kind: 'authorized',
    scope: { kind: 'GENERAL' },
  } as Authority,
) {
  const authority = vi.fn(() => Promise.resolve(verdict));
  const listServices = vi.fn(() =>
    Promise.resolve([
      {
        id: 'corte',
        name: 'Corte',
        description: '  Para clientes actuales.  ',
        durationMinutes: 30,
        price: '100.00',
      },
    ]),
  );
  const readCustomerProfile = vi.fn(() =>
    Promise.resolve({
      fullName: 'Cliente Ficticio',
      createdAt: '2026-01-02T12:00:00.000Z',
    }),
  );
  const readCustomerBookingProfile = vi.fn(() =>
    Promise.resolve({
      completedCount: 3,
      lastVisitAt: '2026-11-01T12:00:00.000Z',
      mostFrequentService: { id: 'corte', name: 'Corte' },
      mostFrequentResource: null,
      upcomingBookings: [
        '2026-12-20',
        '2026-12-14',
        '2026-12-18',
        '2026-12-16',
      ].map((day) => ({
        id: day,
        serviceName: 'Corte',
        resourceName: 'Ana',
        startAt: `${day}T13:00:00.000Z`,
        endAt: `${day}T13:30:00.000Z`,
        status: 'CONFIRMED' as const,
      })),
    }),
  );
  const scope = {} as TransactionScope;
  const read = vi.fn(readInScope);
  const readSenderName = vi.fn<
    AgentHistoryReader['readSenderDisplayNameInScope']
  >(() => Promise.resolve(null));
  const readZone = vi.fn(() =>
    Promise.resolve('America/Argentina/Buenos_Aires'),
  );
  const findNames = vi.fn(() =>
    Promise.resolve([
      { tenantId: 'other', name: 'Wrong tenant', slug: 'wrong' },
      { tenantId: 'tenant', name: 'Demo', slug: 'demo' },
    ]),
  );
  const transactions: TransactionRunner = {
    runInTenant: (tenant, work) => {
      expect(tenant).toBe('tenant');
      return work(scope);
    },
  };
  return {
    scope,
    read,
    readSenderName,
    readZone,
    findNames,
    listServices,
    readCustomerProfile,
    readCustomerBookingProfile,
    load: createAgentHistoryLoader(
      {
        transactions,
        history: {
          readInScope: read,
          readSenderDisplayNameInScope: readSenderName,
        },
        directory: { findNames },
        timezones: { read: readZone },
        controls: { resolveConversationAuthority: authority },
        services: { execute: listServices },
        catalogNames: {
          listActiveResourceIds: () => Promise.resolve(['ana', 'beto']),
          read: (_tenant, { resourceIds }) =>
            Promise.resolve({
              services: new Map(),
              resources: new Map(
                resourceIds.map((id) => [
                  id,
                  { name: `Prof ${id}`, kind: 'PROFESSIONAL' as const },
                ]),
              ),
            }),
        },
        customers: { readCustomerProfile },
        customerBookings: { readCustomerBookingProfile },
      },
      () => 10,
      () => new Date('2026-12-11T01:20:00Z'),
    ),
  };
}

describe('authorized agent context composition', () => {
  it('passes scoped history and the connected business local date', async () => {
    const { load, scope, read, readZone } = fixture(() =>
      Promise.resolve([
        {
          messageId: 'message',
          text: 'Hola',
          author: 'CUSTOMER',
          currentBatch: true,
        },
      ]),
    );
    await expect(load(batch, new AbortController().signal)).resolves.toEqual({
      kind: 'ready',
      messages: [{ author: 'CUSTOMER', text: 'Hola' }],
      business: {
        name: 'Demo',
        timezone: 'America/Argentina/Buenos_Aires',
        localDate: '2026-12-10',
        localTime: '22:20',
      },
      directory: {
        services: [
          {
            id: 'corte',
            name: 'Corte',
            durationMinutes: 30,
            price: '100.00',
            description: 'Para clientes actuales.',
          },
        ],
        professionals: [
          { id: 'ana', name: 'Prof ana' },
          { id: 'beto', name: 'Prof beto' },
        ],
      },
      customer: {
        fullName: 'Cliente Ficticio',
        customerSince: '2026-01-02T12:00:00.000Z',
        completedCount: 3,
        lastVisitAt: '2026-11-01T12:00:00.000Z',
        usualService: 'Corte',
        usualProfessional: null,
        // Every upcoming booking counts; the earliest three are detailed.
        upcomingCount: 4,
        upcoming: ['2026-12-14', '2026-12-16', '2026-12-18'].map((day) => ({
          serviceName: 'Corte',
          resourceName: 'Ana',
          startAt: `${day}T13:00:00.000Z`,
          status: 'CONFIRMED',
        })),
      },
    });
    expect(read).toHaveBeenCalledWith(scope, {
      tenantId: 'tenant',
      connectionId: 'connection',
      conversationId: 'conversation',
      requesterId: 'requester',
      batchId: 'batch',
    });
    expect(readZone).toHaveBeenCalledWith(scope, 'tenant');
  });

  it('limits names and booking history to the connection resources', async () => {
    const { load, listServices, readCustomerBookingProfile } = fixture(
      ownMessage,
      {
        kind: 'authorized',
        scope: { kind: 'RESTRICTED', resourceIds: ['ana'] },
      } as unknown as Authority,
    );
    await expect(
      load(batch, new AbortController().signal),
    ).resolves.toMatchObject({
      directory: { professionals: [{ id: 'ana', name: 'Prof ana' }] },
    });
    const restricted = expect.objectContaining({ resourceIds: ['ana'] });
    expect(listServices).toHaveBeenCalledWith(restricted);
    expect(readCustomerBookingProfile).toHaveBeenCalledWith(
      restricted,
      expect.anything(),
    );
  });

  it('exposes no names once the AI lost control', async () => {
    const { load, listServices } = fixture(ownMessage, {
      kind: 'denied',
    } as Authority);
    await expect(
      load(batch, new AbortController().signal),
    ).resolves.toMatchObject({
      directory: { services: [], professionals: [] },
    });
    expect(listServices).not.toHaveBeenCalled();
  });

  it('carries the WhatsApp name and its source as unverified profile data', async () => {
    const { load, readSenderName, scope } = fixture(ownMessage);
    readSenderName.mockResolvedValue({ name: 'Nahuel', source: 'PUSH_NAME' });
    await expect(
      load(batch, new AbortController().signal),
    ).resolves.toMatchObject({
      customer: {
        fullName: 'Cliente Ficticio',
        whatsappName: { name: 'Nahuel', source: 'PUSH_NAME' },
      },
    });
    expect(readSenderName).toHaveBeenCalledWith(scope, {
      tenantId: 'tenant',
      connectionId: 'connection',
      conversationId: 'conversation',
      requesterId: 'requester',
    });
  });

  it('still answers when the WhatsApp name cannot be read', async () => {
    const { load, readSenderName } = fixture(ownMessage);
    readSenderName.mockRejectedValue(new Error('timeout'));
    const context = await load(batch, new AbortController().signal);
    expect(context.kind).toBe('ready');
    expect(context).not.toHaveProperty('customer.whatsappName');
  });

  it('answers without the customer profile when that read fails', async () => {
    const { load, readCustomerProfile } = fixture(ownMessage);
    readCustomerProfile.mockRejectedValue(new Error('timeout'));
    const context = await load(batch, new AbortController().signal);
    expect(context.kind).toBe('ready');
    expect(context).not.toHaveProperty('customer');
  });

  it('does not turn a partial owner result into model context', async () => {
    const { load, findNames } = fixture(() =>
      Promise.resolve([
        {
          messageId: 'unrelated',
          text: 'Unrelated text',
          author: 'CUSTOMER',
          currentBatch: true,
        },
      ]),
    );
    await expect(load(batch, new AbortController().signal)).resolves.toEqual({
      kind: 'unusable',
      reason: 'missing_evidence',
    });
    expect(findNames).not.toHaveBeenCalled();
  });
});
