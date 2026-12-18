/** One regular weekly opening of the tenant calendar (`0` is Sunday). */
export interface RegularOpening {
  readonly weekday: number;
  readonly startTime: string;
  readonly endTime: string;
}

const WEEKDAY_NAMES = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
];

const ISO_WEEKDAYS: Record<string, number> = {
  SUNDAY: 0,
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
};

export function regularOpenings(
  hours: readonly { weekday: string; startTime: string; endTime: string }[],
): RegularOpening[] {
  return hours.flatMap(({ weekday, startTime, endTime }) =>
    weekday in ISO_WEEKDAYS
      ? [{ weekday: ISO_WEEKDAYS[weekday]!, startTime, endTime }]
      : [],
  );
}

/** `sábado 09:00-13:00`, in the customer's language. */
export function describeOpening({
  weekday,
  startTime,
  endTime,
}: RegularOpening) {
  return `${WEEKDAY_NAMES[weekday]} ${startTime}-${endTime}`;
}

/** Regular openings of one local date; empty means closed that weekday. */
export function openingsOn(
  openings: readonly RegularOpening[],
  localDate: string,
): RegularOpening[] {
  const weekday = new Date(`${localDate}T12:00:00Z`).getUTCDay();
  return openings
    .filter((opening) => opening.weekday === weekday)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export interface AgentBusinessContext {
  readonly regularHours?: readonly string[];
  readonly openings?: readonly RegularOpening[];
  readonly name: string;
  readonly timezone: string;
  readonly localDate: string;
  readonly localTime: string;
}

/** Resolve local time from the server clock and tenant-owned timezone. */
export function toAgentBusinessContext(
  name: string,
  timezone: string,
  now: Date,
): AgentBusinessContext {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    calendar: 'iso8601',
    numberingSystem: 'latn',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return {
    name,
    timezone,
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    localTime: `${parts.hour}:${parts.minute}`,
  };
}
