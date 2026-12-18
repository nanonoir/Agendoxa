// Checks free model wording against the facts the backend verified (DA-05).
// Style is the model's; days, times, prices, durations, names and results are
// not. Nothing here interprets the customer: it only reads what we would send.

import { addDays, dayLabel } from '../runtime/local-time.js';
import { claimsResult, unsafeWording } from './reply-guard.js';

export interface WordingFacts {
  /** Local `YYYY-MM-DD` of the business, for "hoy" and "mañana". */
  readonly today: string;
  /** `HH:MM` the text may mention. */
  readonly times: readonly string[];
  /** `HH:MM` the text must mention. */
  readonly requiredTimes?: readonly string[];
  /** Local `YYYY-MM-DD` the text may name, by date, weekday or relative day. */
  readonly dates: readonly string[];
  /** Local dates the text must refer to, in any of those forms. */
  readonly requiredDates?: readonly string[];
  /** Every professional name the business has. */
  readonly knownNames: readonly string[];
  /** The ones this message is about. */
  readonly names: readonly string[];
  readonly requiredNames?: readonly string[];
  /** Plain amounts (`1500`) the text may state. `0` allows "sin costo". */
  readonly amounts: readonly string[];
  readonly requiredAmount?: string;
  /** Durations in minutes the text may state. */
  readonly minutes?: readonly number[];
  /** Each entry: one of these durations must be stated (policies, length). */
  readonly requiredMinutes?: readonly (readonly number[])[];
  /** Backend wording that must reach the customer unchanged. */
  readonly verbatim?: readonly string[];
  /** Names (services, options) that must appear, in any case or accents. */
  readonly mentions?: readonly string[];
  readonly question?: boolean;
  /** Result verbs the text may report as done; none by default. */
  readonly results?: readonly ('confirm' | 'cancel' | 'reschedule')[];
}

export type WordingRejection =
  | 'unsafe'
  | 'invented_time'
  | 'missing_time'
  | 'invented_date'
  | 'missing_date'
  | 'invented_name'
  | 'missing_name'
  | 'invented_price'
  | 'missing_price'
  | 'invented_duration'
  | 'missing_duration'
  | 'missing_text'
  | 'missing_question'
  | 'false_result';

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const pad = (hour: number, minute: number) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

const WORD_NUMBERS: Record<string, number> = {
  una: 1,
  un: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
};

/**
 * Clock times as possible readings: "a las 5" may be 05:00 or 17:00. Each
 * mention yields every reading; one allowed reading is enough.
 */
export function mentionedTimes(text: string): string[][] {
  const plain = fold(text);
  const found: { at: number; readings: string[] }[] = [];
  const add = (at: number, hour: number, minute: number, part?: string) => {
    if (hour > 24 || minute > 59) return;
    const readings = new Set<string>();
    if (part === 'tarde' || part === 'noche') {
      readings.add(pad(hour < 12 ? hour + 12 : hour, minute));
    } else {
      readings.add(pad(hour, minute));
      if (!part && hour >= 1 && hour <= 11)
        readings.add(pad(hour + 12, minute));
    }
    found.push({ at, readings: [...readings] });
  };
  const PART = String.raw`(?:\s+de\s+la\s+(manana|tarde|noche))?`;
  // 10:30, 9.45, 10:00 hs
  for (const match of plain.matchAll(
    new RegExp(String.raw`\b([01]?\d|2[0-4])[:.]([0-5]\d)\b${PART}`, 'g'),
  ))
    add(match.index, Number(match[1]), Number(match[2]), match[3]);
  // a las 10, hasta las 13 hs, a la 1, a las diez y media
  for (const match of plain.matchAll(
    new RegExp(
      String.raw`\b(?:a|hasta|desde|para|entre|de|tipo|despues de|antes de|y|o)\s+las?\s+(\d{1,2}|${Object.keys(WORD_NUMBERS).join('|')})(?!\d|[:.,/]\d)(?:\s*(?:hs?\.?|horas?))?(?:\s+y\s+(media|cuarto))?${PART}`,
      'g',
    ),
  )) {
    const raw = match[1]!;
    const hour = /\d/.test(raw) ? Number(raw) : WORD_NUMBERS[raw]!;
    add(
      match.index,
      hour,
      match[2] === 'media' ? 30 : match[2] === 'cuarto' ? 15 : 0,
      match[3],
    );
  }
  // 17hs, 17 h
  for (const match of plain.matchAll(/(?<![\d:.])\b(\d{1,2})\s*hs?\b/g))
    add(match.index, Number(match[1]), 0);
  // de 9 a 13
  for (const match of plain.matchAll(/\bde\s+(\d{1,2})\s+a\s+(\d{1,2})\b/g)) {
    add(match.index, Number(match[1]), 0);
    add(match.index + match[0].length - 1, Number(match[2]), 0);
  }
  // A colon time is also matched by "a las 10:30"; keep one reading per spot.
  const seen = new Map<string, string[]>();
  for (const { readings } of found.sort((a, b) => a.at - b.at))
    seen.set(readings.join('|'), readings);
  return [...seen.values()];
}

const weekdayOf = (date: string) => fold(dayLabel(date).split(' ')[0] ?? '');

const dayMonth = (date: string) =>
  `${Number(date.slice(8, 10))}/${Number(date.slice(5, 7))}`;

/** Specific days the text names; plural weekdays are general hours. */
function mentionedDays(
  text: string,
  today: string,
): { dates: Set<string>; weekdays: Set<string> } {
  const plain = fold(text);
  const dates = new Set<string>();
  const weekdays = new Set<string>();
  for (const match of plain.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g))
    dates.add(`${Number(match[1])}/${Number(match[2])}`);
  for (const match of plain.matchAll(
    /\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)(s?)\b/g,
  )) {
    const general =
      match[2] === 's' || /\blos\s+$/.test(plain.slice(0, match.index));
    if (!general) weekdays.add(match[1]!);
  }
  if (/\bhoy\b/.test(plain)) dates.add(dayMonth(today));
  if (/\bpasado\s+manana\b/.test(plain)) dates.add(dayMonth(addDays(today, 2)));
  // "mañana" as a day, not "la mañana" or "de mañana".
  for (const match of plain.matchAll(/(^|[^a-z])manana\b/g)) {
    const before = plain.slice(0, match.index + match[1]!.length);
    if (!/\b(?:la|de|por|esta|una|toda|pasado)\s+$/.test(before))
      dates.add(dayMonth(addDays(today, 1)));
  }
  return { dates, weekdays };
}

const amountOf = (raw: string) =>
  raw.replace(/[.,]\d{2}$/, '').replace(/\D/g, '') || '0';

function mentionedMinutes(text: string): number[] {
  const plain = fold(text);
  const found: number[] = [];
  for (const match of plain.matchAll(/\b(\d{1,4})\s*(?:min|minutos)\b/g))
    found.push(Number(match[1]));
  for (const match of plain.matchAll(
    new RegExp(
      String.raw`(^|[^a-z])(\d{1,3}|${Object.keys(WORD_NUMBERS).join('|')})\s+horas?\b`,
      'g',
    ),
  )) {
    const before = plain.slice(0, match.index + match[1]!.length);
    if (/\blas?\s+$/.test(before)) continue; // "a las 10 horas" is a time
    const raw = match[2]!;
    found.push((/\d/.test(raw) ? Number(raw) : WORD_NUMBERS[raw]!) * 60);
  }
  if (/\bmedia hora\b/.test(plain)) found.push(30);
  if (/\buna hora y media\b/.test(plain)) found.push(90);
  return found;
}

const FREE =
  /\b(?:gratis|sin costo|sin cargo|no tiene costo|no cuesta nada|bonificad[oa])\b/;

/** Null when the wording may be sent; otherwise why it may not. */
export function checkWording(
  text: string,
  facts: WordingFacts,
): WordingRejection | null {
  const reply = text.trim();
  if (unsafeWording(reply)) return 'unsafe';
  const plain = fold(reply);

  const allowedTimes = new Set(facts.times);
  const said = mentionedTimes(reply);
  if (said.some((readings) => !readings.some((time) => allowedTimes.has(time))))
    return 'invented_time';
  for (const time of facts.requiredTimes ?? [])
    if (!said.some((readings) => readings.includes(time)))
      return 'missing_time';

  const days = mentionedDays(reply, facts.today);
  const allowedDayMonths = new Set(facts.dates.map(dayMonth));
  const allowedWeekdays = new Set(facts.dates.map(weekdayOf));
  if ([...days.dates].some((date) => !allowedDayMonths.has(date)))
    return 'invented_date';
  if ([...days.weekdays].some((day) => !allowedWeekdays.has(day)))
    return 'invented_date';
  for (const date of facts.requiredDates ?? [])
    if (!days.dates.has(dayMonth(date)) && !days.weekdays.has(weekdayOf(date)))
      return 'missing_date';

  const word = (name: string) =>
    new RegExp(`(^|[^a-z])${fold(name).split(/\s+/)[0]}($|[^a-z])`);
  const allowedNames = facts.names.map((name) => fold(name).split(/\s+/)[0]);
  for (const name of facts.knownNames) {
    const first = fold(name).split(/\s+/)[0] ?? '';
    if (
      first.length >= 3 &&
      word(name).test(plain) &&
      !allowedNames.includes(first)
    )
      return 'invented_name';
  }
  for (const name of facts.requiredNames ?? [])
    if (!word(name).test(plain)) return 'missing_name';

  const amounts = new Set(facts.amounts.map(amountOf));
  const prices = [...reply.matchAll(/\$\s?(\d[\d.,]*)/g)].map(([, raw]) =>
    amountOf(raw ?? ''),
  );
  if (prices.some((price) => !amounts.has(price))) return 'invented_price';
  if (FREE.test(plain) && !amounts.has('0')) return 'invented_price';
  if (facts.requiredAmount !== undefined) {
    const wanted = amountOf(facts.requiredAmount);
    if (!prices.includes(wanted) && !(wanted === '0' && FREE.test(plain)))
      return 'missing_price';
  }

  const durations = mentionedMinutes(reply);
  const allowedMinutes = new Set([
    ...(facts.minutes ?? []),
    ...(facts.requiredMinutes ?? []).flat(),
  ]);
  if (durations.some((value) => !allowedMinutes.has(value)))
    return 'invented_duration';
  for (const options of facts.requiredMinutes ?? [])
    if (!durations.some((value) => options.includes(value)))
      return 'missing_duration';

  for (const required of facts.verbatim ?? [])
    if (!reply.includes(required)) return 'missing_text';
  for (const mention of facts.mentions ?? [])
    if (!plain.includes(fold(mention))) return 'missing_text';
  if (facts.question && !reply.includes('?')) return 'missing_question';

  const allowed = facts.results ?? [];
  const reported = (claim: string) =>
    allowed.some((result) => RESULT_STEMS[result].test(fold(claim)));
  if (claimsResult(reply).some((claim) => !reported(claim)))
    return 'false_result';
  return null;
}

const RESULT_STEMS = {
  confirm: /confirm|reserv|agend/,
  cancel: /cancel|anul/,
  reschedule: /reprogram|cambi|mov/,
} as const;

/** Durations stated in a policy; "2 horas" in the reply counts as 120. */
export function policyMinutes(policy: string): number[][] {
  return mentionedMinutes(policy).map((minutes) => [minutes]);
}

/** `HH:MM` times written in backend text, for facts derived from it. */
export function backendTimes(text: string): string[] {
  return [...text.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b/g)].map(
    ([time]) => time,
  );
}

/** Local dates written as `dd/mm` in backend text, resolved near today. */
export function backendDates(text: string, today: string): string[] {
  const year = Number(today.slice(0, 4));
  return [...text.matchAll(/\b(\d{2})\/(\d{2})\b/g)].map(([, day, month]) => {
    const date = `${year}-${month}-${day}`;
    return date < today ? `${year + 1}-${month}-${day}` : date;
  });
}
