// Which appointment the customer means. Only their words, or their yes to the
// one our last message named, settle it: a number chosen by the model never does.

import type {
  ChangeSelection,
  ListedBooking,
} from '../runtime/booking-change-dialogue.js';
import { addDays, toLocalMoment } from '../runtime/local-time.js';
import { ORDINALS, plain } from './dialogue-intents.js';

export interface LocalClock {
  readonly timezone: string;
  readonly localDate: string;
}

const WEEKDAYS = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/;
const HOURS = 'una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce';

/** Where a message stops naming the appointment and starts naming its new time. */
const DESTINATION = new RegExp(
  `\\b(?:para|al|pasa(?:lo|rlo|me)? a|mism[oa] (?:horario|hora))\\b|(?<!\\bde )\\ba las? (?:\\d|(?:${HOURS})\\b)`,
);

export const namesDestination = (text: string) => DESTINATION.test(plain(text));

export const asksSameTime = (text: string) =>
  /\bmism[oa] (?:horario|hora)\b/.test(plain(text));

/** A cancellation has no new time, so all of it describes the appointment. */
export function originPart(
  text: string,
  kind: ChangeSelection['kind'],
): string {
  const said = plain(text);
  if (kind === 'CANCEL') return said;
  const cut = DESTINATION.exec(said);
  return cut ? said.slice(0, cut.index).trim() : said;
}

/** "el del 17", "la segunda": names an appointment, not a new date. */
export const refersToBooking = (text: string) =>
  new RegExp(
    `\\b(?:del|de el|de la|de las)\\b|\\b(?:${ORDINALS.join('|')}|ultim)[oa]?\\b`,
  ).test(text);

export function describeBooking(
  { serviceName, resourceName, startAt }: ListedBooking,
  timezone: string,
): string {
  const { day, time } = toLocalMoment(startAt, timezone);
  return `${serviceName} con ${resourceName}, ${day} a las ${time}`;
}

const words = (name: string) =>
  plain(name)
    .split(' ')
    .filter((word) => word.length >= 4);

/** Items sharing the most words of `name` with the text, if any does. */
function byName(
  said: string,
  listed: readonly ListedBooking[],
  name: (item: ListedBooking) => string,
): readonly ListedBooking[] | null {
  const spoken = new Set(said.split(' '));
  const scores = listed.map(
    (item) => words(name(item)).filter((word) => spoken.has(word)).length,
  );
  const best = Math.max(0, ...scores);
  return best ? listed.filter((_, index) => scores[index] === best) : null;
}

/**
 * The listed appointments that fit what the text says about one. `criteria` is
 * false when it says nothing that tells appointments apart.
 */
export function matchingBookings(
  text: string,
  listed: readonly ListedBooking[],
  { timezone, localDate }: LocalClock,
): { criteria: boolean; matches: readonly ListedBooking[] } {
  const said = plain(text);
  const ordinal = ORDINALS.findIndex((stem) =>
    new RegExp(`\\b${stem}[oa]?\\b`).test(said),
  );
  const numbered = /(?:^|\b(?:el|la|opcion|numero) )([1-5])(?![\d/:.])/.exec(
    said,
  )?.[1];
  const position = /\bultim[oa]\b/.test(said)
    ? listed.length - 1
    : ordinal >= 0
      ? ordinal
      : numbered && Number(numbered) <= listed.length
        ? Number(numbered) - 1
        : null;
  if (position !== null) {
    const item = listed[position];
    return { criteria: true, matches: item ? [item] : [] };
  }

  const filters: ((item: ListedBooking) => boolean)[] = [];
  const local = (item: ListedBooking) => toLocalMoment(item.startAt, timezone);
  const date =
    /\b(\d{1,2})\/(\d{1,2})\b|\b(?:del|de el|el|dia) (\d{1,2})(?![\d:.])/.exec(
      said,
    );
  if (date) {
    const day = Number(date[1] ?? date[3]);
    filters.push((item) => {
      const [, month, dayOfMonth] = local(item).date.split('-').map(Number);
      return dayOfMonth === day && (!date[2] || month === Number(date[2]));
    });
  }
  const time =
    /\b(?:de |a )?las? (\d{1,2})(?:[:.](\d{2}))?|\b(\d{1,2})[:.](\d{2})\b/.exec(
      said,
    );
  if (time) {
    const hour = Number(time[1] ?? time[3]);
    const minute = time[2] ?? time[4] ?? '00';
    const wanted = [hour, hour + 12].map(
      (value) => `${String(value).padStart(2, '0')}:${minute}`,
    );
    filters.push((item) => wanted.includes(local(item).time));
  }
  const weekday = WEEKDAYS.exec(said)?.[1];
  if (weekday)
    filters.push((item) => plain(local(item).day).startsWith(weekday));
  const relative = /\bhoy\b/.test(said)
    ? localDate
    : /(?<!de la )\bmanana\b/.test(said)
      ? addDays(localDate, 1)
      : null;
  if (relative) filters.push((item) => local(item).date === relative);

  let matches: readonly ListedBooking[] = listed.filter((item) =>
    filters.every((fits) => fits(item)),
  );
  let criteria = filters.length > 0;
  for (const name of [
    (item: ListedBooking) => item.serviceName,
    (item: ListedBooking) => item.resourceName,
  ]) {
    const named = byName(said, matches, name);
    if (!named) continue;
    criteria = true;
    matches = named;
  }
  return { criteria, matches };
}

/** The single appointment the answer points at, if exactly one. */
export function identifyBooking(
  text: string,
  listed: readonly ListedBooking[],
  lastAssistant: string,
  clock: LocalClock,
): ListedBooking | undefined {
  const { criteria, matches } = matchingBookings(text, listed, clock);
  if (criteria) return matches.length === 1 ? matches[0] : undefined;
  if (!/\b(?:es[ea]|est[ea]|si|sisi|dale)\b/.test(plain(text)))
    return undefined;
  if (listed.length === 1) return listed[0];
  // "¿ese?": only when our question named one of them.
  const timed = /\d{1,2}:\d{2}/.test(lastAssistant);
  const asked = listed.filter((item) => {
    const { day, time } = toLocalMoment(item.startAt, clock.timezone);
    return (
      lastAssistant.includes(day.split(' ')[1]!) &&
      (!timed || lastAssistant.includes(time))
    );
  });
  return asked.length === 1 ? asked[0] : undefined;
}

export function askWhich(
  kind: ChangeSelection['kind'],
  listed: readonly ListedBooking[],
  timezone: string,
  intro = 'Tenés estos turnos:',
): string {
  const question =
    kind === 'CANCEL'
      ? '¿Cuál querés cancelar?'
      : kind === 'RESCHEDULE'
        ? '¿Cuál querés cambiar, y para cuándo?'
        : '¿Cuál de estos es?';
  return [
    intro,
    ...listed.map(
      (item, index) => `${index + 1}. ${describeBooking(item, timezone)}`,
    ),
    question,
  ].join('\n');
}

export const askNewTime = (item: ListedBooking, timezone: string) =>
  `¿Para qué día y a qué hora querés mover tu turno de ${describeBooking(item, timezone)}?`;
