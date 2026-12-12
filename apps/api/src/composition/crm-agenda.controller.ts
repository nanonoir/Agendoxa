import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import {
  agendaQuerySchema,
  agendaViewSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import {
  BOOKING_READS,
  type BookingReads,
} from '../modules/bookings/contracts/booking-reads.js';
import {
  AGENDA_CATALOG_READER,
  type AgendaCatalogReader,
} from '../modules/catalog/contracts/agenda-catalog-reader.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from '../modules/identity/index.js';
import {
  TENANT_DISPLAY_TIMEZONE_READER,
  type TenantDisplayTimezoneReader,
} from '../modules/tenants/contracts/tenant-timezone-reader.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import { parseRequest } from '../platform/http/request-validation.js';
import { localDateRangeToUtc } from '../platform/time/tenant-local-time.js';
import { CrmBookingViews } from './crm-booking-views.js';

@Controller('tenants/:tenantId/agenda')
export class CrmAgendaController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(TENANT_DISPLAY_TIMEZONE_READER)
    private readonly timezones: TenantDisplayTimezoneReader,
    @Inject(AGENDA_CATALOG_READER)
    private readonly catalog: AgendaCatalogReader,
    @Inject(BOOKING_READS) private readonly bookings: BookingReads,
    @Inject(CrmBookingViews) private readonly views: CrmBookingViews,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Query() rawQuery: unknown,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    await this.permissions.require(context, 'schedule.view');

    const { from, to, resourceId } = parseRequest(
      agendaQuerySchema,
      rawQuery,
      '',
    );
    const filter = [...new Set(resourceId.map((id) => id.toLowerCase()))];
    const [timezone, resources] = await Promise.all([
      this.timezones.readForTenant(tenantId),
      this.catalog.listResources(
        tenantId,
        filter.length > 0,
        filter.length > 0 ? filter : undefined,
      ),
    ]);
    const bounds = localDateRangeToUtc(timezone, from, to);
    if (bounds.from >= bounds.to) {
      return agendaViewSchema.parse({
        from,
        to,
        timezone,
        resources,
        bookings: [],
        exceptions: [],
      });
    }
    const selection = { ...bounds, resourceIds: resources.map(({ id }) => id) };
    const [records, exceptions] = await Promise.all([
      this.bookings.listForAgenda(context, selection),
      this.catalog.listAgendaExceptions(tenantId, selection),
    ]);
    const bookings = await this.views.summaries(tenantId, records);
    return agendaViewSchema.parse({
      from,
      to,
      timezone,
      resources,
      bookings,
      exceptions,
    });
  }
}
