import {
  availabilityCalendars,
  availabilityExceptions,
  availabilityRules,
  resources,
} from '@agendoxa/database';
import { and, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type { ResourceScheduleReader } from '../../../application/ports/resource-schedule-reader.js';
import type { EffectiveResourceWindowsInput } from '../../../contracts/effective-resource-windows-reader.js';
import type { EffectiveResourceWindowsSchedule } from '../../../domain/effective-resource-windows.js';

export class DrizzleResourceScheduleReader implements ResourceScheduleReader {
  async read(
    scope: TransactionScope,
    { tenantId, resourceId, from, to }: EffectiveResourceWindowsInput,
  ): Promise<EffectiveResourceWindowsSchedule | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const [resource] = await tx
      .select({ id: resources.id })
      .from(resources)
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)),
      );
    if (!resource) return null;

    const calendars = await tx
      .select({
        id: availabilityCalendars.id,
        scope: availabilityCalendars.scope,
      })
      .from(availabilityCalendars)
      .where(
        and(
          eq(availabilityCalendars.tenantId, tenantId),
          isNull(availabilityCalendars.archivedAt),
          or(
            eq(availabilityCalendars.scope, 'TENANT'),
            and(
              eq(availabilityCalendars.scope, 'RESOURCE'),
              eq(availabilityCalendars.resourceId, resourceId),
            ),
          ),
        ),
      );

    const tenantCalendar = calendars.find(({ scope }) => scope === 'TENANT');
    const resourceCalendar = calendars.find(
      ({ scope }) => scope === 'RESOURCE',
    );
    const calendarIds = calendars.map(({ id }) => id);
    const rules =
      calendarIds.length === 0
        ? []
        : await tx
            .select({
              calendarId: availabilityRules.calendarId,
              weekday: availabilityRules.weekday,
              startTime: availabilityRules.startTime,
              endTime: availabilityRules.endTime,
            })
            .from(availabilityRules)
            .where(
              and(
                eq(availabilityRules.tenantId, tenantId),
                inArray(availabilityRules.calendarId, calendarIds),
              ),
            );
    const exceptions =
      calendarIds.length === 0
        ? []
        : await tx
            .select({
              calendarId: availabilityExceptions.calendarId,
              kind: availabilityExceptions.kind,
              startAt: availabilityExceptions.startAt,
              endAt: availabilityExceptions.endAt,
            })
            .from(availabilityExceptions)
            .where(
              and(
                eq(availabilityExceptions.tenantId, tenantId),
                inArray(availabilityExceptions.calendarId, calendarIds),
                isNull(availabilityExceptions.removedAt),
                lt(availabilityExceptions.startAt, to),
                gt(availabilityExceptions.endAt, from),
              ),
            );

    return {
      tenantRules: rules.filter(
        ({ calendarId }) => calendarId === tenantCalendar?.id,
      ),
      resourceRules: resourceCalendar
        ? rules.filter(({ calendarId }) => calendarId === resourceCalendar.id)
        : null,
      tenantExceptions: exceptions.filter(
        ({ calendarId }) => calendarId === tenantCalendar?.id,
      ),
      resourceExceptions: exceptions.filter(
        ({ calendarId }) => calendarId === resourceCalendar?.id,
      ),
    };
  }
}
