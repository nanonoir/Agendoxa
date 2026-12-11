import { describe, expect, it, vi } from 'vitest';
import type { ConversationBatch } from '../../modules/agent/contracts/conversation-runtime.js';
import type { BookingEvidence } from '../../modules/agent/runtime/conversation-graph.js';
import type { ConfirmationVerification } from '../../modules/messaging/index.js';
import type { TransactionScope } from '../../platform/transactions/transaction-runner.js';
import { createBookingEvidence } from './booking-evidence.js';

const batch: ConversationBatch = {
  version: 1,
  batchId: 'batch-2',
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
const ids = {
  tenantId: 'tenant',
  connectionId: 'connection',
  conversationId: 'conversation',
  requesterId: 'requester',
};
type Action = Parameters<BookingEvidence>[1];
const slot = {
  serviceId: 'service',
  resource: { mode: 'ANY' as const },
  startAt: '2026-12-12T12:00:00Z',
};
const confirmation = {
  kind: 'confirmation',
  hold: { bookingId: 'booking', confirmationId: 'challenge' },
} as Action;

function fixture(
  verdict: ConfirmationVerification = {
    kind: 'verified',
  } as ConfirmationVerification,
) {
  const scope = {} as TransactionScope;
  const verifyReplyInScope = vi.fn(() => Promise.resolve(verdict));
  const verifyOfferShownInScope = vi.fn(() => Promise.resolve(true));
  const evidence = createBookingEvidence(
    { runInTenant: (_tenant, work) => work(scope) },
    { verifyReplyInScope, verifyOfferShownInScope },
  );
  return {
    scope,
    verifyReplyInScope,
    verifyOfferShownInScope,
    check: (action: Action) =>
      evidence(batch, action, new AbortController().signal),
  };
}

describe('booking evidence from Messaging', () => {
  it('checks that the exact offer was shown before this batch', async () => {
    const { check, scope, verifyOfferShownInScope } = fixture();
    await expect(
      check({
        kind: 'selection',
        offer: { batchId: 'batch-1', artifactId: 'artifact' },
      } as Action),
    ).resolves.toBe(true);
    expect(verifyOfferShownInScope).toHaveBeenCalledExactlyOnceWith(scope, {
      ...ids,
      currentBatchId: 'batch-2',
      offerBatchId: 'batch-1',
      artifactId: 'artifact',
    });
  });

  it('verifies the confirmation against the exact booking', async () => {
    const { check, scope, verifyReplyInScope } = fixture();
    await expect(check(confirmation)).resolves.toBe(true);
    expect(verifyReplyInScope).toHaveBeenCalledExactlyOnceWith(scope, {
      ...ids,
      batchId: 'batch-2',
      challengeId: 'challenge',
      command: 'confirmHoldWithoutDeposit',
      target: { command: 'confirmHoldWithoutDeposit', bookingId: 'booking' },
    });
  });

  it('binds a late reschedule to its slot and late notice', async () => {
    const { check, verifyReplyInScope } = fixture();
    await check({
      kind: 'change',
      change: {
        action: { kind: 'RESCHEDULE', bookingId: 'booking', slot },
        confirmationId: 'challenge',
        lateAcceptanceId: 'late',
      },
    } as unknown as Action);
    expect(verifyReplyInScope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        challengeId: 'challenge',
        lateAcceptanceId: 'late',
        target: { command: 'rescheduleOwnBooking', bookingId: 'booking', slot },
      }),
    );
  });

  it.each([
    ['challenge_expired', 'expired'],
    ['reply_not_affirmative', 'unclear'],
    ['ambiguous_reply', 'unclear'],
    ['challenge_not_found', false],
    ['some_future_reason', false],
  ])('maps %s to %s and never to an acceptance', async (reason, expected) => {
    const { check } = fixture({
      kind: 'refused',
      reason,
    } as ConfirmationVerification);
    await expect(check(confirmation)).resolves.toBe(expected);
  });
});
