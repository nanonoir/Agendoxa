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
  resourceWindowsQuerySchema,
  resourceWindowsSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../../../../platform/transactions/transaction-runner.js';
import {
  LOCAL_DATE_RESOURCE_WINDOWS_READER,
  type LocalDateResourceWindowsReader,
} from '../../../contracts/effective-resource-windows-reader.js';
import {
  CATALOG_REQUEST_CONTEXT,
  type CatalogRequestContext,
} from './catalog-admin.controller.js';

// Register with real tenant context and permissions in IAM-02.
@Controller('tenants/:tenantId/resources/:resourceId/windows')
export class ResourceWindowsController {
  constructor(
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
    @Inject(PERMISSION_CHECKER)
    private readonly permissions: PermissionChecker,
    @Inject(TRANSACTION_RUNNER)
    private readonly transactions: TransactionRunner,
    @Inject(LOCAL_DATE_RESOURCE_WINDOWS_READER)
    private readonly reader: LocalDateResourceWindowsReader,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async getResourceWindows(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('resourceId') rawResourceId: string,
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

    const resourceId = parseRequest(
      uuidSchema,
      rawResourceId,
      '/resourceId',
    ).toLowerCase();
    const query = parseRequest(resourceWindowsQuerySchema, rawQuery, '');
    const result = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.reader.readLocalDates(scope, {
          tenantId: context.tenantId,
          resourceId,
          ...query,
        }),
    );
    if (result.kind === 'not_found') throw new NotFoundException();
    return resourceWindowsSchema.parse({
      resourceId,
      windows: result.windows.map(({ startAt, endAt }) => ({
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
      })),
    });
  }
}
