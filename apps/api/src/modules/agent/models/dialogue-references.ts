// Resolves what the customer named against authorized data. Nothing here
// guesses: an ambiguous or unknown name stays unresolved.

import { addDays, dayLabel, toLocalMoment } from '../runtime/local-time.js';
import type { SlotSelection } from '../tools/contracts.js';

/** Found slots are numbered apart from the options already offered (1 to 5). */
export const FOUND_NUMBER_BASE = 100;
const MAX_SHOWN_SLOTS = 15;

export interface FoundSlot {
  readonly selection: SlotSelection;
  readonly price: string;
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(
      (word) => word && !['de', 'con', 'el', 'la', 'un', 'una'].includes(word),
    );

/**
 * Accents and case aside, an exact name. `partial` also accepts the one name
 * sharing all its words (a professional's first name); services never use it,
 * since a loose word ("reunión") must not pick one of them.
 */
export function matchName<T extends { readonly name: string }>(
  wanted: string,
  options: readonly T[],
  { partial = true }: { readonly partial?: boolean } = {},
): T | undefined {
  const words = normalize(wanted);
  if (words.length === 0) return undefined;
  const key = words.join(' ');
  const exact = options.filter(({ name }) => normalize(name).join(' ') === key);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  if (!partial) return undefined;
  const within = (part: readonly string[], whole: readonly string[]) =>
    part.length > 0 && part.every((word) => whole.includes(word));
  const close = options.filter(({ name }) => {
    const own = normalize(name);
    return within(words, own) || within(own, words);
  });
  return close.length === 1 ? close[0] : undefined;
}

/** Local days the owner accepts in one availability query. */
const MAX_SEARCH_DAYS = 14;

export function searchRange(
  today: string,
  from: string,
  to: string | null | undefined,
): { from: string; to: string } {
  const start = from < today ? today : from;
  const last = addDays(start, MAX_SEARCH_DAYS - 1);
  const end = !to || to < start ? start : to;
  return { from: start, to: end > last ? last : end };
}

export interface SlotPreference {
  readonly part?: 'mañana' | 'tarde' | 'noche' | null;
  readonly time?: string | null;
}

const minutes = (time: string) => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
};
const partOf = (time: string) =>
  time < '13:00' ? 'mañana' : time < '19:00' ? 'tarde' : 'noche';

const evenly = <T>(items: readonly T[], count: number): T[] =>
  items.length <= count
    ? [...items]
    : Array.from(
        { length: count },
        (_, index) =>
          items[
            Math.round((index * (items.length - 1)) / Math.max(1, count - 1))
          ]!,
      );

/**
 * A readable subset, nearest first on a miss. `exact` tells whether the preference was
 * met; otherwise these are the nearest alternatives.
 */
export function pickSlots(
  slots: readonly FoundSlot[],
  preference: SlotPreference,
  timezone: string,
): { exact: boolean; slots: FoundSlot[] } {
  const seen = new Set<string>();
  // One professional per time is enough to offer it.
  const unique = slots
    .filter(({ selection }) =>
      seen.has(selection.startAt) ? false : seen.add(selection.startAt),
    )
    .map((slot) => ({
      slot,
      local: toLocalMoment(slot.selection.startAt, timezone),
    }));
  const { part, time } = preference;
  const wanted = unique.filter(
    ({ local }) =>
      (!time || local.time === time) && (!part || partOf(local.time) === part),
  );
  const exact = wanted.length > 0;
  const pool = exact ? wanted : unique;
  if (!exact && (time || part)) {
    const target = minutes(
      time ?? { mañana: '10:00', tarde: '16:00', noche: '20:00' }[part!],
    );
    const nearest = [...unique]
      .sort(
        (a, b) =>
          Math.abs(minutes(a.local.time) - target) -
          Math.abs(minutes(b.local.time) - target),
      )
      .slice(0, MAX_SHOWN_SLOTS);
    return { exact, slots: nearest.map(({ slot }) => slot) };
  }
  const days = new Map<string, typeof pool>();
  for (const entry of pool)
    days.set(entry.local.date, [...(days.get(entry.local.date) ?? []), entry]);
  const perDay = Math.max(1, Math.floor(MAX_SHOWN_SLOTS / days.size));
  const shown = [...days.values()].flatMap((day) =>
    evenly(
      day.sort((a, b) => a.local.time.localeCompare(b.local.time)),
      perDay,
    ),
  );
  return {
    exact,
    slots: shown
      .map(({ slot }) => slot)
      .sort((a, b) => a.selection.startAt.localeCompare(b.selection.startAt))
      .slice(0, MAX_SHOWN_SLOTS),
  };
}

/** The coming days by name: small models miscount weekdays. */
export function upcomingDays(today: string): string {
  return Array.from({ length: 8 }, (_, offset) => {
    const date = addDays(today, offset);
    return `${dayLabel(date)} = ${date}`;
  }).join('; ');
}
