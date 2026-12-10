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
  idempotencyKeySchema,
  rescheduleBookingRequestSchema,
  rescheduleResultSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import { parseRequest } from '../../../../platform/http/request-validation.js';
import { BookingMutationRefused } from '../../../application/use-cases/recorded-booking-change.js';
import { RescheduleBooking } from '../../../application/use-cases/reschedule-booking.js';
import {
  CANCELLATION_REQUEST_CONTEXT,
  type CancellationRequestContext,
} from './booking-cancellation.controller.js';

const statuses = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  rule_violation: 422,
  forbidden: 403,
} as const;

// Registered only in tests pending IAM and PLT-01.
@Controller('tenants/:tenantId/bookings/:bookingId/reschedule')
export class BookingRescheduleController {
  constructor(
    @Inject(CANCELLATION_REQUEST_CONTEXT)
    private readonly requestContext: CancellationRequestContext,
    @Inject(RescheduleBooking) private readonly command: RescheduleBooking,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reschedule(
    @Req() request: Request,
    @Param('tenantId') tenant: string,
    @Param('bookingId') booking: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      tenant,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    const bookingId = parseRequest(
      uuidSchema,
      booking,
      '/bookingId',
    ).toLowerCase();
    parseRequest(idempotencyKeySchema, key, '/headers/Idempotency-Key');
    const input = parseRequest(rescheduleBookingRequestSchema, body, '');
    try {
      return rescheduleResultSchema.parse(
        await this.command.executeCrm(context, bookingId, input),
      );
    } catch (error) {
      if (!(error instanceof BookingMutationRefused)) throw error;
      throw new DomainProblemException(
        statuses[error.code],
        error.reason,
        error.lateChange,
      );
    }
  }
}
