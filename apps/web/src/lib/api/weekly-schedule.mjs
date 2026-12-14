import { weekdays } from "./calendar-contract.mjs";

/**
 * Per-day model of the weekly editor. It is flattened to the same
 * `WeeklyRule[]` list the calendar API already accepts (one rule per range).
 * @typedef {typeof weekdays[number]} Weekday
 * @typedef {{start: string, end: string}} TimeRange
 * @typedef {{open: boolean, ranges: TimeRange[]}} DaySchedule
 * @typedef {Record<Weekday, DaySchedule>} WeekSchedule
 */

export const maxRangesPerDay = 2;
export const maxWeeklyRanges = 70;
export const defaultRange = Object.freeze({ start: "09:00", end: "18:00" });

const startPattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const endPattern = /^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/;

/** @param {Weekday} [exclude] */
export function mondayToFriday(exclude) {
  return weekdays.slice(0, 5).filter((day) => day !== exclude);
}

/** @returns {DaySchedule} */
function closedDay() {
  return { open: false, ranges: [] };
}

/** @param {{weekday: Weekday, startTime: string, endTime: string}[]} rules @returns {WeekSchedule} */
export function scheduleFromRules(rules) {
  const week = /** @type {WeekSchedule} */ (
    Object.fromEntries(weekdays.map((day) => [day, closedDay()]))
  );
  for (const { weekday, startTime, endTime } of rules) {
    week[weekday].open = true;
    week[weekday].ranges.push({ start: startTime, end: endTime });
  }
  for (const day of weekdays)
    week[day].ranges.sort((a, b) => a.start.localeCompare(b.start));
  return week;
}

/**
 * Closed days contribute no slots, regardless of any leftover ranges.
 * @param {WeekSchedule} week
 */
export function rulesFromSchedule(week) {
  return weekdays.flatMap((weekday) =>
    week[weekday].open
      ? week[weekday].ranges.map(({ start, end }) => ({
          weekday,
          startTime: start,
          endTime: end,
        }))
      : [],
  );
}

/** @param {DaySchedule} day @returns {DaySchedule} */
export function cloneDay(day) {
  return { open: day.open, ranges: day.ranges.map((range) => ({ ...range })) };
}

/**
 * Copies `source` onto every `targets` day; the days stay independent.
 * @param {WeekSchedule} week @param {DaySchedule} source @param {readonly Weekday[]} targets @returns {WeekSchedule} */
export function applyToDays(week, source, targets) {
  const next = { ...week };
  for (const day of targets) next[day] = cloneDay(source);
  return next;
}

/** @param {readonly TimeRange[]} ranges @param {number} index @returns {string | null} */
function rangeError(ranges, index) {
  const { start, end } = ranges[index];
  if (!start || !end) return "Completá el inicio y el fin.";
  if (!startPattern.test(start))
    return "El inicio debe ser una hora válida (HH:MM).";
  if (!endPattern.test(end))
    return "El fin debe ser una hora válida (HH:MM) o 24:00.";
  if (start >= end) return "El fin debe ser posterior al inicio.";
  if (index > 0) {
    const previous = ranges[index - 1];
    if (previous.end && start < previous.end)
      return index === 1
        ? "La 2.ª franja debe empezar después de que termine la 1.ª."
        : `La franja ${index + 1} debe empezar después de que termine la anterior.`;
  }
  return null;
}

/**
 * Validates one day. Ranges are checked in the order shown, so the second
 * must start at or after the end of the first. `ranges[i]` is the message for
 * range `i` (or null); `day` is a message about the day as a whole.
 * @param {DaySchedule} day
 * @returns {{day: string | null, ranges: (string | null)[]}}
 */
export function validateDay(day) {
  if (!day.open) return { day: null, ranges: [] };
  if (day.ranges.length === 0)
    return {
      day: "Agregá al menos una franja o marcá el día como cerrado.",
      ranges: [],
    };
  return {
    day: null,
    ranges: day.ranges.map((_, index) => rangeError(day.ranges, index)),
  };
}

/**
 * @param {WeekSchedule} week
 * @returns {{days: Partial<Record<Weekday, {day: string | null, ranges: (string | null)[]}>>, form: string | null}}
 */
export function validateSchedule(week) {
  /** @type {Partial<Record<Weekday, {day: string | null, ranges: (string | null)[]}>>} */
  const days = {};
  let invalid = false;
  for (const day of weekdays) {
    const result = validateDay(week[day]);
    if (result.day || result.ranges.some(Boolean)) {
      days[day] = result;
      invalid = true;
    }
  }
  const total = rulesFromSchedule(week).length;
  const form =
    !invalid && total > maxWeeklyRanges
      ? `El calendario admite hasta ${maxWeeklyRanges} franjas semanales.`
      : null;
  return { days, form: invalid ? null : form };
}
