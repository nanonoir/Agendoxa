// Customer-facing wording. The model words results and options from verified
// facts; the backend checks those facts and keeps a safe contingency text for
// when the model is unavailable, late or wrong.

import { Logger } from '@nestjs/common';
import { MAX_MANAGEABLE_BOOKING_CHOICES } from '../../modules/agent/runtime/booking-change-dialogue.js';
import { plainText } from '../../modules/agent/models/reply-guard.js';
import {
  backendDates,
  backendTimes,
  checkWording,
  policyMinutes,
  type WordingFacts,
} from '../../modules/agent/models/verified-wording.js';
import type {
  ReplyDraft,
  SummaryCause,
} from '../../modules/agent/runtime/conversation-graph.js';
import {
  addDays,
  toLocalMoment,
} from '../../modules/agent/runtime/local-time.js';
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
        text: 'Para eso no tenemos horarios libres. ¿Probamos con otro día?',
        offeredSlots: [],
      };
    const directory = this.draft?.context?.directory;
    const service = directory?.services.find(
      ({ id }) => id === first.selection.serviceId,
    )?.name;
    const subject = [service, money(first.price)].filter(Boolean).join(', ');
    const who = ({ selection: { resource } }: typeof first) =>
      resource.mode === 'SPECIFIC'
        ? directory?.professionals.find(({ id }) => id === resource.resourceId)
            ?.name
        : undefined;
    const dayOf = ({ selection }: typeof first) =>
      toLocalMoment(selection.startAt, this.timezone ?? 'UTC').day;
    // Contingency only: the model words offers itself. Read in time order.
    const ordered = [...items].sort((a, b) =>
      a.selection.startAt.localeCompare(b.selection.startAt),
    );
    const groups = new Map<string, typeof ordered>();
    for (const item of ordered) {
      const key = `${dayOf(item)}|${who(item) ?? ''}`;
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    const times = (group: typeof ordered) => {
      const clocks = group.map(({ selection }) =>
        this.clock(selection.startAt),
      );
      return clocks.length < 2
        ? clocks.join('')
        : `${clocks.slice(0, -1).join(', ')} o ${clocks.at(-1)}`;
    };
    const lines =
      items.length === 1
        ? [
            ...(intro ? [sentence(intro)] : []),
            `Tenemos lugar el ${this.when(first.selection.startAt)}${who(first) ? ` con ${who(first)}` : ''} (${subject}). ¿Te lo guardo?`,
          ]
        : [
            ...(intro ? [sentence(intro)] : []),
            `Para ${subject} tenemos lugar:`,
            ...[...groups.values()].map((group) => {
              const name = who(group[0]!);
              return `- el ${dayOf(group[0]!)}${name ? ` con ${name}` : ''} a las ${times(group)}`;
            }),
            '¿Cuál te sirve?',
          ];
    return {
      text: lines.join('\n'),
      offeredSlots: projectSlots(ordered.map(({ selection }) => selection)),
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
            'Tenemos estos servicios:',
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
        return 'No vemos turnos tuyos para gestionar por acá. ¿Querés reservar uno?';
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
    // The model's whole offer, already checked against these very slots.
    if (draft?.complete && draft.text && items.length === draft.offer?.length)
      return {
        text: draft.text,
        offeredSlots: projectSlots(items.map(({ selection }) => selection)),
      };
    if (items.length > 0) return write.options(items);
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

const logger = new Logger('CustomerReply');

interface WordingPlan {
  readonly facts: readonly string[];
  readonly task: string;
  readonly check: WordingFacts;
}

/** Facts for one wording call, in the tenant's time and language. */
class Facts {
  readonly today: string;
  private readonly timezone: string;

  constructor(private readonly draft: ReplyDraft) {
    const business = draft.context?.business;
    this.timezone = business?.timezone ?? 'UTC';
    this.today = business?.localDate ?? new Date().toISOString().slice(0, 10);
  }

  moment(instant: string) {
    const local = toLocalMoment(instant, this.timezone);
    const relative =
      local.date === this.today
        ? 'hoy, '
        : local.date === addDays(this.today, 1)
          ? 'mañana, '
          : '';
    return { ...local, label: `${relative}${local.day} a las ${local.time}` };
  }

  get knownNames(): string[] {
    return (this.draft.context?.directory?.professionals ?? []).map(
      ({ name }) => name,
    );
  }

  professional(slot: SlotSelection): string | undefined {
    const { resource } = slot;
    return resource.mode === 'SPECIFIC'
      ? this.draft.context?.directory?.professionals.find(
          ({ id }) => id === resource.resourceId,
        )?.name
      : undefined;
  }

  service(serviceId: string): string | undefined {
    return this.draft.context?.directory?.services.find(
      ({ id }) => id === serviceId,
    )?.name;
  }

  /**
   * The business's own description of a service, as a verified fact the
   * wording may use to answer what the customer asked about it.
   */
  about(service: { readonly id?: string; readonly name?: string }): string[] {
    const description = this.draft.context?.directory?.services.find(
      ({ id, name }) =>
        service.id !== undefined ? id === service.id : name === service.name,
    )?.description;
    return description
      ? [
          `Descripción del servicio escrita por el negocio (usala solo si el cliente preguntó por el servicio): ${sentence(description)}`,
        ]
      : [
          'El negocio no cargó una descripción de este servicio: si el cliente preguntó de qué se trata, no lo sabemos.',
        ];
  }

  /** Professional names written in backend text. */
  namesIn(text: string): string[] {
    return this.knownNames.filter((name) => text.includes(name));
  }

  base(): Omit<WordingFacts, 'names'> {
    return {
      today: this.today,
      times: [],
      dates: [],
      knownNames: this.knownNames,
      amounts: [],
    };
  }
}

const price = (amount: string) =>
  Number(amount) === 0 ? 'sin costo' : money(amount);

/** What the model must say for a verified result, and how it is checked. */
function wordingPlan(
  outcome: DraftToolOutcome,
  draft: ReplyDraft,
): WordingPlan | null {
  const facts = new Facts(draft);
  if (outcome.kind === 'refused') {
    return {
      facts: [
        `Resultado: ${refusalText(outcome)}`,
        'No se hizo ningún cambio.',
      ],
      task: 'Explicá ese resultado con tus palabras, sin dar por hecho ningún cambio, y proponé el siguiente paso que corresponda.',
      check: { ...facts.base(), names: [] },
    };
  }
  switch (outcome.tool) {
    case 'createHold': {
      const { booking, terms, holdExpiresAt, payment } = outcome.value;
      if (payment.kind !== 'NOT_REQUIRED') return null;
      const when = facts.moment(booking.startAt);
      const expiry = facts.moment(holdExpiresAt);
      const duration =
        (Date.parse(booking.endAt) - Date.parse(booking.startAt)) / 60000;
      const policies =
        terms.cancellationPolicy === terms.reschedulePolicy
          ? [
              `Cancelación y reprogramación: ${sentence(terms.cancellationPolicy)}`,
            ]
          : [
              `Cancelación: ${sentence(terms.cancellationPolicy)}`,
              `Reprogramación: ${sentence(terms.reschedulePolicy)}`,
            ];
      return {
        facts: [
          `Turno guardado temporalmente, todavía SIN confirmar: ${booking.serviceName} con ${booking.resourceName}${booking.attendeeName ? `, para ${booking.attendeeName}` : ''}.`,
          `Día y hora: ${when.label}.`,
          `Duración: ${duration} minutos.`,
          `Precio: ${price(terms.totalPrice)}.`,
          `Lo guardamos hasta las ${expiry.time}.`,
          ...policies,
          ...facts.about({ name: booking.serviceName }),
        ],
        task: 'Presentá el turno con su día, hora, profesional, duración, precio y las condiciones de cancelación y reprogramación; contá hasta qué hora lo guardamos y terminá preguntando si lo confirmamos. Todavía no está confirmado.',
        check: {
          ...facts.base(),
          times: [when.time, expiry.time],
          requiredTimes: [when.time],
          dates: [when.date],
          requiredDates: [when.date],
          names: [booking.resourceName],
          requiredNames: [booking.resourceName],
          amounts: [terms.totalPrice],
          requiredAmount: terms.totalPrice,
          requiredMinutes: [
            [duration],
            ...new Map(
              [terms.cancellationPolicy, terms.reschedulePolicy]
                .flatMap(policyMinutes)
                .map((options) => [options.join(), options] as const),
            ).values(),
          ],
          question: true,
        },
      };
    }
    case 'prepareCustomerAction': {
      const { summary, lateConsequence } = outcome.value;
      const times = backendTimes(summary);
      const dates = backendDates(summary, facts.today);
      const names = facts.namesIn(summary);
      const amounts = [...summary.matchAll(/\$\s?(\d[\d.,]*)/g)].map(
        ([, raw]) => raw ?? '',
      );
      return {
        facts: [
          `Propuesta pendiente, todavía sin hacer: ${sentence(summary)}`,
          ...(lateConsequence
            ? [`Aviso obligatorio, copialo textual: ${lateConsequence.notice}`]
            : []),
        ],
        task: `Mostrá la propuesta pendiente con sus datos y preguntá si la confirma. Nada se hizo todavía.${lateConsequence ? ' Incluí el aviso obligatorio textual y pedí que acepte esa condición.' : ''}`,
        check: {
          ...facts.base(),
          times,
          requiredTimes: times,
          dates,
          requiredDates: dates,
          names,
          requiredNames: names,
          amounts,
          ...(lateConsequence ? { verbatim: [lateConsequence.notice] } : {}),
          question: true,
        },
      };
    }
    case 'confirmHoldWithoutDeposit': {
      const slot = draft.confirmedSlot;
      if (!slot || outcome.value.status !== 'CONFIRMED') return null;
      const when = facts.moment(slot.startAt);
      const name = facts.professional(slot);
      const service = facts.service(slot.serviceId);
      return {
        facts: [
          `Turno confirmado${service ? ` de ${service}` : ''}${name ? ` con ${name}` : ''}: ${when.label}.`,
          ...facts.about({ id: slot.serviceId }),
        ],
        task: 'Contá con calidez que el turno quedó confirmado, con su día y hora, y despedite brevemente (por ejemplo, que lo esperamos). Sin preguntas.',
        check: {
          ...facts.base(),
          times: [when.time],
          requiredTimes: [when.time],
          dates: [when.date],
          requiredDates: [when.date],
          names: name ? [name] : [],
          results: ['confirm'],
        },
      };
    }
    case 'cancelOwnBooking': {
      const staff = outcome.value.financialHandling === 'PERSONNEL_REQUIRED';
      return {
        facts: [
          'El turno quedó cancelado.',
          ...(staff ? ['Lo del pago lo revisa una persona del equipo.'] : []),
        ],
        task: `Contá que el turno quedó cancelado${staff ? ' y que lo del pago lo revisa una persona del equipo' : ''}, y ofrecé ayuda si necesita algo más.`,
        check: { ...facts.base(), names: [], results: ['cancel'] },
      };
    }
    case 'rescheduleOwnBooking': {
      const { booking } = outcome.value;
      const when = facts.moment(booking.startAt);
      return {
        facts: [
          `Turno reprogramado: ${booking.serviceName} con ${booking.resourceName}, ${when.label}.`,
        ],
        task: 'Contá que el turno quedó para el nuevo día y hora, con quién, y ofrecé ayuda si necesita algo más.',
        check: {
          ...facts.base(),
          times: [when.time],
          requiredTimes: [when.time],
          dates: [when.date],
          requiredDates: [when.date],
          names: [booking.resourceName],
          requiredNames: [booking.resourceName],
          results: ['reschedule'],
        },
      };
    }
    default:
      return null;
  }
}

/** A backend question: only its own days, times and names, every option kept. */
function clarifyPlan(
  clarify: NonNullable<ReplyDraft['clarify']>,
  draft: ReplyDraft,
): WordingPlan {
  return {
    facts: clarify.facts,
    task: clarify.task,
    check: {
      ...new Facts(draft).base(),
      times: clarify.times ?? [],
      dates: clarify.dates ?? [],
      names: clarify.names ?? [],
      mentions: clarify.options ?? [],
      question: true,
    },
  };
}

/** Why pending terms are shown again, for the model to say first. */
const REASKED: Record<
  Exclude<NonNullable<ReplyDraft['notice']>, 'clarify'>,
  { readonly fact: string; readonly task: string }
> = {
  unreadable: {
    fact: 'El último mensaje del cliente fue un audio, una imagen o un archivo: no podemos escucharlo ni verlo.',
    task: 'Empezá diciendo en pocas palabras que no podés escuchar audios ni ver archivos y pedí que responda por escrito.',
  },
  confirm_again: {
    fact: 'Antes no pudimos procesar su mensaje; lo pendiente sigue igual y no se hizo ningún cambio.',
    task: 'Aclará brevemente que sigue pendiente, sin pedir disculpas largas.',
  },
};

/**
 * Results are worded by the model (DA-04) from verified facts only, and sent
 * only when every fact in the wording checks out (DA-05). A failed or late
 * wording never repeats the operation: the backend contingency is sent.
 */
export async function composeCustomerReply(
  outcome: DraftToolOutcome | null,
  draft?: ReplyDraft,
): Promise<CustomerReply> {
  const fallback = writeCustomerReply(outcome, draft);
  if (!draft?.wording) return fallback;
  const { notice } = draft;
  // A question the backend settled is worded from its facts; a result too,
  // and a re-presentation with why it is shown again. Anything else carrying
  // a notice or model text keeps it.
  const plan =
    draft.clarify && draft.text && !notice && !draft.offer?.length
      ? clarifyPlan(draft.clarify, draft)
      : outcome &&
          !draft.text &&
          (!notice || (notice !== 'clarify' && outcome.kind === 'ok'))
        ? wordingPlan(outcome, draft)
        : null;
  if (!plan) return fallback;
  const why = notice && notice !== 'clarify' ? REASKED[notice] : null;
  const text = plainText(
    await draft.wording({
      facts: why ? [why.fact, ...plan.facts] : plan.facts,
      task: why ? `${why.task} ${plan.task}` : plan.task,
      history: draft.context?.messages ?? [],
      ...(draft.context?.business?.name
        ? { business: draft.context.business.name }
        : {}),
    }),
  );
  const rejected = text ? checkWording(text, plan.check) : 'empty';
  // Content-free: which result and why the wording was not used.
  logger.log({
    event: 'agent_wording',
    tool: draft.clarify && draft.text ? 'clarify' : outcome?.tool,
    outcome: rejected ? 'fallback' : 'model',
    ...(rejected ? { reason: rejected } : {}),
  });
  return rejected ? fallback : { text, offeredSlots: [] };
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
