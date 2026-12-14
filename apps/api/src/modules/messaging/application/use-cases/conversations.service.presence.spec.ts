// Read receipt after a manual CRM reply: best-effort and only once WhatsApp
// has accepted the reply.

import { describe, expect, it, vi } from 'vitest';
import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import type { MessagingPresencePort } from '../ports/messaging-presence.port.js';
import { ConversationsService } from './conversations.service.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const conversationId = '22222222-2222-4222-8222-222222222222';
const connectionId = '33333333-3333-4333-8333-333333333333';
const context = {
  tenantId,
  actor: { membershipId: '44444444-4444-4444-8444-444444444444' },
} as unknown as TenantContext;

function build(status: string, presence: Partial<MessagingPresencePort>) {
  const dispatch = {
    id: '55555555-5555-4555-8555-555555555555',
    attemptId: '66666666-6666-4666-8666-666666666666',
    connectionId,
    conversationId,
    recipientExternalId: '1111@lid',
    messageId: 'message',
    dispatchStatus: status,
  };
  const intake = {
    findConversationForUpdate: vi.fn(() =>
      Promise.resolve({
        id: conversationId,
        connectionId,
        externalSenderId: '1111@lid',
        controlRevision: 1,
        handoffKind: 'INDEFINITE',
        controlMode: 'HUMAN',
        handoffGeneration: 1,
      }),
    ),
    findOutboundDispatchByIdempotencyKey: vi.fn(() => Promise.resolve(null)),
    readConnectionRuntimeControl: vi.fn(() =>
      Promise.resolve({
        lifecycle: 'ACTIVE',
        status: 'CONNECTED',
        handoffPresetMinutes: 30,
        providerInstanceKey: 'session',
      }),
    ),
    insertMessage: vi.fn(() =>
      Promise.resolve({ kind: 'stored', message: { id: 'message' } }),
    ),
    createOutboundDispatch: vi.fn(() => Promise.resolve(dispatch)),
    suppressUnbatchedEligibleMessages: vi.fn(() => Promise.resolve(0)),
    updateConversationState: vi.fn(() => Promise.resolve()),
    listLatestInboundProviderMessageIds: vi.fn(() =>
      Promise.resolve(['wamid-2', 'wamid-1']),
    ),
  };
  // Minimal stubs of the collaborators this flow touches.
  const service = new ConversationsService(
    {
      runInTenant: (_id: string, work: (scope: object) => unknown) => work({}),
    } as never,
    { require: () => Promise.resolve() } as never,
    { getMessageItemById: () => Promise.resolve({ id: 'message' }) } as never,
    intake as never,
    {
      executeDispatch: () => Promise.resolve({ kind: 'completed', dispatch }),
    } as never,
    {
      enqueue: () => Promise.resolve({ kind: 'scheduled', jobId: 'job' }),
    } as never,
    { record: () => Promise.resolve() },
    presence as MessagingPresencePort,
  );
  return { service, intake };
}

const send = (service: ConversationsService) =>
  service.sendManualMessage(
    context,
    conversationId,
    { text: 'Hola' },
    'key-0001',
  );
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('manual reply read receipt', () => {
  it('marks the latest inbound messages read once WhatsApp accepted the reply', async () => {
    const markRead = vi.fn(() => Promise.resolve({ kind: 'applied' as const }));
    const { service } = build('ACCEPTED', { markRead });
    await send(service);
    await settle();
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead).toHaveBeenCalledWith({
      tenantId,
      connectionId,
      providerInstanceKey: 'session',
      chatExternalId: '1111@lid',
      providerMessageIds: ['wamid-2', 'wamid-1'],
    });
  });

  it.each(['UNKNOWN', 'FAILED_DEFINITIVE', 'REJECTED', 'SUPPRESSED'])(
    'marks nothing when the reply ended %s',
    async (status) => {
      const markRead = vi.fn(() =>
        Promise.resolve({ kind: 'applied' as const }),
      );
      const { service } = build(status, { markRead });
      await send(service);
      await settle();
      expect(markRead).not.toHaveBeenCalled();
    },
  );

  it('never changes the send when the presence call fails or throws', async () => {
    for (const markRead of [
      vi.fn(() =>
        Promise.resolve({
          kind: 'failed' as const,
          failure: { code: 'timeout' },
        }),
      ),
      vi.fn(() => Promise.reject(new Error('boom'))),
    ]) {
      const { service } = build('ACCEPTED', { markRead } as never);
      const response = await send(service);
      await settle();
      expect(response.dispatch.status).toBe('ACCEPTED');
      expect(markRead).toHaveBeenCalledTimes(1);
    }
  });

  it('does not wait for a slow presence call', async () => {
    const markRead = vi.fn(() => new Promise<never>(() => {}));
    const { service } = build('ACCEPTED', { markRead } as never);
    await expect(send(service)).resolves.toMatchObject({
      dispatch: { status: 'ACCEPTED' },
    });
  });

  it('is a no-op without a presence provider', async () => {
    const { service, intake } = build('ACCEPTED', undefined as never);
    await send(service);
    await settle();
    expect(intake.listLatestInboundProviderMessageIds).not.toHaveBeenCalled();
  });
});
