// One dialogue execution. The model picks functions by name and number; this
// adapter maps them to AGT-02 proposals, which the graph still validates.

import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import type { z } from 'zod';
import type { ResolvedProfile } from '../runtime/model-profile.js';
import {
  ModelTransientFailure,
  type Clarification,
  type ModelInput,
  type ModelPort,
  type ModelTurn,
  type UnresolvedReference,
} from '../runtime/model-port.js';
import {
  listedBookings,
  type ChangeSelection,
} from '../runtime/booking-change-dialogue.js';
import {
  slotKey,
  UNREADABLE,
  type PendingChoice,
  type ReaskNotice,
} from '../runtime/runtime-state.js';
import { openingsOn } from '../runtime/business-clock.js';
import { addDays, dayLabel, toLocalMoment } from '../runtime/local-time.js';
import type {
  CustomerAction,
  CustomerBooking,
  EnabledToolName,
  SlotSelection,
  ToolProposal,
} from '../tools/contracts.js';
import { askWhich, whichQuestion } from './dialogue-bookings.js';
import {
  askProfessional,
  askService,
  professionalQuestion,
  serviceCandidates,
  serviceQuestion,
} from './dialogue-choices.js';
import { DIALOGUE_SYSTEM_PROMPT } from './dialogue-prompt.js';
import {
  FOUND_NUMBER_BASE,
  matchName,
  pickSlots,
  searchRange,
  type FoundSlot,
  type SlotPreference,
} from './dialogue-references.js';
import {
  DIALOGUE_TOOL_SCHEMAS,
  HANDOFF_REASONS,
  type DialogueToolName,
} from './dialogue-tools.js';
import { renderContext, renderResult } from './dialogue-view.js';
import { plainText, rejectReply } from './reply-guard.js';
import {
  checkWording,
  mentionedTimes,
  type WordingFacts,
} from './verified-wording.js';

export interface ChatCompletion {
  readonly text: string;
  /** Only the first call: one sequential tool per step. */
  readonly toolCall: { readonly name: string; readonly args: unknown } | null;
}

/** One provider call, already subject to eligibility, budget and metrics. */
export interface DialogueClient {
  complete(
    messages: readonly BaseMessage[],
    options: { readonly signal: AbortSignal; readonly isRetry: boolean },
  ): Promise<ChatCompletion>;
}

interface Step {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly preference: SlotPreference;
  /** Local dates a search covered. */
  readonly range?: { readonly from: string; readonly to: string };
  result?: string;
}

/** Searched days whose regular hours can explain a miss. */
const MAX_EXPLAINED_DAYS = 3;

type Args<K extends DialogueToolName> = z.infer<
  (typeof DIALOGUE_TOOL_SCHEMAS)[K]
>;

const propose = (proposal: ToolProposal): ModelTurn => ({
  kind: 'proposal',
  proposal,
});
const unresolved = (
  tool: EnabledToolName,
  reason: UnresolvedReference,
): ModelTurn => ({ kind: 'unresolved', tool, reason });
const LIST_BOOKINGS = propose({ name: 'listOwnBookings', arguments: {} });
const ANYONE = /^(cualquiera|indistinto|el que sea|no importa|quien sea)$/i;
const MAX_OFFER = 5;
const WHICH_ONE = 'No sé a cuál te referís. Tenés estos turnos:';
const KEEPS_SERVICE =
  'Por este chat puedo cambiar el día y la hora de tu turno, pero no el servicio. Si querés otro servicio, puedo cancelar ese turno y reservar uno nuevo, o pedirlo a una persona del equipo.';
const KEEPS_SERVICE_FACTS: Clarification = {
  facts: [
    'Por este chat se puede cambiar el día y la hora de un turno, pero no el servicio.',
    'Si quiere otro servicio: cancelar ese turno y reservar uno nuevo, o pedírselo a una persona del equipo.',
  ],
  task: 'Explicalo brevemente y preguntale cómo prefiere seguir.',
};
/** Longer waits are an exhausted quota, which a person must see. */
const BUSY_WINDOW_MS = 60_000;
/** BR-AGT-06: a busy provider is said safely; it is no reason for a takeover. */
const BUSY: ModelTurn = {
  kind: 'reply',
  text: 'Ahora mismo no pude procesar tu mensaje y no hice ningún cambio. ¿Me lo repetís en un minuto? Si preferís, te paso con una persona del equipo.',
};

/** A busy provider must not leave doubt about what was waiting. */
const BUSY_PENDING: ModelTurn = {
  kind: 'reply',
  text: 'Ahora mismo no pude procesar tu mensaje y no hice ningún cambio. Lo que te pedí confirmar sigue pendiente, todavía sin hacerse: si querés confirmarlo, respondeme sí y te lo vuelvo a mostrar.',
};

/** Proposes showing what is pending again, under a fresh confirmation. */
function reask(input: ModelInput, notice: ReaskNotice): ModelTurn | null {
  const { change, hold } = input.booking;
  const action: CustomerAction | null = change?.pending
    ? change.pending.action
    : hold?.payment === 'NOT_REQUIRED'
      ? { kind: 'CONFIRM_HOLD', bookingId: hold.bookingId }
      : null;
  return action
    ? {
        kind: 'proposal',
        proposal: { name: 'prepareCustomerAction', arguments: { action } },
        notice,
      }
    : null;
}

export class DialogueModel implements ModelPort {
  private readonly steps: Step[] = [];
  private readonly found: FoundSlot[] = [];
  private latestStart = 0;
  private missedTime: string | null = null;
  private searched: { readonly from: string; readonly to: string } | null =
    null;
  private bookings: readonly CustomerBooking[] | null = null;
  private lastAttempt = -1;
  /** Asked about in this run, before the checkpoint knows about it. */
  private selection: ChangeSelection | null = null;

  constructor(private readonly client: DialogueClient) {}

  async interpret(
    profile: ResolvedProfile,
    signal: AbortSignal,
    input?: ModelInput,
  ): Promise<ModelTurn> {
    if (!input?.business) throw new Error('Dialogue context is required');
    this.observe(input);
    const turn =
      this.decided(input) ?? (await this.ask(profile, signal, input));
    return turn.kind === 'reply' &&
      this.selection &&
      !turn.discardPending &&
      !turn.changing
      ? { ...turn, changing: this.selection }
      : turn;
  }

  private async ask(
    profile: ResolvedProfile,
    signal: AbortSignal,
    input: ModelInput,
  ): Promise<ModelTurn> {
    const messages = this.messages(input);
    const isRetry = this.lastAttempt === input.toolCalls;
    this.lastAttempt = input.toolCalls;
    let completion: ChatCompletion;
    try {
      completion = await this.client.complete(messages, { signal, isRetry });
    } catch (error) {
      if (
        profile.provider === 'groq' &&
        isRetry &&
        error instanceof ModelTransientFailure &&
        error.code === 'malformed_output'
      ) {
        const fallback =
          this.unavailableTimeAfterOwnBookingRead(input) ??
          this.firstAvailabilityOffer(input);
        if (fallback) {
          throw new ModelTransientFailure(error.code, { fallback });
        }
      }
      // No command ran: the model is never asked again after one.
      if (
        error instanceof ModelTransientFailure &&
        error.code === 'rate_limited' &&
        (error.options.retryAfterMs ?? 0) < BUSY_WINDOW_MS
      )
        throw new ModelTransientFailure(error.code, {
          ...error.options,
          fallback: reask(input, 'confirm_again') ? BUSY_PENDING : BUSY,
        });
      throw error;
    }
    const { text, toolCall } = completion;
    if (!toolCall) {
      return this.reply(text, input, messages);
    }
    // gpt-oss may leak its channel marker into the function name.
    const name = toolCall.name.split('<|')[0]!.trim();
    const schema = Object.hasOwn(DIALOGUE_TOOL_SCHEMAS, name)
      ? DIALOGUE_TOOL_SCHEMAS[name as DialogueToolName]
      : undefined;
    const parsed = schema?.safeParse(toolCall.args ?? {});
    if (!parsed?.success) throw new ModelTransientFailure('malformed_output');
    const { data } = parsed;
    const turn = this.map(name as DialogueToolName, data, input, messages);
    if (turn.kind === 'proposal' || turn.kind === 'unresolved') {
      const args = data as Record<string, unknown>;
      const search =
        name === 'buscar_horarios'
          ? (data as unknown as Args<'buscar_horarios'>)
          : undefined;
      this.steps[input.toolCalls] = {
        name,
        args,
        preference: { part: search?.franja, time: search?.hora },
        ...(search
          ? {
              range: searchRange(
                input.business!.localDate,
                search.desde,
                search.hasta,
              ),
            }
          : {}),
      };
    }
    return turn;
  }

  /** The only turn that needs no model: nothing was written that can be read. */
  private decided(input: ModelInput): ModelTurn | undefined {
    const { booking, history } = input;
    // Nothing to read: no model call, no quota, and nothing pending is lost.
    const unanswered = history.slice(
      history.findLastIndex(({ author }) => author !== 'CUSTOMER') + 1,
    );
    if (
      input.toolCalls === 0 &&
      unanswered.length > 0 &&
      unanswered.every(({ text }) => !text?.trim())
    )
      return (
        reask(input, 'unreadable') ?? {
          kind: 'reply',
          text: UNREADABLE,
          ...(booking.choice ? { choice: booking.choice } : {}),
        }
      );
    return undefined;
  }

  private selected(input: ModelInput): ChangeSelection {
    const change = input.booking.change;
    const kept = this.selection ?? {
      kind: change?.kind ?? null,
      listed: change?.listed ?? [],
      origin: change?.origin ?? null,
    };
    // A list read in this run counts before the checkpoint records it.
    return kept.listed.length === 0 && this.bookings
      ? { ...kept, listed: listedBookings(this.bookings) }
      : kept;
  }

  /** Offered slots that fit what a search asks for. */
  private offeredAt(
    input: ModelInput,
    serviceId: string,
    { from, to, time }: PendingChoice['search'],
  ): SlotSelection[] {
    const { timezone } = input.business!;
    return input.booking.offered.filter((slot) => {
      const moment = toLocalMoment(slot.startAt, timezone);
      return (
        slot.serviceId === serviceId &&
        moment.date >= from &&
        moment.date <= to &&
        (!time || moment.time === time)
      );
    });
  }

  private firstAvailabilityOffer(input: ModelInput): ModelTurn | undefined {
    if (
      input.toolCalls !== 1 ||
      this.steps[0]?.name !== 'buscar_horarios' ||
      input.toolOutcome?.kind !== 'ok' ||
      input.toolOutcome.tool !== 'findFreeSlots' ||
      input.customer?.upcomingCount !== 0 ||
      input.booking.hold ||
      input.booking.unresolved ||
      input.booking.change?.pending ||
      input.booking.change?.manageable.length ||
      this.found.length === 0
    ) {
      return undefined;
    }
    const offer = this.found
      .slice(0, MAX_OFFER)
      .map(({ selection }) => selection);
    return {
      kind: 'reply',
      text:
        offer.length === 1
          ? 'Para un turno nuevo, esta es la opción disponible:'
          : 'Para un turno nuevo, estas son las opciones disponibles:',
      offer,
    };
  }

  /** No change intent is inferred from reads, and no selectable offer is made. */
  private unavailableTimeAfterOwnBookingRead(
    input: ModelInput,
  ): ModelTurn | undefined {
    const search = this.steps[input.toolCalls - 1];
    const ownBookings = this.steps[input.toolCalls - 2];
    const result = input.toolOutcome;
    const change = input.booking.change;
    if (
      input.toolCalls !== 2 ||
      ownBookings?.name !== 'ver_mis_turnos' ||
      search?.name !== 'buscar_horarios' ||
      !search.preference.time ||
      result?.kind !== 'ok' ||
      result.tool !== 'findFreeSlots' ||
      !change ||
      change.pending ||
      !this.bookings?.some(
        ({ id, status }) =>
          status === 'CONFIRMED' && change.manageable.includes(id),
      ) ||
      !input.business
    ) {
      return undefined;
    }
    const requestedTime = search.preference.time;
    const { timezone } = input.business;
    const exact = result.value.items.some(
      ({ selection }) =>
        toLocalMoment(selection.startAt, timezone).time === requestedTime,
    );
    if (exact) return undefined;
    return {
      kind: 'reply',
      text: 'No encontré ese horario. No hice cambios en tus turnos. ¿Querés que busque otro horario?',
    };
  }

  /** Idempotent per step: a retry of the same step adds nothing. */
  private observe(input: ModelInput): void {
    const step = this.steps[input.toolCalls - 1];
    const outcome = input.toolOutcome;
    if (!step || step.result !== undefined || !outcome) return;
    let shown = null;
    if (outcome.kind === 'ok' && outcome.tool === 'findFreeSlots') {
      const picked = pickSlots(
        outcome.value.items,
        step.preference,
        input.business!.timezone,
      );
      this.latestStart = this.found.length;
      this.missedTime = picked.exact ? null : (step.preference.time ?? null);
      shown = { ...picked, first: this.latestStart + 1 };
      this.found.push(...picked.slots);
    }
    if (outcome.kind === 'ok' && outcome.tool === 'listOwnBookings')
      this.bookings = outcome.value.items.slice(0, MAX_OFFER);
    if (step.range) this.searched = step.range;
    step.result =
      (shown && this.missedTime
        ? `Hora solicitada sin disponibilidad: ${this.missedTime}. ${this.hoursOfSearch(input, this.missedTime)}`
        : '') + renderResult(input, outcome, shown);
  }

  /** Verified regular hours of the searched days, to explain a miss. */
  private hoursOfSearch(input: ModelInput, missed: string): string {
    const openings = input.business?.openings;
    if (!openings?.length || !this.searched) return '';
    const lines: string[] = [];
    for (
      let date = this.searched.from;
      date <= this.searched.to && lines.length < MAX_EXPLAINED_DAYS;
      date = addDays(date, 1)
    ) {
      const today = openingsOn(openings, date);
      const outside = today.every(
        ({ startTime, endTime }) => missed < startTime || missed >= endTime,
      );
      lines.push(
        today.length === 0
          ? `El ${dayLabel(date)} no atendemos.`
          : `Horario habitual del ${dayLabel(date)}: ${today
              .map(({ startTime, endTime }) => `${startTime} a ${endTime}`)
              .join(' y ')}; las ${missed} ${
              outside
                ? 'quedan fuera de ese horario'
                : 'están dentro de ese horario, pero en esta búsqueda no hay lugar libre a esa hora'
            }.`,
      );
    }
    return lines.length ? `${lines.join(' ')} ` : '';
  }

  private messages(input: ModelInput): BaseMessage[] {
    const messages: BaseMessage[] = [
      new SystemMessage(DIALOGUE_SYSTEM_PROMPT),
      ...input.history.map(({ author, text }) => {
        const content = text?.trim() || '[mensaje sin texto: audio o imagen]';
        if (author === 'CUSTOMER') return new HumanMessage(content);
        return new AIMessage(
          author === 'HUMAN' ? `[escribió el personal] ${content}` : content,
        );
      }),
      new SystemMessage(
        renderContext(
          this.selection
            ? {
                ...input,
                booking: {
                  ...input.booking,
                  change: {
                    pending: null,
                    ...input.booking.change,
                    ...this.selection,
                    manageable: this.selection.listed.map(({ id }) => id),
                  },
                },
              }
            : input,
        ),
      ),
    ];
    let complete = true;
    for (let index = 0; index < input.toolCalls; index++) {
      const step = this.steps[index];
      if (step?.result === undefined) {
        complete = false;
        continue;
      }
      const id = `call_${index}`;
      messages.push(
        new AIMessage({
          content: '',
          tool_calls: [{ id, name: step.name, args: step.args }],
        }),
        new ToolMessage({
          content: step.result,
          tool_call_id: id,
          name: step.name,
        }),
      );
    }
    // A resumed run has no transcript, only its last refused result.
    if (!complete && input.toolOutcome)
      messages.push(
        new SystemMessage(
          `Resultado anterior: ${renderResult(input, input.toolOutcome, null)}`,
        ),
      );
    return messages;
  }

  private rejection(
    text: string,
    input: ModelInput,
    messages: readonly BaseMessage[],
  ) {
    const supported = messages
      .slice(1)
      .map(({ text: content }) => content)
      .join('\n');
    const rejected = rejectReply(
      text,
      supported,
      this.found.length > 0 || input.booking.offered.length > 0,
    );
    if (rejected) return rejected;
    // Spoken times too ("hasta las 13"): each must be one the model was shown.
    const known = new Set(mentionedTimes(supported).flat());
    return mentionedTimes(text).some(
      (readings) => !readings.some((time) => known.has(time)),
    )
      ? 'unsupported'
      : null;
  }

  /** Wording that fails the check costs the run's retry, then is dropped. */
  private reply(
    raw: string,
    input: ModelInput,
    messages: readonly BaseMessage[],
    extra: { readonly discardPending?: boolean } = {},
  ): ModelTurn {
    const text = plainText(raw);
    const searched =
      input.toolOutcome?.kind === 'ok' &&
      input.toolOutcome.tool === 'findFreeSlots' &&
      this.found.length > this.latestStart;
    if (searched) return this.offerMentioned(text, input);
    if (this.rejection(text, input, messages))
      throw new ModelTransientFailure('malformed_output', {
        fallback: { kind: 'reply', ...extra },
      });
    return { kind: 'reply', text, ...extra };
  }

  /**
   * The model writes the whole offer (RF-04). It is sent only when every fact
   * in it is verified and every offered time is named; otherwise the run's
   * retry is spent and the backend contingency lists the same options.
   */
  private offer(
    slots: readonly FoundSlot[],
    message: string | null | undefined,
    input: ModelInput,
  ): ModelTurn {
    const text = plainText(message ?? '');
    const { timezone } = input.business!;
    const shown = slots.slice(0, MAX_OFFER);
    const fallback: ModelTurn = {
      kind: 'reply',
      offer: shown.map(({ selection }) => selection),
      ...(this.missedTime ? { preferredTime: this.missedTime } : {}),
    };
    if (!text) return fallback;
    // Only the options the text names are offered, in the order the customer
    // reads them: nothing unseen can be chosen later.
    const position = ({ selection }: FoundSlot) =>
      mentionedTimes(text).findIndex((readings) =>
        readings.includes(toLocalMoment(selection.startAt, timezone).time),
      );
    const named = shown
      .filter((slot) => position(slot) >= 0)
      .sort((a, b) => position(a) - position(b));
    if (named.length === 0 || checkWording(text, this.offerFacts(named, input)))
      throw new ModelTransientFailure('malformed_output', { fallback });
    return {
      ...fallback,
      offer: named.map(({ selection }) => selection),
      text,
      complete: true,
    };
  }

  /** Facts for an offer naming `named`, the options the text mentions. */
  private offerFacts(
    named: readonly FoundSlot[],
    input: ModelInput,
  ): WordingFacts {
    const business = input.business!;
    const moments = named.map(({ selection }) =>
      toLocalMoment(selection.startAt, business.timezone),
    );
    const openings = business.openings ?? [];
    const range = this.searched;
    const dates = [business.localDate, ...moments.map(({ date }) => date)];
    for (
      let date = range?.from;
      date && range && date <= range.to;
      date = addDays(date, 1)
    )
      dates.push(date);
    const professionals = input.directory?.professionals ?? [];
    const names = named.flatMap(({ selection: { resource } }) =>
      resource.mode === 'SPECIFIC'
        ? professionals
            .filter(({ id }) => id === resource.resourceId)
            .map(({ name }) => name)
        : [],
    );
    const days = new Set(moments.map(({ date }) => date));
    return {
      today: business.localDate,
      times: [
        ...moments.map(({ time }) => time),
        ...(this.missedTime ? [this.missedTime] : []),
        ...openings.flatMap(({ startTime, endTime }) => [startTime, endTime]),
      ],
      dates,
      // Options over several days must say which day each one is.
      ...(days.size > 1 ? { requiredDates: [...days] } : {}),
      knownNames: professionals.map(({ name }) => name),
      names,
      amounts: named.map(({ price }) => price),
      question: true,
    };
  }

  /** The model named times without the offer function: offer exactly those. */
  private offerMentioned(text: string, input: ModelInput): ModelTurn {
    const { timezone } = input.business!;
    const current = this.found.slice(this.latestStart);
    const said = mentionedTimes(text).flat();
    const mentioned = current.filter(({ selection }) =>
      said.includes(toLocalMoment(selection.startAt, timezone).time),
    );
    return this.offer(mentioned.length > 0 ? mentioned : current, text, input);
  }

  private slot(number: number, input: ModelInput): SlotSelection | undefined {
    if (
      number > FOUND_NUMBER_BASE &&
      number <= FOUND_NUMBER_BASE + this.latestStart
    )
      return undefined;
    return number > FOUND_NUMBER_BASE
      ? this.found[number - FOUND_NUMBER_BASE - 1]?.selection
      : input.booking.offered[number - 1];
  }

  private map(
    name: DialogueToolName,
    data: unknown,
    input: ModelInput,
    messages: readonly BaseMessage[],
  ): ModelTurn {
    switch (name) {
      case 'ver_negocio':
        return propose({ name: 'getBusinessInformation', arguments: {} });
      case 'ver_servicios':
        return propose({ name: 'listServices', arguments: {} });
      case 'ver_mis_turnos':
        return LIST_BOOKINGS;
      case 'buscar_horarios':
        return this.search(data as Args<'buscar_horarios'>, input);
      case 'ofrecer_horarios': {
        const { opciones, mensaje } = data as Args<'ofrecer_horarios'>;
        const slots = [...new Set(opciones)].flatMap((number) =>
          number > FOUND_NUMBER_BASE + this.latestStart
            ? (this.found[number - FOUND_NUMBER_BASE - 1] ?? [])
            : [],
        );
        return slots.length > 0
          ? this.offer(slots, mensaje, input)
          : unresolved('findFreeSlots', 'option_not_offered');
      }
      case 'reservar':
        return this.reserve(data as Args<'reservar'>, input);
      // `turno` is a number from the list shown to the customer; the change
      // check still requires it to be one of their authorized bookings.
      case 'cancelar_turno':
        return this.change(
          input,
          'CANCEL',
          (data as Args<'cancelar_turno'>).turno,
          () => ({ kind: 'CANCEL' }),
        );
      case 'reprogramar_turno': {
        const { opcion, turno } = data as Args<'reprogramar_turno'>;
        const slot = this.slot(opcion, input);
        return this.change(input, 'RESCHEDULE', turno, () =>
          slot ? { kind: 'RESCHEDULE', slot } : undefined,
        );
      }
      // The model reads the consent; the graph still verifies its evidence.
      case 'confirmar':
        return this.confirm(input);
      case 'descartar': {
        const { mensaje } = data as Args<'descartar'>;
        return this.reply(
          mensaje || 'Listo, lo dejamos así. ¿Te ayudo con algo más?',
          input,
          messages,
          { discardPending: true },
        );
      }
      case 'derivar':
        return {
          kind: 'handoff',
          cause: HANDOFF_REASONS[(data as Args<'derivar'>).motivo],
        };
    }
  }

  private search(
    {
      servicio,
      profesional,
      desde,
      hasta,
      franja,
      hora,
    }: Args<'buscar_horarios'>,
    input: ModelInput,
  ): ModelTurn {
    const services = input.directory?.services ?? [];
    const professionals = input.directory?.professionals ?? [];
    const named = profesional && !ANYONE.test(profesional) ? profesional : null;
    const professional = named ? matchName(named, professionals) : undefined;
    const range = searchRange(input.business!.localDate, desde, hasta);
    const pending = {
      ...range,
      part: franja ?? null,
      time: hora ?? null,
    };
    // Only the exact catalog name runs a search. Several close names are asked
    // about; otherwise the model gets the whole catalog back and asks itself,
    // so a loose word never steers toward one service.
    const service = matchName(servicio, services, { partial: false });
    if (!service) {
      const candidates = serviceCandidates(servicio, services);
      return candidates.length > 1
        ? {
            kind: 'reply',
            text: askService(candidates),
            clarify: serviceQuestion(candidates),
            choice: {
              kind: 'service',
              ids: candidates.map(({ id }) => id),
              search: {
                ...pending,
                serviceId: null,
                resourceId: professional?.id ?? null,
              },
            },
          }
        : unresolved('findFreeSlots', 'service_not_found');
    }
    if (named && !professional && professionals.length > 0) {
      const search = { ...pending, serviceId: service.id, resourceId: null };
      const offered = new Set(
        this.offeredAt(input, service.id, search).flatMap(({ resource }) =>
          resource.mode === 'SPECIFIC' ? [resource.resourceId] : [],
        ),
      );
      const fitting = professionals.filter(({ id }) => offered.has(id));
      const options = fitting.length > 0 ? fitting : professionals;
      return {
        kind: 'reply',
        text: askProfessional(options),
        clarify: professionalQuestion(options),
        choice: {
          kind: 'professional',
          ids: options.map(({ id }) => id),
          search,
        },
      };
    }
    return propose({
      name: 'findFreeSlots',
      arguments: {
        serviceId: service.id,
        resource: professional
          ? { mode: 'SPECIFIC', resourceId: professional.id }
          : { mode: 'ANY' },
        ...range,
      },
    });
  }

  private reserve(
    { opcion, para }: Args<'reservar'>,
    input: ModelInput,
  ): ModelTurn {
    const slot = this.slot(opcion, input);
    // Choosing an option never confirms a hold: that is `confirmar` alone.
    if (!slot) return unresolved('createHold', 'option_not_offered');
    const offered = input.booking.offered.some(
      (item) => slotKey(item) === slotKey(slot),
    );
    // The customer has not seen a slot found in this very run.
    if (!offered)
      return this.offer(
        this.found.filter(({ selection }) => selection === slot),
        null,
        input,
      );
    return propose({
      name: 'createHold',
      arguments: { slot, ...(para ? { attendeeName: para } : {}) },
    });
  }

  /**
   * Prepares a change of a listed appointment. The model names it by the number
   * it was shown (`turno`); with none, only an appointment already settled or
   * the sole one listed qualifies. Anything else asks, never guesses.
   */
  private change(
    input: ModelInput,
    kind: 'CANCEL' | 'RESCHEDULE',
    turno: number | null | undefined,
    action: () =>
      | { kind: 'CANCEL' }
      | { kind: 'RESCHEDULE'; slot: SlotSelection }
      | undefined,
  ): ModelTurn {
    const state = this.selected(input);
    const { listed } = state;
    // References come from a list read in this dialogue, never from text.
    if (listed.length === 0)
      return this.bookings
        ? unresolved('prepareCustomerAction', 'booking_not_selected')
        : LIST_BOOKINGS;
    const settled = listed.find(({ id }) => id === state.origin);
    const chosen = turno
      ? listed[turno - 1]
      : (settled ?? (listed.length === 1 ? listed[0] : undefined));
    if (!chosen) {
      this.selection = { kind, listed, origin: null };
      return {
        kind: 'reply',
        text: askWhich(kind, listed, input.business!.timezone, WHICH_ONE),
        clarify: whichQuestion(kind, listed, input.business!.timezone),
      };
    }
    this.selection = { kind, listed, origin: chosen.id };
    const wanted = action();
    if (!wanted)
      return unresolved('prepareCustomerAction', 'option_not_offered');
    // A reschedule keeps the service of the appointment being moved.
    if (
      wanted.kind === 'RESCHEDULE' &&
      (input.directory?.services ?? []).some(
        ({ id, name }) =>
          name === chosen.serviceName && id !== wanted.slot.serviceId,
      )
    )
      return {
        kind: 'reply',
        text: KEEPS_SERVICE,
        clarify: KEEPS_SERVICE_FACTS,
        changing: this.selection,
      };
    return propose({
      name: 'prepareCustomerAction',
      arguments: {
        action: { ...wanted, bookingId: chosen.id } as CustomerAction,
      },
    });
  }

  /**
   * Executes only what the backend itself prepared. It never holds a slot: that
   * is `reservar`, on an option the customer chose.
   */
  private confirm(input: ModelInput): ModelTurn {
    const { booking } = input;
    const pending = booking.change?.pending;
    if (pending) {
      const { action, confirmationId, lateAcceptanceId } = pending;
      const common = {
        bookingId: action.bookingId,
        confirmationId,
        ...(lateAcceptanceId ? { lateAcceptanceId } : {}),
      };
      return action.kind === 'CANCEL'
        ? propose({ name: 'cancelOwnBooking', arguments: common })
        : propose({
            name: 'rescheduleOwnBooking',
            arguments: { ...common, slot: action.slot },
          });
    }
    if (booking.hold?.payment === 'NOT_REQUIRED')
      return propose({
        name: 'confirmHoldWithoutDeposit',
        arguments: {
          bookingId: booking.hold.bookingId,
          confirmationId: booking.hold.confirmationId,
        },
      });
    return unresolved('confirmHoldWithoutDeposit', 'nothing_to_confirm');
  }
}
