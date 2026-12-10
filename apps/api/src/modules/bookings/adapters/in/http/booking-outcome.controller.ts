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
  correctOutcomeRequestSchema,
  idempotencyKeySchema,
  recordOutcomeRequestSchema,
  uuidSchema,
  type BookingDetail,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { DomainProblemException } from '../../../../../platform/http/domain-problem.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../../platform/http/request-validation.js';
import {
  BookingOutcomeRefused,
  BookingOutcomes,
} from '../../../application/use-cases/booking-outcomes.js';

export const BOOKING_OUTCOME_CONTEXT = Symbol('BOOKING_OUTCOME_CONTEXT');
export const BOOKING_OUTCOME_DETAIL = Symbol('BOOKING_OUTCOME_DETAIL');

interface OutcomeRequestContext {
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

interface OutcomeBookingDetail {
  get(context: TenantContext, bookingId: string): Promise<BookingDetail>;
}

interface OutcomeRoute {
  tenantId: string;
  bookingId: string;
}

// Registered only in tests pending IAM-02 and PLT-01.
@Controller('tenants/:tenantId/bookings/:bookingId')
export class BookingOutcomeController {
  constructor(
    @Inject(BOOKING_OUTCOME_CONTEXT)
    private readonly requestContext: OutcomeRequestContext,
    @Inject(BookingOutcomes) private readonly command: BookingOutcomes,
    @Inject(BOOKING_OUTCOME_DETAIL)
    private readonly detail: OutcomeBookingDetail,
  ) {}

  @Post('outcome')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  recordOutcome(
    @Req() request: Request,
    @Param() route: OutcomeRoute,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.execute(request, route, key, (context, bookingId) =>
      this.command.recordOutcome(
        context,
        bookingId,
        parseRequest(recordOutcomeRequestSchema, body, ''),
      ),
    );
  }

  @Post('outcome-correction')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  correctOutcome(
    @Req() request: Request,
    @Param() route: OutcomeRoute,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.execute(request, route, key, (context, bookingId) =>
      this.command.correctOutcome(
        context,
        bookingId,
        parseRequest(correctOutcomeRequestSchema, body, ''),
      ),
    );
  }

  private async execute(
    request: Request,
    route: OutcomeRoute,
    key: string | undefined,
    run: (context: TenantContext, bookingId: string) => Promise<void>,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      route.tenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    const bookingId = parseRequest(
      uuidSchema,
      route.bookingId,
      '/bookingId',
    ).toLowerCase();
    parseRequest(idempotencyKeySchema, key, '/headers/Idempotency-Key');

    try {
      await run(context, bookingId);
    } catch (error) {
      if (!(error instanceof BookingOutcomeRefused)) throw error;
      switch (error.reason) {
        case 'not_found':
          throw new NotFoundException();
        case 'state_changed':
          throw new DomainProblemException(409, error.reason);
        case 'too_early_for_outcome':
          throw new DomainProblemException(422, error.reason);
        case 'invalid_reason':
          throw new RequestValidationException([
            {
              path: '/reason',
              message: 'Provide a non-blank reason of at most 500 characters',
            },
          ]);
      }
    }
    return bookingDetailSchema.parse(await this.detail.get(context, bookingId));
  }
}
