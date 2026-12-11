import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Req,
} from '@nestjs/common';
import { uuidSchema } from '@agendoxa/shared';
import type { Request } from 'express';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  AGENDA_CATALOG_READER,
  type AgendaCatalogReader,
} from '../../../contracts/agenda-catalog-reader.js';
import {
  CATALOG_REQUEST_CONTEXT,
  type CatalogRequestContext,
} from './catalog-admin.controller.js';

@Controller('tenants/:tenantId/calendars')
export class CalendarsReadController {
  constructor(
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(AGENDA_CATALOG_READER)
    private readonly catalog: AgendaCatalogReader,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: Request, @Param('tenantId') rawTenantId: string) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    await this.permissions.require(context, 'schedule.view');
    return { items: await this.catalog.listCalendars(tenantId) };
  }
}
