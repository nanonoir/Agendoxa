import {
  Body,
  Controller,
  Header,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { remainderWalkInRequestSchema, uuidSchema } from '@agendoxa/shared';
import type { Request } from 'express';
import { describeBookingMutation } from '../../../../modules/bookings/adapters/in/http/describe-booking-mutation.js';
import {
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../platform/http/idempotency/index.js';
import { parseRequest } from '../../../../platform/http/request-validation.js';
import { CreateRemainderWalkIn } from '../../../application/use-cases/create-remainder-walk-in.js';
import {
  CANCELLATION_REQUEST_CONTEXT,
  type CancellationRequestContext,
} from './booking-cancellation.controller.js';
import {
  throwCrmBookingCreationProblem,
  validateBookingAttendeeName,
} from './crm-booking-creation-problems.js';

@Controller('tenants/:tenantId/bookings/:bookingId/remainder-walk-ins')
export class RemainderWalkInController {
  constructor(
    @Inject(CANCELLATION_REQUEST_CONTEXT)
    private readonly requestContext: CancellationRequestContext,
    @Inject(CreateRemainderWalkIn)
    private readonly command: CreateRemainderWalkIn,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
  ) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async createRemainderWalkIn(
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
        operation: 'bookings.remainder-walk-in',
        get request() {
          return describeBookingMutation(request, bookingId);
        },
        payload: body,
        authorize: () => this.command.requireCreate(context),
        authorizeInScope: (scope) =>
          this.command.requireCreateInScope(scope, context),
        run: async (scope) => {
          const input = parseRequest(remainderWalkInRequestSchema, body, '');
          validateBookingAttendeeName(input.attendeeName);
          return {
            status: 201,
            body: await this.command.executeInScope(
              scope,
              context,
              bookingId,
              input,
            ),
          };
        },
      });
      return result.body;
    } catch (error) {
      throwCrmBookingCreationProblem(error);
    }
  }
}
