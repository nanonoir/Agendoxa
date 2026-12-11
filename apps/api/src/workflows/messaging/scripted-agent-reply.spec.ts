import { describe, expect, it } from 'vitest';
import { scriptedAgentReply } from './scripted-agent-reply.js';
import { MAX_MANAGEABLE_BOOKING_CHOICES } from '../../modules/agent/runtime/booking-change-dialogue.js';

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

  it('shows exactly the manageable prefix used by the dialogue', () => {
    const reply = scriptedAgentReply({
      kind: 'ok',
      tool: 'listOwnBookings',
      value: {
        items: Array.from(
          { length: MAX_MANAGEABLE_BOOKING_CHOICES + 1 },
          (_, i) => ({
            id: `booking-${i}`,
            serviceName: `Servicio ${i}`,
            resourceName: 'Profesional',
            startAt: '2026-12-12T12:00:00Z',
            endAt: '2026-12-12T12:30:00Z',
            status: 'CONFIRMED',
          }),
        ),
      },
    });
    expect(reply.split('\n')).toHaveLength(MAX_MANAGEABLE_BOOKING_CHOICES);
    expect(reply).not.toContain(`Servicio ${MAX_MANAGEABLE_BOOKING_CHOICES}`);
  });
});
