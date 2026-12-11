import type {
  AvailabilityExceptionsQuery,
  CreateAvailabilityExceptionRequest,
  WeeklyRules,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import { ConflictReasonError } from '../../../../platform/errors/conflict-reason.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
import type {
  CalendarExceptionRecord,
  CalendarRepository,
} from '../ports/calendar-repository.js';
import { CatalogItemNotFoundError } from './catalog-admin.service.js';

export const DELETE_AVAILABILITY_EXCEPTION = Symbol(
  'DELETE_AVAILABILITY_EXCEPTION',
);
export type DeleteAvailabilityException = (
  scope: TransactionScope,
  context: TenantContext,
  exceptionId: string,
) => Promise<void>;

function exceptionView({ startAt, endAt, ...fields }: CalendarExceptionRecord) {
  return {
    ...fields,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
  };
}

export class CalendarAdminService {
  constructor(
    private readonly repository: CalendarRepository,
    private readonly permissions: PermissionChecker,
  ) {}

  requireView(context: TenantContext) {
    return this.permissions.require(context, 'schedule.view');
  }

  requireManage(context: TenantContext) {
    return this.permissions.require(context, 'availability.manage');
  }

  requireManageInScope(scope: TransactionScope, context: TenantContext) {
    return this.permissions.requireInScope(
      scope,
      context,
      'availability.manage',
    );
  }

  async listCalendars({ tenantId }: TenantContext) {
    return { items: await this.repository.listCalendars(tenantId) };
  }

  async listRules({ tenantId }: TenantContext, calendarId: string) {
    const rules = await this.repository.listRules(tenantId, calendarId);
    if (!rules) throw new CatalogItemNotFoundError();
    return { rules };
  }

  async listExceptions(
    { tenantId }: TenantContext,
    query: AvailabilityExceptionsQuery,
  ) {
    const exceptions = await this.repository.listExceptions(tenantId, {
      calendarId: query.calendarId,
      from: new Date(query.from),
      to: new Date(query.to),
    });
    if (!exceptions) throw new CatalogItemNotFoundError();
    return { items: exceptions.map(exceptionView) };
  }

  async ensureResourceCalendar(
    scope: TransactionScope,
    { tenantId }: TenantContext,
    resourceId: string,
  ) {
    if (!(await this.repository.resourceExists(scope, tenantId, resourceId)))
      throw new CatalogItemNotFoundError();
    const existing = await this.repository.findResourceCalendar(
      scope,
      tenantId,
      resourceId,
    );
    if (existing) return { created: false, calendar: existing };
    const calendar = await this.repository.createResourceCalendar(
      scope,
      tenantId,
      resourceId,
    );
    return { created: true, calendar };
  }

  async deleteResourceCalendar(
    scope: TransactionScope,
    { tenantId }: TenantContext,
    resourceId: string,
  ) {
    if (!(await this.repository.resourceExists(scope, tenantId, resourceId)))
      throw new CatalogItemNotFoundError();
    const calendar = await this.repository.findResourceCalendar(
      scope,
      tenantId,
      resourceId,
    );
    if (!calendar) return;
    if (await this.repository.hasActiveExceptions(scope, tenantId, calendar.id))
      throw new ConflictReasonError('calendar_has_exceptions');
    await this.repository.archiveCalendar(scope, tenantId, calendar.id);
  }

  async replaceRules(
    scope: TransactionScope,
    { tenantId }: TenantContext,
    calendarId: string,
    input: WeeklyRules,
  ) {
    if (!(await this.repository.findCalendar(scope, tenantId, calendarId)))
      throw new CatalogItemNotFoundError();
    await this.repository.replaceRules(
      scope,
      tenantId,
      calendarId,
      input.rules,
    );
    return input;
  }

  async createException(
    scope: TransactionScope,
    { tenantId, actor }: TenantContext,
    input: CreateAvailabilityExceptionRequest,
  ) {
    if (
      !(await this.repository.findCalendar(scope, tenantId, input.calendarId))
    )
      throw new CatalogItemNotFoundError();
    const exception = await this.repository.createException(scope, tenantId, {
      calendarId: input.calendarId,
      kind: input.kind,
      startAt: new Date(input.startAt),
      endAt: new Date(input.endAt),
      reason: input.reason ?? null,
      createdByMembershipId: actor.membershipId,
    });
    return exceptionView(exception);
  }

  async openingRemovalRange(
    scope: TransactionScope,
    { tenantId }: TenantContext,
    exceptionId: string,
  ) {
    const exception = await this.repository.findException(
      scope,
      tenantId,
      exceptionId,
    );
    if (!exception) throw new CatalogItemNotFoundError();
    if (exception.removedAt || exception.kind === 'BLOCK') return null;
    const calendar = await this.repository.findCalendar(
      scope,
      tenantId,
      exception.calendarId,
    );
    if (!calendar) throw new CatalogItemNotFoundError();
    const resourceIds = calendar.resourceId
      ? [calendar.resourceId]
      : await this.repository.inheritingResourceIds(scope, tenantId);
    return {
      tenantId,
      resourceIds,
      from: exception.startAt,
      to: exception.endAt,
    };
  }

  removeException(
    scope: TransactionScope,
    { tenantId, actor }: TenantContext,
    exceptionId: string,
  ) {
    return this.repository.removeException(
      scope,
      tenantId,
      exceptionId,
      actor.membershipId,
    );
  }
}
