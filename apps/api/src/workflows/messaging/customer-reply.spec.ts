import { describe, expect, it, vi } from 'vitest';
import type {
  ReplyDraft,
  SummaryCause,
} from '../../modules/agent/runtime/conversation-graph.js';
import type { ComposeRequest } from '../../modules/agent/runtime/model-port.js';
import type { DraftToolOutcome } from '../../modules/agent/tools/contracts.js';
import {
  composeCustomerReply,
  handoffOf,
  HANDOFFS,
  writeCustomerReply,
} from './customer-reply.js';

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
  it('lists at most five options in time order as a contingency', () => {
    const reply = writeCustomerReply(slots(16, 12, 13, 14, 15, 17), draft());
    expect(reply.offeredSlots).toHaveLength(5);
    expect(reply.offeredSlots.map(({ startAt }) => startAt)).toEqual(
      [12, 13, 14, 15, 16].map(at),
    );
    // Tenant local time, names instead of identifiers, no numbered template.
    expect(reply.text).toContain(
      'con Martín a las 09:00, 10:00, 11:00, 12:00 o 13:00',
    );
    expect(reply.text).not.toMatch(/^\d\. /m);
    expect(reply.text).not.toContain(ID);
  });

  it('sends the model offer as written when it names the chosen slots', () => {
    const text =
      'Mañana tenemos a las 10 o a las 9 con Martín. ¿Cuál te sirve?';
    const reply = writeCustomerReply(
      slots(12, 13, 14),
      draft({
        text,
        complete: true,
        offer: [item(13).selection, item(12).selection],
      }),
    );
    expect(reply).toEqual({
      text,
      offeredSlots: [item(13).selection, item(12).selection],
    });
  });

  it('falls back to the backend list when the offer is not complete wording', () => {
    const reply = writeCustomerReply(
      slots(12, 13),
      draft({ offer: [item(12).selection, item(13).selection] }),
    );
    expect(reply.offeredSlots).toHaveLength(2);
    expect(reply.text).toContain('¿Cuál te sirve?');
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
    expect(text).toMatch(/¿Lo confirmamos\?$/);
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
    expect(text).not.toMatch(/¿.*confirm/);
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

describe('backend questions worded by the model', () => {
  const clarify = {
    facts: ['Pueden atenderlo: Martín o Laura.'],
    task: 'Preguntale con quién prefiere.',
    names: ['Martín', 'Laura'],
    options: ['Martín', 'Laura'],
  };
  const ask = (worded: string) =>
    composeCustomerReply(
      null,
      draft({
        text: '¿Con quién preferís: Martín o Laura?',
        clarify,
        wording: () => Promise.resolve(worded),
      }),
    );

  it('sends a natural question that keeps every option', async () => {
    await expect(
      ask('Dale. ¿Lo preferís con Martín o con Laura?'),
    ).resolves.toEqual({
      text: 'Dale. ¿Lo preferís con Martín o con Laura?',
      offeredSlots: [],
    });
  });

  it.each([
    ['drops an option', '¿Lo querés con Martín?'],
    ['invents a time', '¿Con Martín o Laura a las 10?'],
    ['asks nothing', 'Tenemos a Martín y a Laura.'],
  ])('keeps the backend question when the wording %s', async (_case, text) => {
    await expect(ask(text)).resolves.toEqual({
      text: '¿Con quién preferís: Martín o Laura?',
      offeredSlots: [],
    });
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
    ['confirm_again', /^Esto sigue pendiente/],
  ] as const)('says why before the question (%s)', (notice, intro) => {
    const { text } = writeCustomerReply(prepared, draft({ notice }));
    expect(text).toMatch(intro);
    expect(text).toContain('Voy a cancelar tu turno.');
    expect(text.endsWith('¿Lo confirmamos?')).toBe(true);
  });

  it('lets the model say why it shows the same terms again', async () => {
    const wording = vi.fn((_request: ComposeRequest) =>
      Promise.resolve(
        'No puedo escuchar audios, ¿me lo escribís? Sigue pendiente: voy a cancelar tu turno. ¿Lo confirmamos?',
      ),
    );
    const reply = await composeCustomerReply(
      prepared,
      draft({ notice: 'unreadable', wording }),
    );
    expect(wording.mock.calls[0]![0].facts[0]).toMatch(/audio/);
    expect(reply.text).toMatch(/^No puedo escuchar audios/);
  });

  it('gives the wording the service description, or says there is none', async () => {
    const confirmed = {
      kind: 'ok',
      tool: 'confirmHoldWithoutDeposit',
      value: { status: 'CONFIRMED' },
    } as DraftToolOutcome;
    const wording = vi.fn((_request: ComposeRequest) =>
      Promise.resolve('Listo, confirmado.'),
    );
    const confirmedSlot = item(13).selection;
    const described = draft({ wording, confirmedSlot });
    const directory = described.context!.directory!;
    await composeCustomerReply(confirmed, {
      ...described,
      context: {
        ...described.context!,
        directory: {
          ...directory,
          services: [
            { id: SERVICE, name: 'Corte', description: 'Lavado incluido' },
          ],
        },
      },
    } as ReplyDraft);
    await composeCustomerReply(confirmed, described);
    const [withDescription, without] = wording.mock.calls.map(
      ([request]) => request.facts,
    );
    expect(withDescription).toContainEqual(
      expect.stringMatching(/escrita por el negocio.+: Lavado incluido\.$/),
    );
    expect(without).toContainEqual(
      expect.stringContaining('no cargó una descripción'),
    );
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
