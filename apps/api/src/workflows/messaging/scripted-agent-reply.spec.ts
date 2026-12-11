import { describe, expect, it } from 'vitest';
import { scriptedAgentReply } from './scripted-agent-reply.js';

describe('scripted customer reply', () => {
  it('uses the catalog price, not an invented offer', () => {
    expect(
      scriptedAgentReply({
        kind: 'ok',
        tool: 'listServices',
        value: {
          items: [
            {
              id: 'internal-id',
              name: 'Corte',
              durationMinutes: 30,
              price: '3500.00',
            },
          ],
        },
      }),
    ).toBe('Corte · 30 min · 3500.00');
  });

  it('does not infer cancellation, refunds or successful moves from a refusal', () => {
    expect(
      scriptedAgentReply({
        kind: 'refused',
        tool: 'rescheduleOwnBooking',
        code: 'conflict',
        reason: 'slot_unavailable',
      }),
    ).toContain('Tu turno original se mantiene');
    expect(
      scriptedAgentReply({
        kind: 'refused',
        tool: 'confirmHoldWithoutDeposit',
        code: 'conflict',
        reason: 'reconciliation_required',
      }),
    ).not.toContain('confirmado');
  });

  it('does not repeat internal reasons', () => {
    expect(
      scriptedAgentReply({
        kind: 'refused',
        tool: 'createHold',
        code: 'rule_violation',
        reason: 'requester_not_eligible',
      }),
    ).not.toContain('requester_not_eligible');
  });
});
