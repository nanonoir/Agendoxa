import { instantSchema, uuidSchema } from "@agendoxa/shared";

export const weekdays = /** @type {const} */ ([
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
]);

/** @typedef {{weekday: typeof weekdays[number], startTime: string, endTime: string}} WeeklyRule */
/** @typedef {{id: string, scope: "TENANT", resourceId: null} | {id: string, scope: "RESOURCE", resourceId: string}} Calendar */
/** @typedef {{calendarId: string, kind: "BLOCK" | "OPENING", startAt: string, endAt: string, reason?: string | null}} ExceptionInput */
/** @typedef {ExceptionInput & {id: string, reason: string | null, createdByMembershipId: string}} AvailabilityException */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is Calendar} */
export function isCalendar(value) {
  return (
    isObject(value) &&
    uuidSchema.safeParse(value.id).success &&
    ((value.scope === "TENANT" && value.resourceId === null) ||
      (value.scope === "RESOURCE" &&
        uuidSchema.safeParse(value.resourceId).success))
  );
}

const localTime = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** @param {unknown} value @returns {value is WeeklyRule} */
export function isWeeklyRule(value) {
  return (
    isObject(value) &&
    Object.keys(value).length === 3 &&
    weekdays.some((day) => day === value.weekday) &&
    typeof value.startTime === "string" &&
    localTime.test(value.startTime) &&
    typeof value.endTime === "string" &&
    localTime.test(value.endTime)
  );
}

/** @param {unknown} rules */
export function weeklyRulesError(rules) {
  if (!Array.isArray(rules) || !rules.every(isWeeklyRule)) {
    return "Completá el día, el inicio y el fin de cada franja.";
  }
  if (rules.length > 70)
    return "El calendario admite hasta 70 franjas semanales.";
  const ordered = [...rules].sort(
    (a, b) =>
      a.weekday.localeCompare(b.weekday) ||
      a.startTime.localeCompare(b.startTime),
  );
  for (const [index, rule] of ordered.entries()) {
    if (rule.startTime >= rule.endTime)
      return "El fin debe ser posterior al inicio.";
    const previous = ordered[index - 1];
    if (
      previous?.weekday === rule.weekday &&
      previous.endTime > rule.startTime
    ) {
      return "Las franjas del mismo día no se pueden superponer.";
    }
  }
  return null;
}

const exceptionInputKeys = ["calendarId", "kind", "startAt", "endAt", "reason"];

/** @param {unknown} value @returns {value is ExceptionInput} */
export function isExceptionInput(value) {
  return (
    isObject(value) &&
    Object.keys(value).every((key) => exceptionInputKeys.includes(key)) &&
    uuidSchema.safeParse(value.calendarId).success &&
    (value.kind === "BLOCK" || value.kind === "OPENING") &&
    typeof value.startAt === "string" &&
    instantSchema.safeParse(value.startAt).success &&
    typeof value.endAt === "string" &&
    instantSchema.safeParse(value.endAt).success &&
    Date.parse(value.startAt) < Date.parse(value.endAt) &&
    (value.reason == null ||
      (typeof value.reason === "string" && value.reason.length <= 500))
  );
}

/** @param {unknown} value @returns {value is AvailabilityException} */
export function isAvailabilityException(value) {
  if (!isObject(value)) return false;
  const { id, createdByMembershipId, ...input } = value;
  return (
    uuidSchema.safeParse(id).success &&
    uuidSchema.safeParse(createdByMembershipId).success &&
    input.reason !== undefined &&
    isExceptionInput(input)
  );
}
