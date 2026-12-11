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
import { BookingChangeError } from '../../../../modules/bookings/contracts/booking-change-error.js';
import { BookingSelectionError } from '../../../../modules/bookings/contracts/crm-booking-occupancy.js';
import { BookingCustomerRefused } from '../../../../modules/customers/contracts/crm-booking-customers.js';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import {
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../platform/http/idempotency/index.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../platform/http/request-validation.js';
import { CreateRemainderWalkIn } from '../../../application/use-cases/create-remainder-walk-in.js';
import {
  CANCELLATION_REQUEST_CONTEXT,
  type CancellationRequestContext,
} from './booking-cancellation.controller.js';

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
          if (input.attendeeName?.includes('\u0000')) {
            throw new RequestValidationException([
              {
                path: '/attendeeName',
                message: 'Name must not contain a null character',
              },
            ]);
          }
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
      // Map business refusals after rollback so PLT-01 does not strip their reasons.
      if (
        error instanceof BookingChangeError ||
        error instanceof BookingSelectionError
      ) {
        if (error.reason === 'not_found') throw new NotFoundException();
        throw new DomainProblemException(
          error.reason === 'slot_unavailable' ? 409 : 422,
          error.reason,
        );
      }
      if (error instanceof BookingCustomerRefused) {
        if (error.reason === 'not_found') throw new NotFoundException();
        if (error.reason === 'phone_already_registered')
          throw new DomainProblemException(409, error.reason);
        throw new RequestValidationException([
          {
            path: '/customer/newCustomer/fullName',
            message: 'Provide a customer name',
          },
        ]);
      }
      throw error;
    }
  }
}
