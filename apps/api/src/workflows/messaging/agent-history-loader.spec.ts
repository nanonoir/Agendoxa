import { describe, expect, it, vi } from 'vitest';
import type { ConversationBatch } from '../../modules/agent/contracts/conversation-runtime.js';
import type { AgentHistoryReader } from '../../modules/messaging/index.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../platform/transactions/transaction-runner.js';
import { createAgentHistoryLoader } from './agent-history-loader.js';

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

function fixture(readInScope: AgentHistoryReader['readInScope']) {
  const scope = {} as TransactionScope;
  const read = vi.fn(readInScope);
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
    readZone,
    findNames,
    load: createAgentHistoryLoader(
      transactions,
      { readInScope: read },
      () => 10,
      { findNames },
      { read: readZone },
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
