// Closed readings of what the customer just wrote, so common turns do not
// depend on the model. Anything not fully understood is left to it. The text is
// untrusted data: it only selects among references the backend already holds,
// and the graph still verifies evidence before any command.

import type { ModelHistoryMessage } from '../runtime/history-budget.js';
import { addDays, toLocalMoment } from '../runtime/local-time.js';
import type { SlotSelection } from '../tools/contracts.js';

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[¿?¡!,;()]|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** What the customer wrote since anyone last answered. */
export function currentCustomerText(
  history: readonly ModelHistoryMessage[],
): string {
  const answered = history.findLastIndex(({ author }) => author !== 'CUSTOMER');
  return history
    .slice(answered + 1)
    .map(({ text }) => text ?? '')
    .join(' ')
    .trim();
}

export function lastAssistantText(
  history: readonly ModelHistoryMessage[],
): string {
  return history.findLast(({ author }) => author !== 'CUSTOMER')?.text ?? '';
}

const NUMBER_WORDS = [
  'una',
  'dos',
  'tres',
  'cuatro',
  'cinco',
  'seis',
  'siete',
  'ocho',
  'nueve',
  'diez',
  'once',
  'doce',
];
const ORDINALS = ['primer', 'segund', 'tercer', 'cuart', 'quint'];
const WEEKDAY = '(lunes|martes|miercoles|jueves|viernes|sabado|domingo)';

/** Words that ask for the booking without naming which one. */
const NOISE =
  /\b(?:por favor|porfavor|porfa|gracias|si|sisi|dale|ok|oka|bueno|listo|che|quiero|quisiera|confirmame|confirmamelo|confirma|confirmalo|confirmo|reservame|reservalo|reserva|agendame|agendalo|guardame|guardamelo|anotame|me|lo|turno|horario)\b/g;

const TIME = `(?:(?:la|el) de )?(?:a )?(?:la|las) (\\d{1,2}|${NUMBER_WORDS.join('|')})(?:[:.](\\d{2}))?(?: ?hs?)?(?: (y media|y cuarto|menos cuarto))?(?: de la (manana|tarde))?`;
const OPTION = `(?:(?:la|el) )?(?:opcion|numero) (\\d)|(?:la|el) (\\d|(?:${ORDINALS.join('|')})[oa]?|ultim[oa])`;
const SELECTION = new RegExp(
  `^(?:(?:para )?el ${WEEKDAY} )?(?:${TIME}|${OPTION})(?: (?:del |el )?${WEEKDAY})?$`,
);

/**
 * The one offered slot the message names by time or position, if the message
 * says nothing else than that and, maybe, that it wants it.
 */
export function namedOffer(
  text: string,
  offered: readonly SlotSelection[],
  timezone: string,
): SlotSelection | undefined {
  if (text.includes('?')) return undefined;
  const rest = plain(text).replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
  const match = SELECTION.exec(rest);
  if (!match) return undefined;
  const [, before, hour, minute, fraction, part, numbered, option, after] =
    match;
  const weekday = before ?? after;
  const onDay = (slot: SlotSelection) =>
    !weekday ||
    plain(toLocalMoment(slot.startAt, timezone).day).startsWith(weekday);

  if (!hour) {
    const word = numbered ?? option!;
    const index = word.startsWith('ultim')
      ? offered.length - 1
      : /^\d$/.test(word)
        ? Number(word) - 1
        : ORDINALS.findIndex((stem) => word.startsWith(stem));
    const slot = offered[index];
    return slot && onDay(slot) ? slot : undefined;
  }

  const spoken = /^\d+$/.test(hour)
    ? Number(hour)
    : NUMBER_WORDS.indexOf(hour) + 1;
  const offset =
    fraction === 'y media'
      ? 30
      : fraction === 'y cuarto'
        ? 15
        : fraction === 'menos cuarto'
          ? -15
          : Number(minute ?? 0);
  const hours =
    part === 'manana' || spoken >= 12
      ? [spoken]
      : part === 'tarde'
        ? [spoken + 12]
        : [spoken, spoken + 12];
  const wanted = new Set(
    hours.map((value) => {
      const total = value * 60 + offset;
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    }),
  );
  const matches = offered.filter(
    (slot) =>
      onDay(slot) && wanted.has(toLocalMoment(slot.startAt, timezone).time),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export interface ChangeRequest {
  readonly kind: 'CANCEL' | 'RESCHEDULE';
  /** Which appointment: a weekday, `hoy` or `manana`. */
  readonly day: string | null;
}

// A new date or time makes the message longer than this and goes to the model.
const CHANGE = new RegExp(
  `^(?:hola )?(?:che )?(?:(?:quiero|quisiera|necesito|me gustaria|puedo|podes|podria) )?(cancelar|cancelame|anular|anulame|reprogramar|reprogramame|cambiar|cambiame|mover|moveme) (?:mi|el) turno(?: (?:del|de el|de) (?:${WEEKDAY}|(hoy|manana)))?(?: (?:por favor|porfavor|porfa|gracias))*$`,
);

export function changeRequest(text: string): ChangeRequest | null {
  const match = CHANGE.exec(plain(text));
  if (!match) return null;
  const [, verb, weekday, relative] = match;
  return {
    kind: /^(cancel|anul)/.test(verb!) ? 'CANCEL' : 'RESCHEDULE',
    day: weekday ?? relative ?? null,
  };
}

export function isOnRequestedDay(
  startAt: string,
  day: string | null,
  today: string,
  timezone: string,
): boolean {
  if (!day) return true;
  const moment = toLocalMoment(startAt, timezone);
  if (day === 'hoy') return moment.date === today;
  if (day === 'manana') return moment.date === addDays(today, 1);
  return plain(moment.day).startsWith(day);
}
