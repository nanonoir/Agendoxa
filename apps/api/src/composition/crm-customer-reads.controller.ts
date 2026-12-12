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
  customerDetailSchema,
  customerListQuerySchema,
  customerPageSchema,
  restrictionListSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { InvalidCustomerCursorError } from '../modules/customers/contracts/customer-reads.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from '../modules/identity/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import {
  parseRequest,
  RequestValidationException,
} from '../platform/http/request-validation.js';
import { CrmCustomerViews } from './crm-customer-views.js';

@Controller('tenants/:tenantId/customers')
export class CrmCustomerReadsController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(CrmCustomerViews) private readonly views: CrmCustomerViews,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Query() rawQuery: unknown,
  ) {
    const tenantId = await this.authorize(request, rawTenantId);
    const query = parseRequest(customerListQuerySchema, rawQuery, '');
    if (query.query?.includes('\u0000')) {
      throw new RequestValidationException([
        { path: '/query', message: 'Query must not contain a null character' },
      ]);
    }
    try {
      return customerPageSchema.parse(await this.views.list(tenantId, query));
    } catch (error) {
      if (!(error instanceof InvalidCustomerCursorError)) throw error;
      throw new RequestValidationException([
        { path: '/cursor', message: error.message },
      ]);
    }
  }

  @Get(':customerId')
  @Header('Cache-Control', 'no-store')
  async get(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('customerId') rawCustomerId: string,
  ) {
    const tenantId = await this.authorize(request, rawTenantId);
    const customerId = parseRequest(uuidSchema, rawCustomerId, '/customerId');
    return customerDetailSchema.parse(
      await this.views.get(tenantId, customerId),
    );
  }

  @Get(':customerId/restrictions')
  @Header('Cache-Control', 'no-store')
  async listRestrictions(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('customerId') rawCustomerId: string,
  ) {
    const tenantId = await this.authorize(request, rawTenantId);
    const customerId = parseRequest(uuidSchema, rawCustomerId, '/customerId');
    return restrictionListSchema.parse(
      await this.views.listRestrictions(tenantId, customerId),
    );
  }

  private async authorize(request: Request, rawTenantId: string) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    await this.permissions.require(context, 'schedule.view');
    return context.tenantId;
  }
}
