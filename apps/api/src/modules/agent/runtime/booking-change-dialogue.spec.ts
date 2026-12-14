import { describe, expect, it } from 'vitest';
import type { ConversationBatch } from '../contracts/conversation-runtime.js';
import {
  changeDialogueRefusal,
  recordChangeDialogue,
} from './booking-change-dialogue.js';

const next = (batchId: string): ConversationBatch => ({
  version: 1,
  batchId,
  deadlineAt: '2026-12-11T00:00:30Z',
  messageIds: ['message'],
  context: {
    tenantId: 'tenant',
    requesterId: 'requester',
    conversationId: 'conversation',
    connectionId: 'connection',
    controlRevision: 'rev-1',
    sourceMessageIds: ['message'],
  },
});

const visible = { manageable: ['booking'], pending: null };
const slot = {
  serviceId: 'service',
  resource: { mode: 'SPECIFIC' as const, resourceId: 'resource' },
  startAt: '2026-12-12T12:00:00Z',
};
const prepare = {
  name: 'prepareCustomerAction' as const,
  arguments: {
    action: { kind: 'RESCHEDULE' as const, bookingId: 'booking', slot },
  },
};
const prepared = recordChangeDialogue(
  visible,
  prepare,
  {
    kind: 'ok',
    tool: 'prepareCustomerAction',
    value: {
      confirmationId: 'challenge',
      summary: 'Cambio de horario',
      lateConsequence: {
        acceptanceId: 'late-acceptance',
        notice: 'Cambio tardío',
      },
    },
  },
  'prepare-batch',
);

const move = {
  name: 'rescheduleOwnBooking' as const,
  arguments: {
    bookingId: 'booking',
    slot,
    confirmationId: 'challenge',
    lateAcceptanceId: 'late-acceptance',
  },
};

describe('dialogue for changing a booking', () => {
  it('only prepares a choice from the owner-projected list', () => {
    expect(
      changeDialogueRefusal(visible, prepare, next('prepare-batch')),
    ).toBeNull();
    expect(
      changeDialogueRefusal(
        { ...visible, manageable: [] },
        prepare,
        next('prepare-batch'),
      ),
    ).toMatchObject({ code: 'not_found' });
  });

  it('requires a matching preparation from an earlier batch and exact late acceptance', () => {
    expect(
      changeDialogueRefusal(prepared, move, next('prepare-batch')),
    ).toMatchObject({ reason: 'confirmation_not_found' });
    expect(
      changeDialogueRefusal(
        prepared,
        {
          ...move,
          arguments: {
            ...move.arguments,
            lateAcceptanceId: 'other-acceptance',
          },
        },
        next('reply-batch'),
      ),
    ).toMatchObject({ reason: 'late_change_requires_acceptance' });
    expect(
      changeDialogueRefusal(prepared, move, next('reply-batch')),
    ).toBeNull();
  });

  it('rejects a replaced destination and retires a consumed or failed change', () => {
    expect(
      changeDialogueRefusal(
        prepared,
        {
          ...move,
          arguments: {
            ...move.arguments,
            slot: { ...slot, startAt: '2026-12-12T13:00:00Z' },
          },
        },
        next('reply-batch'),
      ),
    ).toMatchObject({ reason: 'confirmation_not_found' });
    const failed = recordChangeDialogue(
      prepared,
      move,
      {
        kind: 'refused',
        tool: 'rescheduleOwnBooking',
        code: 'conflict',
        reason: 'slot_unavailable',
      },
      'reply-batch',
    );
    expect(failed).toMatchObject({ ...visible, origin: 'booking' });
    expect(failed.pending).toBeNull();
    expect(
      changeDialogueRefusal(failed, move, next('third-batch')),
    ).toMatchObject({ reason: 'confirmation_not_found' });
  });
});
