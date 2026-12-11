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
  bookingDetailSchema,
  correctOutcomeRequestSchema,
  recordOutcomeRequestSchema,
  uuidSchema,
  type BookingDetail,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { DomainProblemException } from '../../../../../platform/http/domain-problem.js';
import {
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../../platform/http/idempotency/index.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../../platform/http/request-validation.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  BookingOutcomeRefused,
  BookingOutcomes,
  correctOutcomePermission,
  recordOutcomePermission,
} from '../../../application/use-cases/booking-outcomes.js';
import { describeBookingMutation } from './describe-booking-mutation.js';

export const BOOKING_OUTCOME_CONTEXT = Symbol('BOOKING_OUTCOME_CONTEXT');
export const BOOKING_OUTCOME_DETAIL = Symbol('BOOKING_OUTCOME_DETAIL');

interface OutcomeRequestContext {
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

interface OutcomeBookingDetail {
  get(
    context: TenantContext,
    bookingId: string,
    scope: TransactionScope,
  ): Promise<BookingDetail>;
}

interface OutcomeRoute {
  tenantId: string;
  bookingId: string;
}

@Controller('tenants/:tenantId/bookings/:bookingId')
export class BookingOutcomeController {
  constructor(
    @Inject(BOOKING_OUTCOME_CONTEXT)
    private readonly requestContext: OutcomeRequestContext,
    @Inject(BookingOutcomes) private readonly command: BookingOutcomes,
    @Inject(BOOKING_OUTCOME_DETAIL)
    private readonly detail: OutcomeBookingDetail,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
  ) {}

  @Post('outcome')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  recordOutcome(
    @Req() request: Request,
    @Param() route: OutcomeRoute,
    @Body() body: unknown,
  ) {
    return this.execute(
      request,
      route,
      recordOutcomePermission,
      body,
      (scope, context, bookingId) =>
        this.command.recordOutcomeInScope(
          scope,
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
    @Body() body: unknown,
  ) {
    return this.execute(
      request,
      route,
      correctOutcomePermission,
      body,
      (scope, context, bookingId) =>
        this.command.correctOutcomeInScope(
          scope,
          context,
          bookingId,
          parseRequest(correctOutcomeRequestSchema, body, ''),
        ),
    );
  }

  private async execute(
    request: Request,
    route: OutcomeRoute,
    permission: Parameters<BookingOutcomes['require']>[1],
    payload: unknown,
    run: (
      scope: TransactionScope,
      context: TenantContext,
      bookingId: string,
    ) => Promise<void>,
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
    try {
      const result = await this.idempotency.execute({
        context,
        operation: permission,
        get request() {
          return describeBookingMutation(request, bookingId);
        },
        payload,
        authorize: () => this.command.require(context, permission),
        authorizeInScope: (scope) =>
          this.command.requireInScope(scope, context, permission),
        run: async (scope) => {
          await run(scope, context, bookingId);
          return {
            status: 200,
            body: bookingDetailSchema.parse(
              await this.detail.get(context, bookingId, scope),
            ),
          };
        },
      });
      return result.body;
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
  }
}
