import type { DatabaseConnection } from '@agendoxa/database';
import { availabilityCalendars, availabilityRules } from '@agendoxa/database';
import type { Weekday, WeeklyHours } from '@agendoxa/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { PublicRegularHoursSource } from '../../../contracts/public-regular-hours.js';

// `availability_rules.weekday`: 0 is Sunday, as CAT-02 expands it
// (`dayOfWeek % 7`) and API-Q-07 proposes.
const weekdays: readonly Weekday[] = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];

// PostgreSQL `time` is read as `HH:mm:ss`; CAT-02 stores a day-closing end as
// `24:00:00`. Seconds are dropped only after checking they are zero.
function toLocalTime(value: string): string {
  const [hours, minutes, seconds = '00'] = value.split(':');
  if (!/^\d{2}$/.test(hours) || !/^\d{2}$/.test(minutes)) {
    throw new RangeError('Unsupported availability rule time');
  }
  if (Number(seconds) !== 0) {
    throw new RangeError('Availability rule time has a seconds component');
  }
  return `${hours}:${minutes}`;
}

/**
 * Reads the base weekly rules of the tenant's `TENANT` calendar, selected by
 * the verified internal tenant id. It never reads resource calendars,
 * exceptions or bookings, and exposes no rule or calendar ids.
 */
export class DrizzlePublicRegularHoursReader implements PublicRegularHoursSource {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async findRegularHours(tenantId: string): Promise<WeeklyHours[]> {
    const rows = await this.db
      .select({
        weekday: availabilityRules.weekday,
        startTime: availabilityRules.startTime,
        endTime: availabilityRules.endTime,
      })
      .from(availabilityRules)
      .innerJoin(
        availabilityCalendars,
        and(
          eq(availabilityCalendars.tenantId, availabilityRules.tenantId),
          eq(availabilityCalendars.id, availabilityRules.calendarId),
        ),
      )
      .where(
        and(
          eq(availabilityRules.tenantId, tenantId),
          eq(availabilityCalendars.scope, 'TENANT'),
        ),
      )
      .orderBy(
        asc(availabilityRules.weekday),
        asc(availabilityRules.startTime),
      );

    return rows.map((row) => ({
      weekday: weekdays[row.weekday],
      startTime: toLocalTime(row.startTime),
      endTime: toLocalTime(row.endTime),
    }));
  }
}
