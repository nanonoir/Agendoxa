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
import { classifyExplicitConsent } from '../../messaging/index.js';
import type { ModelHistoryMessage } from '../runtime/history-budget.js';
import {
  ModelTransientFailure,
  type ModelInput,
  type ModelPort,
  type ModelTurn,
  type UnresolvedReference,
} from '../runtime/model-port.js';
import {
  listedBookings,
  type ChangeSelection,
  type ListedBooking,
} from '../runtime/booking-change-dialogue.js';
import {
  CONFIRMATION_PROMPT,
  slotKey,
  UNREADABLE,
  type PendingChoice,
  type ReaskNotice,
} from '../runtime/runtime-state.js';
import { toLocalMoment } from '../runtime/local-time.js';
import type {
  CustomerAction,
  CustomerBooking,
  EnabledToolName,
  SlotSelection,
  ToolProposal,
} from '../tools/contracts.js';
import {
  askNewTime,
  askWhich,
  asksSameTime,
  identifyBooking,
  matchingBookings,
  namesDestination,
  originPart,
  refersToBooking,
} from './dialogue-bookings.js';
import {
  askProfessional,
  askService,
  pickChoice,
  serviceCandidates,
} from './dialogue-choices.js';
import {
  asksForPerson,
  changeRequest,
  currentCustomerText,
  lastAssistantText,
  namedOffer,
  plain,
  type ChangeRequest,
} from './dialogue-intents.js';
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
  result?: string;
}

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
const HAS_TIME = /\d{1,2}[:.]\d{2}/;
const MAX_OFFER = 5;
const NEW_BOOKING =
  /\b(?:turno nuevo|nuevo turno|otro turno|reservar|reserva|sacar|agendar)\b/;
const OFFERS_PERSON = /te paso con (?:una persona|alguien)/i;
const WHICH_ONE = 'No sé a cuál te referís. Tenés estos turnos:';
const KEEPS_SERVICE =
  'Por este chat puedo cambiar el día y la hora de tu turno, pero no el servicio. Si querés otro servicio, puedo cancelar ese turno y reservar uno nuevo, o pedirlo a una persona del equipo.';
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
  private bookings: readonly CustomerBooking[] | null = null;
  private lastAttempt = -1;
  private changing: ChangeRequest | null = null;
  private clarified = false;
  /** Settled in this run, before the checkpoint knows about it. */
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
    const data =
      name === 'buscar_horarios'
        ? this.keepingOrigin(
            parsed.data as unknown as Args<'buscar_horarios'>,
            input,
          )
        : parsed.data;
    if (!data) return { kind: 'reply', text: KEEPS_SERVICE };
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
      };
    }
    return turn;
  }

  /** A turn that needs no model: the state and the reply settle it. */
  private decided(input: ModelInput): ModelTurn | undefined {
    const { booking, history, business } = input;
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
    if (!business || booking.unresolved) return undefined;
    if (input.toolCalls === 1)
      return this.afterListing(input) ?? this.afterClarified(input);
    if (input.toolCalls !== 0) return undefined;
    const text = currentCustomerText(history);

    // A new request drops whatever was pending, so it goes before any yes or no.
    this.changing = changeRequest(text);
    if (this.changing) return this.recorded('ver_mis_turnos', LIST_BOOKINGS);

    const pending = booking.change?.pending;
    const command = pending
      ? pending.action.kind === 'CANCEL'
        ? 'cancelOwnBooking'
        : 'rescheduleOwnBooking'
      : booking.hold?.payment === 'NOT_REQUIRED'
        ? 'confirmHoldWithoutDeposit'
        : null;
    if (command) {
      const consent = classifyExplicitConsent(text, command);
      const asked = lastAssistantText(history);
      // A yes or no counts only as an answer to our own question. Elsewhere it
      // asks again: it never reaches the model and never runs anything.
      if (!asked.includes(CONFIRMATION_PROMPT)) {
        if (consent === 'unclear') return undefined;
        const chosen = this.resolveChoice(input, text);
        if (chosen) return chosen;
        return consent === 'affirmative' && OFFERS_PERSON.test(asked)
          ? { kind: 'handoff', cause: 'human_requested' }
          : reask(input, 'confirm_again')!;
      }
      if (consent === 'affirmative')
        return this.recorded('confirmar', this.confirm(input));
      if (consent === 'negative')
        return {
          kind: 'reply',
          discardPending: true,
          text: pending
            ? 'Listo, no hice ningún cambio: tu turno sigue como estaba. ¿Necesitás algo más?'
            : 'Listo, no lo confirmo: ese horario se libera solo al vencer. ¿Necesitás algo más?',
        };
      return undefined;
    }

    const resolved =
      this.resolveChoice(input, text) ?? this.answerWhich(input, text);
    if (resolved) return resolved;

    // While changing a booking, a chosen time is its new time, not a new one.
    if (booking.offer && !booking.change?.manageable.length) {
      const [only, ...others] = booking.offered;
      const slot =
        only &&
        others.length === 0 &&
        classifyExplicitConsent(text, 'confirmHoldWithoutDeposit') ===
          'affirmative'
          ? only
          : namedOffer(
              text,
              booking.offered,
              business.timezone,
              input.directory?.professionals ?? [],
            );
      if (slot)
        return this.recorded(
          'reservar',
          propose({ name: 'createHold', arguments: { slot } }),
        );
    }
    return undefined;
  }

  private selected(input: ModelInput): ChangeSelection {
    const change = input.booking.change;
    return (
      this.selection ?? {
        kind: change?.kind ?? null,
        listed: change?.listed ?? [],
        origin: change?.origin ?? null,
      }
    );
  }

  /** The answer to which appointment, or its new time given before that. */
  private answerWhich(input: ModelInput, text: string): ModelTurn | undefined {
    const state = this.selected(input);
    const { kind, listed } = state;
    if (!kind || state.origin || listed.length === 0) return undefined;
    const { timezone } = input.business!;
    const picked = identifyBooking(
      originPart(text, kind),
      listed,
      lastAssistantText(input.history),
      input.business!,
    );
    if (!picked)
      return namesDestination(text)
        ? {
            kind: 'reply',
            text: askWhich(kind, listed, timezone, WHICH_ONE),
            changing: state,
          }
        : undefined;
    this.selection = { kind, listed, origin: picked.id };
    if (kind === 'CANCEL') return this.cancellation(picked, 0);
    // With a new time already said, the model searches it.
    return input.history
      .slice(-6)
      .some(
        (message) =>
          message.author === 'CUSTOMER' && namesDestination(message.text ?? ''),
      )
      ? undefined
      : { kind: 'reply', text: askNewTime(picked, timezone) };
  }

  private cancellation(item: ListedBooking, step: number): ModelTurn {
    return this.recorded(
      'cancelar_turno',
      propose({
        name: 'prepareCustomerAction',
        arguments: { action: { kind: 'CANCEL', bookingId: item.id } },
      }),
      step,
    );
  }

  /**
   * A reschedule keeps the service of the appointment being moved, and "same
   * time" is its local time. Null when another service was asked for.
   */
  private keepingOrigin(
    args: Args<'buscar_horarios'>,
    input: ModelInput,
  ): Args<'buscar_horarios'> | null {
    const { kind, origin, listed } = this.selected(input);
    const item = listed.find(({ id }) => id === origin);
    const text = currentCustomerText(input.history);
    if (kind !== 'RESCHEDULE' || !item || NEW_BOOKING.test(plain(text)))
      return args;
    const said = ` ${plain(text)} `;
    const [named] = (input.directory?.services ?? [])
      .filter(({ name }) => said.includes(` ${plain(name)} `))
      .sort((a, b) => b.name.length - a.name.length);
    if (named && named.name !== item.serviceName) return null;
    return {
      ...args,
      servicio: item.serviceName,
      ...(asksSameTime(text)
        ? {
            hora: toLocalMoment(item.startAt, input.business!.timezone).time,
            franja: undefined,
          }
        : {}),
    };
  }

  /** The answer to a service or professional this dialogue asked about. */
  private resolveChoice(
    input: ModelInput,
    text: string,
  ): ModelTurn | undefined {
    const { choice } = input.booking;
    if (!choice || !input.directory) return undefined;
    const all =
      choice.kind === 'service'
        ? input.directory.services
        : input.directory.professionals;
    const options = choice.ids.flatMap(
      (id) => all.find((item) => item.id === id) ?? [],
    );
    // Only as an answer to our own question.
    const asked = lastAssistantText(input.history);
    if (!options.every(({ name }) => asked.includes(name))) return undefined;
    const picked = pickChoice(text, options, all);
    if (!picked) return undefined;
    const { search } = choice;
    const serviceId = choice.kind === 'service' ? picked.id : search.serviceId!;
    const resourceId =
      choice.kind === 'service' ? search.resourceId : picked.id;
    const seen = this.offeredAt(input, serviceId, search).filter(
      ({ resource }) =>
        resource.mode === 'SPECIFIC' && resource.resourceId === resourceId,
    );
    if (
      choice.kind === 'professional' &&
      search.time &&
      seen.length === 1 &&
      !input.booking.change?.manageable.length
    )
      return this.recorded(
        'reservar',
        propose({ name: 'createHold', arguments: { slot: seen[0]! } }),
      );
    this.clarified = true;
    this.steps[0] = {
      name: 'buscar_horarios',
      args: {
        servicio: input.directory.services.find(({ id }) => id === serviceId)
          ?.name,
        desde: search.from,
        hasta: search.to,
      },
      preference: { part: search.part, time: search.time },
    };
    return propose({
      name: 'findFreeSlots',
      arguments: {
        serviceId,
        resource: resourceId
          ? { mode: 'SPECIFIC', resourceId }
          : { mode: 'ANY' },
        from: search.from,
        to: search.to,
      },
    });
  }

  /** The clarified search ran: the backend lists it, no model needed. */
  private afterClarified(input: ModelInput): ModelTurn | undefined {
    if (
      !this.clarified ||
      input.toolOutcome?.kind !== 'ok' ||
      input.toolOutcome.tool !== 'findFreeSlots'
    )
      return undefined;
    const offer = this.found
      .slice(0, MAX_OFFER)
      .map(({ selection }) => selection);
    return { kind: 'reply', ...(offer.length ? { offer } : {}) };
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

  /** The listing asked for by `decided`: resolve which booking it is. */
  private afterListing(input: ModelInput): ModelTurn | undefined {
    const wanted = this.changing;
    if (
      !wanted ||
      input.toolOutcome?.kind !== 'ok' ||
      input.toolOutcome.tool !== 'listOwnBookings' ||
      !this.bookings
    )
      return undefined;
    // The backend words an empty list.
    if (this.bookings.length === 0) return { kind: 'reply' };
    const { kind } = wanted;
    const { timezone } = input.business!;
    const all = listedBookings(this.bookings);
    const { matches } = matchingBookings(
      originPart(wanted.text, kind),
      all,
      input.business!,
    );
    const listed = matches.length > 0 ? matches : all;
    const only = matches.length === 1 ? matches[0] : undefined;
    this.selection = { kind, listed, origin: only?.id ?? null };
    if (only) {
      if (kind === 'CANCEL') return this.cancellation(only, input.toolCalls);
      // The request already says the new time: the model searches it.
      return namesDestination(wanted.text)
        ? undefined
        : { kind: 'reply', text: askNewTime(only, timezone) };
    }
    return {
      kind: 'reply',
      text: askWhich(
        kind,
        listed,
        timezone,
        matches.length > 0
          ? 'Tenés estos turnos:'
          : 'Ese día no tenés turnos. Tenés estos:',
      ),
    };
  }

  /** Keeps the run transcript whole for any later model step. */
  private recorded(name: string, turn: ModelTurn, step = 0): ModelTurn {
    if (turn.kind === 'proposal')
      this.steps[step] = { name, args: {}, preference: {} };
    return turn;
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
      shown = { ...picked, first: this.found.length + 1 };
      this.found.push(...picked.slots);
    }
    if (outcome.kind === 'ok' && outcome.tool === 'listOwnBookings')
      this.bookings = outcome.value.items.slice(0, MAX_OFFER);
    step.result = renderResult(input, outcome, shown);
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
    return rejectReply(
      text,
      messages
        .slice(1)
        .map(({ text: content }) => content)
        .join('\n'),
      this.found.length > 0 || input.booking.offered.length > 0,
    );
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
      this.found.length > 0;
    if (searched) return this.offerMentioned(text, input, messages);
    if (this.rejection(text, input, messages))
      throw new ModelTransientFailure('malformed_output', {
        fallback: { kind: 'reply', ...extra },
      });
    return { kind: 'reply', text, ...extra };
  }

  private offer(
    slots: readonly FoundSlot[],
    intro: string | null | undefined,
    input: ModelInput,
    messages: readonly BaseMessage[],
  ): ModelTurn {
    const text = plainText(intro ?? '');
    const usable =
      text && !HAS_TIME.test(text) && !this.rejection(text, input, messages);
    return {
      kind: 'reply',
      offer: slots.slice(0, MAX_OFFER).map(({ selection }) => selection),
      ...(usable ? { text } : {}),
    };
  }

  /** The model listed times itself: offer those, so they can be chosen. */
  private offerMentioned(
    text: string,
    input: ModelInput,
    messages: readonly BaseMessage[],
  ): ModelTurn {
    const { timezone } = input.business!;
    const mentioned = this.found.filter(({ selection }) => {
      const { time } = toLocalMoment(selection.startAt, timezone);
      return text.includes(time) || text.includes(time.replace(/^0/, ''));
    });
    return this.offer(
      mentioned.length > 0 ? mentioned : this.found,
      text,
      input,
      messages,
    );
  }

  private slot(number: number, input: ModelInput): SlotSelection | undefined {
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
        const slots = [...new Set(opciones)].flatMap(
          (number) => this.found[number - FOUND_NUMBER_BASE - 1] ?? [],
        );
        return slots.length > 0
          ? this.offer(slots, mensaje, input, messages)
          : unresolved('findFreeSlots', 'option_not_offered');
      }
      case 'reservar':
        return this.reserve(data as Args<'reservar'>, input, messages);
      // The model's `turno` is ignored: only the customer says which one.
      case 'cancelar_turno':
        return this.change(input, 'CANCEL', () => ({ kind: 'CANCEL' }));
      case 'reprogramar_turno': {
        const { opcion } = data as Args<'reprogramar_turno'>;
        const slot = this.slot(opcion, input);
        return this.change(input, 'RESCHEDULE', () =>
          slot ? { kind: 'RESCHEDULE', slot } : undefined,
        );
      }
      case 'confirmar':
        // A yes that names another time is not a yes to the pending one.
        return input.booking.change?.pending?.action.kind === 'RESCHEDULE' &&
          namesDestination(currentCustomerText(input.history))
          ? unresolved('prepareCustomerAction', 'option_not_offered')
          : this.confirm(input);
      case 'descartar': {
        const { mensaje } = data as Args<'descartar'>;
        return this.reply(
          mensaje || 'Listo, lo dejamos así. ¿Te ayudo con algo más?',
          input,
          messages,
          { discardPending: true },
        );
      }
      case 'derivar': {
        const cause = HANDOFF_REASONS[(data as Args<'derivar'>).motivo];
        return cause !== 'human_requested' || this.wantsPerson(input.history)
          ? { kind: 'handoff', cause }
          : {
              kind: 'reply',
              text: `Perdón si te confundí. Sigamos: ${
                input.booking.offered.length
                  ? '¿cuál de los horarios que te mostré te queda mejor?'
                  : '¿qué turno necesitás?'
              } Si preferís hablar con alguien del equipo, pedimelo.`,
            };
      }
    }
  }

  /** Explicitly, or by accepting our own offer of one. */
  private wantsPerson(history: readonly ModelHistoryMessage[]): boolean {
    const text = currentCustomerText(history);
    return (
      asksForPerson(text) ||
      (OFFERS_PERSON.test(lastAssistantText(history)) &&
        classifyExplicitConsent(text) === 'affirmative')
    );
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
    const service = matchName(servicio, services);
    if (!service) {
      const candidates = serviceCandidates(servicio, services);
      return candidates.length > 1
        ? {
            kind: 'reply',
            text: askService(candidates),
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
    messages: readonly BaseMessage[],
  ): ModelTurn {
    const slot = this.slot(opcion, input);
    if (!slot)
      return input.booking.offered.length === 0 && input.booking.hold
        ? this.confirm(input)
        : unresolved('createHold', 'option_not_offered');
    const offered = input.booking.offered.some(
      (item) => slotKey(item) === slotKey(slot),
    );
    // The customer has not seen a slot found in this very run.
    if (!offered)
      return this.offer(
        this.found.filter(({ selection }) => selection === slot),
        null,
        input,
        messages,
      );
    return propose({
      name: 'createHold',
      arguments: { slot, ...(para ? { attendeeName: para } : {}) },
    });
  }

  private change(
    input: ModelInput,
    kind: 'CANCEL' | 'RESCHEDULE',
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
    const said = originPart(currentCustomerText(input.history), kind);
    // Once settled, only words about an appointment can move the choice.
    const named =
      state.origin && !refersToBooking(said)
        ? undefined
        : identifyBooking(
            said,
            listed,
            lastAssistantText(input.history),
            input.business!,
          );
    const bookingId =
      named?.id ??
      state.origin ??
      (listed.length === 1 ? listed[0]!.id : undefined);
    if (!bookingId) {
      this.selection = { kind, listed, origin: null };
      return {
        kind: 'reply',
        text: askWhich(kind, listed, input.business!.timezone, WHICH_ONE),
      };
    }
    this.selection = { kind, listed, origin: bookingId };
    const wanted = action();
    if (!wanted)
      return unresolved('prepareCustomerAction', 'option_not_offered');
    return propose({
      name: 'prepareCustomerAction',
      arguments: { action: { ...wanted, bookingId } as CustomerAction },
    });
  }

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
    if (booking.hold)
      return propose({
        name: 'confirmHoldWithoutDeposit',
        arguments: {
          bookingId: booking.hold.bookingId,
          confirmationId: booking.hold.confirmationId,
        },
      });
    const [only, ...others] = booking.offered;
    if (only && others.length === 0)
      return propose({ name: 'createHold', arguments: { slot: only } });
    const singled = this.singledOut(input);
    return singled
      ? propose({ name: 'createHold', arguments: { slot: singled } })
      : unresolved('confirmHoldWithoutDeposit', 'nothing_to_confirm');
  }

  /** The one offered slot whose time the last assistant turn clearly named. */
  private singledOut({ booking, history, business }: ModelInput) {
    const last = history.findLast(({ author }) => author !== 'CUSTOMER')?.text;
    if (!last || !business || booking.offered.length < 2) return undefined;
    const matches = booking.offered.filter((slot) => {
      const { time } = toLocalMoment(slot.startAt, business.timezone);
      return (
        last.includes(time) ||
        new RegExp(`\\b${time.replace(/^0/, '')}(?!\\d)`).test(last)
      );
    });
    return matches.length === 1 ? matches[0] : undefined;
  }
}
