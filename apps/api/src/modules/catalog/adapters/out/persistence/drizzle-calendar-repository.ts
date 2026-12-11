import {
  availabilityCalendars as calendars,
  availabilityExceptions as exceptions,
  availabilityRules as rules,
  resources,
  type DatabaseConnection,
} from '@agendoxa/database';
import type { WeeklyRule } from '@agendoxa/shared';
import { and, eq, gt, isNull, lt, notExists, sql } from 'drizzle-orm';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  CalendarExceptionRecord,
  CalendarRepository,
} from '../../../application/ports/calendar-repository.js';

const weekdays = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
] as const;
const calendarFields = {
  id: calendars.id,
  scope: calendars.scope,
  resourceId: calendars.resourceId,
};
const exceptionFields = {
  id: exceptions.id,
  calendarId: exceptions.calendarId,
  kind: exceptions.kind,
  startAt: exceptions.startAt,
  endAt: exceptions.endAt,
  reason: exceptions.reason,
  createdByMembershipId: exceptions.createdByMembershipId,
};

const activeCalendars = (tenantId: string) =>
  and(eq(calendars.tenantId, tenantId), isNull(calendars.archivedAt));

const activeExceptions = (tenantId: string) =>
  and(eq(exceptions.tenantId, tenantId), isNull(exceptions.removedAt));

export class DrizzleCalendarRepository implements CalendarRepository {
  constructor(private readonly db: DatabaseConnection['db']) {}

  listCalendars(tenantId: string) {
    return this.db
      .select(calendarFields)
      .from(calendars)
      .where(activeCalendars(tenantId))
      .orderBy(calendars.scope, calendars.resourceId);
  }

  async listRules(tenantId: string, calendarId: string) {
    const rows = await this.db
      .select({
        weekday: rules.weekday,
        startTime: rules.startTime,
        endTime: rules.endTime,
      })
      .from(calendars)
      .leftJoin(
        rules,
        and(eq(rules.tenantId, tenantId), eq(rules.calendarId, calendars.id)),
      )
      .where(and(activeCalendars(tenantId), eq(calendars.id, calendarId)))
      .orderBy(rules.weekday, rules.startTime);
    if (rows.length === 0) return null;
    return rows.flatMap((rule) => {
      if (
        rule.weekday === null ||
        rule.startTime === null ||
        rule.endTime === null
      )
        return [];
      return [
        {
          weekday: weekdays[rule.weekday]!,
          startTime: rule.startTime.slice(0, 5),
          endTime: rule.endTime.slice(0, 5),
        },
      ];
    });
  }

  async listExceptions(
    tenantId: string,
    { from, to, calendarId }: { from: Date; to: Date; calendarId?: string },
  ) {
    if (calendarId) {
      const [calendar] = await this.db
        .select({ id: calendars.id })
        .from(calendars)
        .where(and(activeCalendars(tenantId), eq(calendars.id, calendarId)));
      if (!calendar) return null;
    }
    return this.db
      .select(exceptionFields)
      .from(exceptions)
      .innerJoin(
        calendars,
        and(eq(calendars.id, exceptions.calendarId), activeCalendars(tenantId)),
      )
      .where(
        and(
          activeExceptions(tenantId),
          calendarId ? eq(exceptions.calendarId, calendarId) : undefined,
          lt(exceptions.startAt, to),
          gt(exceptions.endAt, from),
        ),
      )
      .orderBy(exceptions.startAt, exceptions.id);
  }

  async resourceExists(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ) {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({ id: resources.id })
      .from(resources)
      .where(
        and(eq(resources.tenantId, tenantId), eq(resources.id, resourceId)),
      );
    return rows.length > 0;
  }

  async findResourceCalendar(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ) {
    const [calendar] = await tenantTransactionOf(scope, tenantId)
      .select(calendarFields)
      .from(calendars)
      .where(
        and(activeCalendars(tenantId), eq(calendars.resourceId, resourceId)),
      );
    return calendar;
  }

  async createResourceCalendar(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ) {
    const [calendar] = await tenantTransactionOf(scope, tenantId)
      .insert(calendars)
      .values({ tenantId, resourceId, scope: 'RESOURCE' })
      .returning(calendarFields);
    return calendar!;
  }

  async findCalendar(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ) {
    const [calendar] = await tenantTransactionOf(scope, tenantId)
      .select(calendarFields)
      .from(calendars)
      .where(and(activeCalendars(tenantId), eq(calendars.id, calendarId)));
    return calendar;
  }

  async hasActiveExceptions(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ) {
    const rows = await tenantTransactionOf(scope, tenantId)
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(activeExceptions(tenantId), eq(exceptions.calendarId, calendarId)),
      )
      .limit(1);
    return rows.length > 0;
  }

  async archiveCalendar(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ) {
    await tenantTransactionOf(scope, tenantId)
      .update(calendars)
      .set({ archivedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(activeCalendars(tenantId), eq(calendars.id, calendarId)));
  }

  async replaceRules(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
    input: readonly WeeklyRule[],
  ) {
    const tx = tenantTransactionOf(scope, tenantId);
    await tx
      .delete(rules)
      .where(
        and(eq(rules.tenantId, tenantId), eq(rules.calendarId, calendarId)),
      );
    if (input.length > 0) {
      await tx.insert(rules).values(
        input.map(({ weekday, startTime, endTime }) => ({
          tenantId,
          calendarId,
          weekday: weekdays.indexOf(weekday),
          startTime,
          endTime,
        })),
      );
    }
  }

  async createException(
    scope: TransactionScope,
    tenantId: string,
    input: Omit<CalendarExceptionRecord, 'id'>,
  ) {
    const [exception] = await tenantTransactionOf(scope, tenantId)
      .insert(exceptions)
      .values({ tenantId, ...input })
      .returning(exceptionFields);
    return exception!;
  }

  async findException(
    scope: TransactionScope,
    tenantId: string,
    exceptionId: string,
  ) {
    const [exception] = await tenantTransactionOf(scope, tenantId)
      .select({ ...exceptionFields, removedAt: exceptions.removedAt })
      .from(exceptions)
      .where(
        and(eq(exceptions.tenantId, tenantId), eq(exceptions.id, exceptionId)),
      );
    return exception;
  }

  async inheritingResourceIds(scope: TransactionScope, tenantId: string) {
    const tx = tenantTransactionOf(scope, tenantId);
    const ownCalendar = tx
      .select({ id: calendars.id })
      .from(calendars)
      .where(
        and(activeCalendars(tenantId), eq(calendars.resourceId, resources.id)),
      );
    const inheriting = await tx
      .select({ id: resources.id })
      .from(resources)
      .where(and(eq(resources.tenantId, tenantId), notExists(ownCalendar)));
    return inheriting.map(({ id }) => id);
  }

  async removeException(
    scope: TransactionScope,
    tenantId: string,
    exceptionId: string,
    membershipId: string,
  ) {
    await tenantTransactionOf(scope, tenantId)
      .update(exceptions)
      .set({
        removedAt: sql`now()`,
        removedByMembershipId: membershipId,
        updatedAt: sql`now()`,
      })
      .where(and(activeExceptions(tenantId), eq(exceptions.id, exceptionId)));
  }
}
