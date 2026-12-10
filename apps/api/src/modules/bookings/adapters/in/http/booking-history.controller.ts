import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Req,
} from '@nestjs/common';
import { bookingEventListSchema, uuidSchema } from '@agendoxa/shared';
import type { Request } from 'express';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
  type TenantContext,
} from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  BOOKING_READS,
  type BookingReads,
} from '../../../contracts/booking-reads.js';

export const BOOKING_HISTORY_REQUEST_CONTEXT = Symbol(
  'BOOKING_HISTORY_REQUEST_CONTEXT',
);

export interface BookingHistoryRequestContext {
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

// Register with real tenant context and permissions in IAM-02.
@Controller('tenants/:tenantId/bookings/:bookingId/events')
export class BookingHistoryController {
  constructor(
    @Inject(BOOKING_HISTORY_REQUEST_CONTEXT)
    private readonly requestContext: BookingHistoryRequestContext,
    @Inject(PERMISSION_CHECKER)
    private readonly permissions: PermissionChecker,
    @Inject(BOOKING_READS)
    private readonly bookings: BookingReads,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async listEvents(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('bookingId') rawBookingId: string,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    await this.permissions.require(context, 'schedule.view');

    const bookingId = parseRequest(
      uuidSchema,
      rawBookingId,
      '/bookingId',
    ).toLowerCase();
    const items = await this.bookings.listEvents(context, bookingId);
    if (!items) throw new NotFoundException();
    return bookingEventListSchema.parse({ items });
  }
}
