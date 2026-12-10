import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  bookingDetailSchema,
  cancelBookingRequestSchema,
  idempotencyKeySchema,
  uuidSchema,
  type BookingDetail,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import { parseRequest } from '../../../../platform/http/request-validation.js';
import {
  CancelBooking,
  CancellationRefused,
} from '../../../application/use-cases/cancel-booking.js';

export const CANCELLATION_REQUEST_CONTEXT = Symbol(
  'CANCELLATION_REQUEST_CONTEXT',
);
export const CANCELLATION_BOOKING_DETAIL = Symbol(
  'CANCELLATION_BOOKING_DETAIL',
);

export interface CancellationRequestContext {
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

export interface CancellationBookingDetail {
  get(context: TenantContext, bookingId: string): Promise<BookingDetail>;
}

const statuses = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  rule_violation: 422,
  forbidden: 403,
} as const;

// Registered only in tests pending the real IAM, PLT-01 and detail composition.
@Controller('tenants/:tenantId/bookings/:bookingId/cancel')
export class BookingCancellationController {
  constructor(
    @Inject(CANCELLATION_REQUEST_CONTEXT)
    private readonly requestContext: CancellationRequestContext,
    @Inject(CancelBooking) private readonly command: CancelBooking,
    @Inject(CANCELLATION_BOOKING_DETAIL)
    private readonly detail: CancellationBookingDetail,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancel(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('bookingId') rawBookingId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();

    const bookingId = parseRequest(
      uuidSchema,
      rawBookingId,
      '/bookingId',
    ).toLowerCase();
    parseRequest(idempotencyKeySchema, key, '/headers/Idempotency-Key');
    const input = parseRequest(cancelBookingRequestSchema, body, '');
    try {
      await this.command.executeCrm(context, bookingId, input);
    } catch (error) {
      if (!(error instanceof CancellationRefused)) throw error;
      throw new DomainProblemException(
        statuses[error.code],
        error.reason,
        error.lateChange,
      );
    }
    return bookingDetailSchema.parse(await this.detail.get(context, bookingId));
  }
}
