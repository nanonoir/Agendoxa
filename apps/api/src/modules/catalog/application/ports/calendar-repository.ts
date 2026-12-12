import type { WeeklyRule } from '@agendoxa/shared';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';

export interface CalendarRecord {
  id: string;
  scope: 'TENANT' | 'RESOURCE';
  resourceId: string | null;
}

export interface CalendarExceptionRecord {
  id: string;
  calendarId: string;
  kind: 'BLOCK' | 'OPENING';
  startAt: Date;
  endAt: Date;
  reason: string | null;
  createdByMembershipId: string;
}

export interface CalendarRepository {
  listCalendars(tenantId: string): Promise<CalendarRecord[]>;
  listRules(tenantId: string, calendarId: string): Promise<WeeklyRule[] | null>;
  listExceptions(
    tenantId: string,
    range: { from: Date; to: Date; calendarId?: string },
  ): Promise<CalendarExceptionRecord[] | null>;
  resourceExists(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ): Promise<boolean>;
  findResourceCalendar(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ): Promise<CalendarRecord | undefined>;
  createResourceCalendar(
    scope: TransactionScope,
    tenantId: string,
    resourceId: string,
  ): Promise<CalendarRecord>;
  findCalendar(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ): Promise<CalendarRecord | undefined>;
  hasActiveExceptions(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ): Promise<boolean>;
  archiveCalendar(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
  ): Promise<void>;
  replaceRules(
    scope: TransactionScope,
    tenantId: string,
    calendarId: string,
    rules: readonly WeeklyRule[],
  ): Promise<void>;
  createException(
    scope: TransactionScope,
    tenantId: string,
    input: Omit<CalendarExceptionRecord, 'id'>,
  ): Promise<CalendarExceptionRecord>;
  findException(
    scope: TransactionScope,
    tenantId: string,
    exceptionId: string,
  ): Promise<
    (CalendarExceptionRecord & { removedAt: Date | null }) | undefined
  >;
  inheritingResourceIds(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<string[]>;
  removeException(
    scope: TransactionScope,
    tenantId: string,
    exceptionId: string,
    membershipId: string,
  ): Promise<void>;
}
