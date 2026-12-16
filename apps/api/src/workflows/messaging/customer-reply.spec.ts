import { describe, expect, it } from 'vitest';
import type {
  ReplyDraft,
  SummaryCause,
} from '../../modules/agent/runtime/conversation-graph.js';
import type { DraftToolOutcome } from '../../modules/agent/tools/contracts.js';
import { handoffOf, HANDOFFS, writeCustomerReply } from './customer-reply.js';

const ID = '88888888-8888-4888-8888-888888888881';
const SERVICE = '99999999-9999-4999-8999-999999999991';
const at = (hour: number) =>
  `2026-12-12T${String(hour).padStart(2, '0')}:00:00Z`;
const item = (hour: number) => ({
  selection: {
    serviceId: SERVICE,
    resource: { mode: 'SPECIFIC' as const, resourceId: ID },
    startAt: at(hour),
  },
  endAt: `2026-12-12T${String(hour).padStart(2, '0')}:30:00Z`,
  price: '8000.00',
});
const slots = (...hours: number[]): DraftToolOutcome =>
  ({
    kind: 'ok',
    tool: 'findFreeSlots',
    value: { items: hours.map(item) },
  }) as DraftToolOutcome;
const draft = (extra: Partial<ReplyDraft> = {}): ReplyDraft =>
  ({
    context: {
      kind: 'ready',
      messages: [{ author: 'CUSTOMER', text: 'Hola' }],
      business: {
        name: 'Demo',
        timezone: 'America/Argentina/Buenos_Aires',
        localDate: '2026-12-10',
        localTime: '07:00',
      },
      directory: {
        services: [{ id: SERVICE, name: 'Corte' }],
        professionals: [{ id: ID, name: 'Martín' }],
      },
    },
    ...extra,
  }) as ReplyDraft;

describe('customer reply wording', () => {
  it('numbers at most five options and reports exactly those', () => {
    const reply = writeCustomerReply(slots(12, 13, 14, 15, 16, 17), draft());
    expect(reply.offeredSlots).toHaveLength(5);
    expect(reply.offeredSlots.map(({ startAt }) => startAt)).toEqual(
      [12, 13, 14, 15, 16].map(at),
    );
    // Tenant local time, names instead of identifiers.
    expect(reply.text).toContain('09:00 con Martín');
    expect(reply.text).toContain('5. ');
    expect(reply.text).not.toContain('6. ');
    expect(reply.text).not.toContain(ID);
  });

  it('keeps the model wording as an introduction of the chosen slots only', () => {
    const reply = writeCustomerReply(
      slots(12, 13, 14),
      draft({ text: 'A la mañana tengo esto', offer: [item(13).selection] }),
    );
    expect(reply.offeredSlots.map(({ startAt }) => startAt)).toEqual([at(13)]);
    expect(reply.text).toMatch(/^A la mañana tengo esto\./);
    expect(reply.text).toContain('¿Te lo guardo?');
  });

  it.each([
    ['Tengo estos horarios:', 'Tengo estos horarios:'],
    ['Tengo estos horarios.', 'Tengo estos horarios.'],
    ['¿Te sirve alguno?', '¿Te sirve alguno?'],
    ['¡Encontré horarios!', '¡Encontré horarios!'],
    ['Tengo estos horarios', 'Tengo estos horarios.'],
  ])('punctuates the slot list introduction "%s"', (text, expected) => {
    const reply = writeCustomerReply(
      slots(12, 13),
      draft({ text, offer: [item(12).selection, item(13).selection] }),
    );
    expect(reply.offeredSlots).toHaveLength(2);
    expect(reply.text.split('\n')[0]).toBe(expected);
  });

  it('offers nothing when the model only answered with words', () => {
    expect(
      writeCustomerReply(slots(12), draft({ text: 'Abrimos a las 9.' })),
    ).toEqual({ text: 'Abrimos a las 9.', offeredSlots: [] });
  });

  it('shows the owner terms and the verbatim late notice before asking', () => {
    const notice = 'Fuera de término: la seña no se devuelve.';
    const { text } = writeCustomerReply({
      kind: 'ok',
      tool: 'prepareCustomerAction',
      value: {
        summary: 'Cancelar tu turno de Corte',
        confirmationId: ID,
        lateConsequence: { notice, acceptanceId: ID },
      },
    } as unknown as DraftToolOutcome);
    expect(text).toContain(notice);
    expect(text).toMatch(/Respondeme sí o no\.$/);
    expect(text).not.toContain(ID);
  });

  it('does not ask to confirm a hold that needs a deposit', () => {
    const { text } = writeCustomerReply(
      {
        kind: 'ok',
        tool: 'createHold',
        value: {
          booking: {
            id: ID,
            serviceName: 'Color',
            resourceName: 'Martín',
            startAt: at(12),
            endAt: at(13),
            status: 'HOLD',
          },
          terms: {
            totalPrice: '8000.00',
            requiredDeposit: '3000.00',
            cancellationPolicy: 'Con 24 h',
            reschedulePolicy: 'Con 24 h',
          },
          holdExpiresAt: at(11),
          confirmationId: ID,
          payment: { kind: 'DEPOSIT_REQUIRED' },
        },
      } as unknown as DraftToolOutcome,
      draft(),
    );
    expect(text).toContain('$3.000');
    expect(text).toContain('Todavía no está confirmado');
    expect(text).not.toContain('¿Lo confirmás?');
  });

  it.each(['customer_restricted', 'constructor', undefined])(
    'never exposes the refusal reason %s',
    (reason) => {
      const { text } = writeCustomerReply({
        kind: 'refused',
        tool: 'createHold',
        code: 'forbidden',
        ...(reason ? { reason } : {}),
      } as DraftToolOutcome);
      expect(text).toContain('No puedo completar esa gestión por acá');
    },
  );

  it('keeps the original booking in the text of a lost reschedule', () => {
    expect(
      writeCustomerReply({
        kind: 'refused',
        tool: 'rescheduleOwnBooking',
        code: 'conflict',
        reason: 'slot_unavailable',
      } as DraftToolOutcome).text,
    ).toContain('Tu turno original se mantiene');
  });
});

describe('automatic handoff wording', () => {
  it('recovers the typed reason and closing from the stored summary', () => {
    for (const cause of Object.keys(HANDOFFS) as SummaryCause[])
      expect(handoffOf(HANDOFFS[cause].summary)).toBe(HANDOFFS[cause]);
    expect(handoffOf('')).toBe(HANDOFFS.invalid_response);
  });

  it('records a deletion request without claiming it was done', () => {
    expect(HANDOFFS.deletion_requested.closing).not.toMatch(/borramos|borré/);
    expect(HANDOFFS.deletion_requested.summary).toContain('sin ejecutar');
  });
});

describe('asking a confirmation again', () => {
  const prepared = {
    kind: 'ok',
    tool: 'prepareCustomerAction',
    value: { confirmationId: ID, summary: 'Voy a cancelar tu turno' },
  } as DraftToolOutcome;
  const gone = {
    kind: 'refused',
    tool: 'prepareCustomerAction',
    code: 'conflict',
    reason: 'state_changed',
  } as DraftToolOutcome;

  it.each([
    ['unreadable', /^Por ahora no puedo escuchar audios.+pendiente|respuesta:/],
    ['confirm_again', /^Te lo pregunto de nuevo/],
  ] as const)('says why before the question (%s)', (notice, intro) => {
    const { text } = writeCustomerReply(prepared, draft({ notice }));
    expect(text).toMatch(intro);
    expect(text).toContain('Voy a cancelar tu turno.');
    expect(text.endsWith('¿Lo confirmás? Respondeme sí o no.')).toBe(true);
  });

  it('does not announce a question that could not be asked', () => {
    const unreadable = writeCustomerReply(
      gone,
      draft({ notice: 'unreadable' }),
    ).text;
    expect(unreadable).not.toContain('sigue esperando');
    expect(
      writeCustomerReply(gone, draft({ notice: 'confirm_again' })).text,
    ).toBe(writeCustomerReply(gone, draft()).text);
  });
});
