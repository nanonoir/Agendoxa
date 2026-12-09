import { Temporal } from 'temporal-polyfill/implementation';

export interface WeeklyRule {
  readonly weekday: number;
  readonly startTime: string;
  readonly endTime: string;
}

export interface ScheduleWindow {
  readonly startAt: Date;
  readonly endAt: Date;
}

function requireNamedTimeZone(timeZone: string): void {
  if (/^[+-]/.test(timeZone)) {
    throw new RangeError(`Invalid IANA timezone: ${timeZone}`);
  }
}

function resolveWallTime(
  timeZone: string,
  date: Temporal.PlainDate,
  time?: string,
): Date {
  const local = /^24:00(?::00(?:\.0+)?)?$/.test(time ?? '')
    ? date.add({ days: 1 }).toPlainDateTime()
    : date.toPlainDateTime(time);
  const earlier = local.toZonedDateTime(timeZone, {
    disambiguation: 'earlier',
  });

  if (earlier.toPlainDateTime().equals(local)) {
    return new Date(earlier.epochMilliseconds);
  }

  // The earlier candidate for a gap lies before the forward transition.
  const transition = earlier.getTimeZoneTransition('next');
  if (!transition) {
    throw new RangeError(
      `Unable to resolve ${local.toString()} in ${timeZone}`,
    );
  }

  return new Date(transition.epochMilliseconds);
}

export function localDateRangeToUtc(
  timeZone: string,
  from: string,
  to: string,
): { from: Date; to: Date } {
  requireNamedTimeZone(timeZone);

  return {
    from: resolveWallTime(timeZone, Temporal.PlainDate.from(from)),
    to: resolveWallTime(timeZone, Temporal.PlainDate.from(to).add({ days: 1 })),
  };
}

export function expandWeeklyRules(
  timeZone: string,
  from: Date,
  to: Date,
  rules: readonly WeeklyRule[],
): ScheduleWindow[] {
  requireNamedTimeZone(timeZone);

  const firstDate = Temporal.Instant.fromEpochMilliseconds(from.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();

  if (rules.length === 0 || from >= to) {
    return [];
  }

  const lastDate = Temporal.Instant.fromEpochMilliseconds(to.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  // A clock change can straddle midnight. Include adjacent civil dates before clipping.
  const datesThrough = lastDate.add({ days: 1 });
  const windows: ScheduleWindow[] = [];

  for (
    let date = firstDate.subtract({ days: 1 });
    Temporal.PlainDate.compare(date, datesThrough) <= 0;
    date = date.add({ days: 1 })
  ) {
    for (const rule of rules) {
      if (rule.weekday === date.dayOfWeek % 7) {
        windows.push({
          startAt: resolveWallTime(timeZone, date, rule.startTime),
          endAt: resolveWallTime(timeZone, date, rule.endTime),
        });
      }
    }
  }

  return windows;
}
