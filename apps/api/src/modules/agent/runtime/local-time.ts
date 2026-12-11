/** Customer-facing dates, always in the tenant timezone (es-AR wording). */
export interface LocalMoment {
  /** `YYYY-MM-DD` */
  readonly date: string;
  /** `HH:MM`, 24 hours */
  readonly time: string;
  /** `sábado 12/12` */
  readonly day: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let found = formatters.get(timezone);
  if (!found) {
    found = new Intl.DateTimeFormat('es-AR', {
      timeZone: timezone,
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      calendar: 'iso8601',
      numberingSystem: 'latn',
    });
    formatters.set(timezone, found);
  }
  return found;
}

export function toLocalMoment(instant: string, timezone: string): LocalMoment {
  const part = Object.fromEntries(
    formatter(timezone)
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return {
    date: `${part.year}-${part.month}-${part.day}`,
    time: `${part.hour}:${part.minute}`,
    day: `${part.weekday} ${part.day}/${part.month}`,
  };
}

/** Calendar arithmetic on a local date; no timezone is involved. */
export function addDays(localDate: string, days: number): string {
  const date = new Date(`${localDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** `sábado 12/12` for a local date. */
export function dayLabel(localDate: string): string {
  return toLocalMoment(`${localDate}T12:00:00Z`, 'UTC').day;
}
