import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  rescheduleBookingRequestSchema,
  rescheduleResultSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { describeBookingMutation } from '../../../../modules/bookings/adapters/in/http/describe-booking-mutation.js';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import {
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../platform/http/idempotency/index.js';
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

@Controller('tenants/:tenantId/bookings/:bookingId/reschedule')
export class BookingRescheduleController {
  constructor(
    @Inject(CANCELLATION_REQUEST_CONTEXT)
    private readonly requestContext: CancellationRequestContext,
    @Inject(RescheduleBooking) private readonly command: RescheduleBooking,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reschedule(
    @Req() request: Request,
    @Param('tenantId') tenant: string,
    @Param('bookingId') booking: string,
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
    try {
      const result = await this.idempotency.execute({
        context,
        operation: 'bookings.reschedule',
        get request() {
          return describeBookingMutation(request, bookingId);
        },
        payload: body,
        authorize: () => this.command.requireCrmReschedule(context),
        authorizeInScope: (scope) =>
          this.command.requireCrmRescheduleInScope(scope, context),
        run: async (scope) => ({
          status: 200,
          body: rescheduleResultSchema.parse(
            await this.command.executeCrmInScope(
              scope,
              context,
              bookingId,
              parseRequest(rescheduleBookingRequestSchema, body, ''),
            ),
          ),
        }),
      });
      return result.body;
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
