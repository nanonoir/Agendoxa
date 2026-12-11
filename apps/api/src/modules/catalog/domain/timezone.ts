import { Temporal } from 'temporal-polyfill/implementation';
import {
  requireNamedTimeZone,
  resolveWallTime,
} from '../../../platform/time/tenant-local-time.js';
export { localDateRangeToUtc } from '../../../platform/time/tenant-local-time.js';

export interface WeeklyRule {
  readonly weekday: number;
  readonly startTime: string;
  readonly endTime: string;
}

export interface ScheduleWindow {
  readonly startAt: Date;
  readonly endAt: Date;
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
