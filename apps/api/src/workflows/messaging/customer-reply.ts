// Customer-facing wording. Results, options, terms and confirmations are always
// written here from owner data; the model may only contribute free wording.

import { MAX_MANAGEABLE_BOOKING_CHOICES } from '../../modules/agent/runtime/booking-change-dialogue.js';
import {
  plainText,
  rejectReply,
} from '../../modules/agent/models/reply-guard.js';
import type {
  ReplyDraft,
  SummaryCause,
} from '../../modules/agent/runtime/conversation-graph.js';
import { toLocalMoment } from '../../modules/agent/runtime/local-time.js';
import {
  CONFIRMATION_PROMPT as CONFIRM,
  MAX_OFFERED_SLOTS,
  UNREADABLE,
  projectSlots,
  slotKey,
} from '../../modules/agent/runtime/runtime-state.js';
import type {
  BookingTerms,
  CustomerBooking,
  DraftToolOutcome,
  SlotSelection,
} from '../../modules/agent/tools/contracts.js';
import type { EscalationReason } from '../../modules/messaging/index.js';

export interface CustomerReply {
  readonly text: string;
  /** Slots listed in `text`, in the same order as their numbers. */
  readonly offeredSlots: readonly SlotSelection[];
}

const PERSON = 'Si querés, te paso con una persona del equipo.';

const REFUSALS: Record<string, string> = {
  deposit_required:
    'Este turno lleva seña, así que lo confirma una persona del equipo. Todavía no está confirmado.',
  customer_evidence_required:
    'No pude verificar tu elección, así que no hice ningún cambio. ¿Me decís de nuevo qué querés hacer?',
  reconciliation_required: `Todavía no pude verificar cómo quedó la operación, y prefiero no repetirla. ${PERSON}`,
  hold_expired:
    'El horario que te había guardado ya venció. ¿Querés que busque de nuevo?',
  confirmation_expired:
    'Pasó un rato y ese pedido venció, así que no hice ningún cambio. ¿Querés que lo prepare de nuevo?',
  confirmation_not_found:
    'No tengo nada pendiente de confirmar. ¿Qué necesitás?',
  state_changed:
    'Algo cambió en ese turno y no hice la modificación. ¿Querés que lo revise de nuevo?',
  late_change_requires_acceptance:
    'Ese cambio está fuera de término y necesito que aceptes la condición que te mostré. No hice ningún cambio.',
  service_change_not_allowed:
    'Por este chat puedo cambiar el día y la hora, pero no el servicio, así que no hice ningún cambio. Si querés otro servicio, puedo cancelar ese turno y reservar uno nuevo, o pedirlo a una persona del equipo.',
  option_not_offered:
    'Esa opción no está entre las que te mostré. ¿Busco horarios de nuevo?',
  booking_not_selected: '¿Cuál de tus turnos es? Si querés, te los muestro.',
  service_not_found: '¿Qué servicio querés? Si te sirve, te paso la lista.',
  nothing_to_confirm: 'No tengo nada pendiente de confirmar. ¿Qué necesitás?',
};

function money(amount: string): string {
  const value = Number(amount);
  return `$${value.toLocaleString('es-AR', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?:]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Wording with the tenant timezone and authorized names of one reply. */
class Writer {
  private readonly timezone: string | undefined;

  constructor(private readonly draft: ReplyDraft | undefined) {
    this.timezone = draft?.context?.business?.timezone;
  }

  when(instant: string): string {
    const { day, time } = toLocalMoment(instant, this.timezone ?? 'UTC');
    return `${day} a las ${time}${this.timezone ? '' : ' (UTC)'}`;
  }

  clock(instant: string): string {
    const { time } = toLocalMoment(instant, this.timezone ?? 'UTC');
    return `${time}${this.timezone ? '' : ' (UTC)'}`;
  }

  booking(item: CustomerBooking): string {
    const attendee = item.attendeeName ? `, para ${item.attendeeName}` : '';
    return `${item.serviceName} con ${item.resourceName}, ${this.when(item.startAt)}${attendee}`;
  }

  policies(value: BookingTerms): string {
    return [
      `Cancelación: ${sentence(value.cancellationPolicy)}`,
      `Reprogramación: ${sentence(value.reschedulePolicy)}`,
    ].join('\n');
  }

  terms(value: BookingTerms): string {
    return `Precio: ${money(value.totalPrice)}.\n${this.policies(value)}`;
  }

  options(
    all: readonly { selection: SlotSelection; price: string }[],
    intro?: string,
  ): CustomerReply {
    const items = all.slice(0, MAX_OFFERED_SLOTS);
    const [first] = items;
    if (!first)
      return {
        text: 'No encontré horarios libres para eso. ¿Probamos con otro día?',
        offeredSlots: [],
      };
    const directory = this.draft?.context?.directory;
    const service = directory?.services.find(
      ({ id }) => id === first.selection.serviceId,
    )?.name;
    const subject = [service, money(first.price)].filter(Boolean).join(', ');
    const label = ({ selection: { resource, startAt } }: typeof first) => {
      const name =
        resource.mode === 'SPECIFIC'
          ? directory?.professionals.find(
              ({ id }) => id === resource.resourceId,
            )?.name
          : undefined;
      return `${this.when(startAt)}${name ? ` con ${name}` : ''}`;
    };
    const lines =
      items.length === 1
        ? [
            ...(intro ? [sentence(intro)] : []),
            `Tenemos ${label(first)} (${subject}). ¿Te lo guardo?`,
          ]
        : [
            intro ? sentence(intro) : 'Tenemos estos turnos libres:',
            `${subject}:`,
            ...items.map((item, index) => `${index + 1}. ${label(item)}`),
            '¿Cuál te queda mejor?',
          ];
    return {
      text: lines.join('\n'),
      offeredSlots: projectSlots(items.map(({ selection }) => selection)),
    };
  }
}

function refusalText(
  outcome: Extract<DraftToolOutcome, { kind: 'refused' }>,
): string {
  const { reason, tool } = outcome;
  if (reason === 'slot_unavailable')
    return tool === 'rescheduleOwnBooking' || tool === 'prepareCustomerAction'
      ? 'Ese horario no está disponible. Tu turno original se mantiene. ¿Busco otro?'
      : 'Ese horario ya no está disponible. ¿Busco otra opción?';
  if (
    reason === 'deposit_required' &&
    (tool === 'rescheduleOwnBooking' || tool === 'prepareCustomerAction')
  )
    return 'Por la política de seña, una persona del equipo tiene que hacer el cambio. Tu turno original se mantiene.';
  // No reasons, IDs or internal restriction labels in customer text.
  return reason && Object.hasOwn(REFUSALS, reason)
    ? REFUSALS[reason]!
    : `No puedo completar esa gestión por acá. ${PERSON}`;
}

function resultText(
  outcome: Exclude<
    Extract<DraftToolOutcome, { kind: 'ok' }>,
    { tool: 'findFreeSlots' }
  >,
  write: Writer,
): string {
  switch (outcome.tool) {
    case 'getBusinessInformation': {
      const { name, informationalHours } = outcome.value;
      return informationalHours.length
        ? [`Horarios de ${name}:`, ...informationalHours.slice(0, 14)].join(
            '\n',
          )
        : `${name} todavía no publicó sus horarios. ${PERSON}`;
    }
    case 'listServices':
      return outcome.value.items.length
        ? [
            'Estos son los servicios:',
            ...outcome.value.items
              .slice(0, 10)
              .map(
                (item) =>
                  `• ${item.name}: ${item.durationMinutes} min, ${money(item.price)}`,
              ),
            '¿Cuál te interesa?',
          ].join('\n')
        : `Por acá no tengo servicios disponibles. ${PERSON}`;
    case 'listOwnBookings': {
      const items = outcome.value.items.slice(
        0,
        MAX_MANAGEABLE_BOOKING_CHOICES,
      );
      if (items.length === 0)
        return 'No encontré turnos tuyos que pueda gestionar por acá. ¿Querés reservar uno?';
      const state = {
        CONFIRMED: 'confirmado',
        HOLD: 'falta confirmarlo',
        PENDING_PAYMENT_REVIEW: 'el equipo está revisando el pago',
      };
      return items.length === 1
        ? `Tenés ${write.booking(items[0]!)} (${state[items[0]!.status]}).`
        : [
            'Tenés estos turnos:',
            ...items.map(
              (item, index) =>
                `${index + 1}. ${write.booking(item)} (${state[item.status]})`,
            ),
          ].join('\n');
    }
    case 'prepareCustomerAction': {
      const { summary, lateConsequence } = outcome.value;
      return [
        sentence(summary),
        ...(lateConsequence ? [lateConsequence.notice] : []),
        CONFIRM,
      ].join('\n');
    }
    case 'createHold': {
      const { booking, terms, holdExpiresAt, payment } = outcome.value;
      return [
        `Te guardé este horario hasta las ${write.clock(holdExpiresAt)}:`,
        sentence(write.booking(booking)),
        write.terms(terms),
        payment.kind === 'NOT_REQUIRED'
          ? `Todavía no está confirmado. ${CONFIRM}`
          : `Lleva una seña de ${money(terms.requiredDeposit)}. Todavía no está confirmado: eso lo sigue una persona del equipo.`,
      ].join('\n');
    }
    case 'confirmHoldWithoutDeposit':
      return '¡Listo! Tu turno quedó confirmado. Te esperamos.';
    case 'cancelOwnBooking':
      return outcome.value.financialHandling === 'PERSONNEL_REQUIRED'
        ? 'Tu turno quedó cancelado. Lo del pago lo revisa una persona del equipo.'
        : 'Listo, tu turno quedó cancelado.';
    case 'rescheduleOwnBooking': {
      const { startAt, resourceName } = outcome.value.booking;
      return `¡Listo! Tu turno quedó para el ${write.when(startAt)}, con ${resourceName}.`;
    }
  }
}

export function writeCustomerReply(
  outcome: DraftToolOutcome | null,
  draft?: ReplyDraft,
): CustomerReply {
  const plain = (text: string): CustomerReply => ({ text, offeredSlots: [] });
  if (draft?.notice === 'clarify')
    return plain(
      'Perdón, es mucho para leer de una vez. ¿Me contás en pocas palabras qué necesitás?',
    );
  if (draft?.notice) {
    const { notice, ...rest } = draft;
    const reply = writeCustomerReply(outcome, rest);
    // Only a question that was really asked again is announced as such.
    const asked = outcome?.kind === 'ok';
    const intro =
      notice === 'unreadable'
        ? asked
          ? 'Por ahora no puedo escuchar audios ni ver archivos. Esto sigue esperando tu respuesta:'
          : UNREADABLE
        : asked
          ? 'Esto sigue pendiente:'
          : null;
    return intro ? { ...reply, text: `${intro}\n${reply.text}` } : reply;
  }
  const write = new Writer(draft);
  if (outcome?.kind === 'ok' && outcome.tool === 'findFreeSlots') {
    const available = new Map(
      outcome.value.items.map((item) => [slotKey(item.selection), item]),
    );
    const items = [...new Set(draft?.offer?.map(slotKey))].flatMap(
      (key) => available.get(key) ?? [],
    );
    if (items.length > 0) return write.options(items, draft?.text);
    if (!draft?.text) return write.options(outcome.value.items);
  }
  if (draft?.text) return plain(draft.text);
  if (!outcome)
    return plain(
      (draft?.context?.messages.length ?? 0) > 1
        ? 'Perdón, no te entendí bien. ¿Me contás qué necesitás?'
        : 'Hola, ¿en qué te puedo ayudar?',
    );
  if (outcome.kind === 'refused') return plain(refusalText(outcome));
  if (outcome.tool === 'findFreeSlots')
    return write.options(outcome.value.items);
  return plain(resultText(outcome, write));
}

/** Model wording surrounds immutable facts, never the reverse. No customer
 * text, catalog names, identifiers or policies are sent to the wording call. */
export async function composeCustomerReply(
  outcome: DraftToolOutcome | null,
  draft?: ReplyDraft,
): Promise<CustomerReply> {
  const fallback = writeCustomerReply(outcome, draft);
  if (!draft?.wording || !outcome || draft.notice || draft.text)
    return fallback;
  const write = new Writer(draft);
  const fields = new Map<string, string>();
  let instruction: string;
  let question = false;
  if (outcome.kind === 'refused') {
    if (
      outcome.reason !== 'slot_unavailable' &&
      outcome.reason !== 'hold_expired'
    )
      return fallback;
    fields.set(
      '[motivo]',
      outcome.reason === 'hold_expired'
        ? 'el horario que te guardamos ya venció'
        : 'ese horario ya no está disponible',
    );
    instruction = 'Explicá que [motivo] y preguntá si busca otra opción.';
    question = true;
  } else
    switch (outcome.tool) {
      case 'createHold': {
        const { booking, terms, holdExpiresAt, payment } = outcome.value;
        if (payment.kind !== 'NOT_REQUIRED') return fallback;
        const duration =
          (Date.parse(booking.endAt) - Date.parse(booking.startAt)) / 60000;
        fields.set(
          '[turno]',
          `${write.booking(booking)} (${duration} min, ${Number(terms.totalPrice) === 0 ? 'sin costo' : money(terms.totalPrice)})`,
        );
        fields.set('[plazo]', `hasta las ${write.clock(holdExpiresAt)}`);
        fields.set('[condiciones]', write.policies(terms));
        instruction =
          'Guardamos temporalmente [turno] [plazo]. Incluí [condiciones] en línea aparte y terminá preguntando si confirma. Todavía NO está confirmado.';
        question = true;
        break;
      }
      case 'prepareCustomerAction':
        fields.set('[propuesta]', sentence(outcome.value.summary));
        instruction =
          'Mostrá [propuesta] y preguntá si acepta. Nada se hizo todavía.';
        if (outcome.value.lateConsequence) {
          fields.set('[aviso]', outcome.value.lateConsequence.notice);
          instruction +=
            ' Antes de la pregunta incluí [aviso] y pedí aceptar esa consecuencia.';
        }
        question = true;
        break;
      case 'confirmHoldWithoutDeposit': {
        const slot = draft.confirmedSlot;
        if (!slot || outcome.value.status !== 'CONFIRMED') return fallback;
        const resource = slot.resource;
        const name =
          resource.mode === 'SPECIFIC'
            ? draft.context?.directory?.professionals.find(
                (person) => person.id === resource.resourceId,
              )?.name
            : undefined;
        fields.set(
          '[resultado]',
          `tu turno quedó confirmado para el ${write.when(slot.startAt)}${name ? ` con ${name}` : ''}`,
        );
        instruction =
          'Comunicá con calidez la confirmación exitosa: [resultado]. Despedite brevemente, sin preguntas.';
        break;
      }
      case 'cancelOwnBooking':
      case 'rescheduleOwnBooking':
        fields.set('[resultado]', fallback.text);
        instruction =
          'Comunicá [resultado] y ofrecé ayuda si necesita algo más. Sin repetir el resultado.';
        break;
      default:
        return fallback;
    }
  const template = plainText(await draft.wording(instruction));
  if ([...fields.keys()].some((key) => template.split(key).length !== 2))
    return fallback;
  const prose = template.replace(/\[[a-z]+\]/g, (key) =>
    fields.has(key) ? '' : key,
  );
  if (
    /[\d$[\]]|https?:|@|\b(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo|hoy|mañana|ayer|gratis|seña|cancelad[oa]|confirmad[oa]|reprogramad[oa])\b/iu.test(
      prose,
    ) ||
    rejectReply(prose, '', false) ||
    (question &&
      (!template.endsWith('?') ||
        template.lastIndexOf(']') > template.lastIndexOf('¿'))) ||
    (!question &&
      outcome.tool === 'confirmHoldWithoutDeposit' &&
      template.includes('?'))
  )
    return fallback;
  const text = template.replace(/\[[a-z]+\]/g, (key) => fields.get(key) ?? key);
  return { text, offeredSlots: [] };
}

interface Handoff {
  /** For staff, in the CRM. */
  readonly summary: string;
  readonly reason: EscalationReason;
  /** Closing message for the customer. Promises nothing that did not happen. */
  readonly closing: string;
}

const UNABLE =
  'Perdón, no pude resolverlo. Ya le avisé a una persona del equipo para que siga con vos por acá.';

export const HANDOFFS: Record<SummaryCause, Handoff> = {
  human_requested: {
    summary: 'El cliente pidió hablar con una persona.',
    reason: 'REQUESTED',
    closing:
      'Dale, ya le avisé al equipo. Una persona te va a responder por acá.',
  },
  deletion_requested: {
    summary:
      'El cliente pidió que se borren sus datos. Solicitud registrada, sin ejecutar: requiere gestión del equipo.',
    reason: 'REQUESTED',
    closing:
      'Recibí tu pedido de borrar tus datos y quedó registrado para que lo gestione el equipo. Una persona te va a responder por acá.',
  },
  monetary_consequence: {
    summary:
      'El cliente consulta por un pago, una seña o una devolución. La IA no prometió nada.',
    reason: 'UNRESOLVED',
    closing:
      'Los temas de pagos los ve una persona del equipo. Ya le avisé para que te responda por acá.',
  },
  booking_changes_disabled: {
    summary:
      'El equipo debe gestionar la solicitud de cancelación o reprogramación.',
    reason: 'BOOKING_CHANGES_DISABLED',
    closing:
      'Una persona del equipo se encarga de cambiar o cancelar tu turno. Ya le avisé para que te responda por acá.',
  },
  tool_failure: {
    summary:
      'Falló una consulta u operación del sistema y la IA no pudo seguir.',
    reason: 'TOOL_FAILURE',
    closing: UNABLE,
  },
  context_unusable: {
    summary: 'La IA no pudo leer la conversación de forma segura.',
    reason: 'UNRESOLVED',
    closing: UNABLE,
  },
  invalid_response: {
    summary: 'La IA no pudo resolver el pedido del cliente.',
    reason: 'UNRESOLVED',
    closing: UNABLE,
  },
};

/** The stored summary is the durable record of the cause. */
export function handoffOf(summary: string): Handoff {
  return (
    Object.values(HANDOFFS).find((handoff) => handoff.summary === summary) ??
    HANDOFFS.invalid_response
  );
}
