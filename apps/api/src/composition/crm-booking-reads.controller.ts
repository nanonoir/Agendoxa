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
  bookingDetailSchema,
  bookingListQuerySchema,
  bookingPageSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { InvalidBookingCursorError } from '../modules/bookings/contracts/booking-reads.js';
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
import { CrmBookingViews } from './crm-booking-views.js';

@Controller('tenants/:tenantId/bookings')
export class CrmBookingReadsController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(CrmBookingViews) private readonly views: CrmBookingViews,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Query() rawQuery: unknown,
  ) {
    const context = await this.authorize(request, rawTenantId);
    const query = parseRequest(bookingListQuerySchema, rawQuery, '');
    try {
      return bookingPageSchema.parse(await this.views.list(context, query));
    } catch (error) {
      if (!(error instanceof InvalidBookingCursorError)) throw error;
      throw new RequestValidationException([
        { path: '/cursor', message: error.message },
      ]);
    }
  }

  @Get(':bookingId')
  @Header('Cache-Control', 'no-store')
  async get(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('bookingId') rawBookingId: string,
  ) {
    const context = await this.authorize(request, rawTenantId);
    const bookingId = parseRequest(
      uuidSchema,
      rawBookingId,
      '/bookingId',
    ).toLowerCase();
    return bookingDetailSchema.parse(await this.views.get(context, bookingId));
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
    return context;
  }
}
