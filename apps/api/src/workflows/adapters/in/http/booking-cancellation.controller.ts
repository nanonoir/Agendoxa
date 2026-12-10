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
  cancelBookingRequestSchema,
  uuidSchema,
  type BookingDetail,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../platform/context/tenant-context.js';
import { DomainProblemException } from '../../../../platform/http/domain-problem.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../platform/http/idempotency/index.js';
import { parseRequest } from '../../../../platform/http/request-validation.js';
import type { TransactionScope } from '../../../../platform/transactions/transaction-runner.js';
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
  get(
    context: TenantContext,
    bookingId: string,
    scope: TransactionScope,
  ): Promise<BookingDetail>;
}

const statuses = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  rule_violation: 422,
  forbidden: 403,
} as const;

@Controller('tenants/:tenantId/bookings/:bookingId/cancel')
export class BookingCancellationController {
  constructor(
    @Inject(CANCELLATION_REQUEST_CONTEXT)
    private readonly requestContext: CancellationRequestContext,
    @Inject(CancelBooking) private readonly command: CancelBooking,
    @Inject(CANCELLATION_BOOKING_DETAIL)
    private readonly detail: CancellationBookingDetail,
    @Inject(HTTP_IDEMPOTENCY)
    private readonly idempotency: HttpIdempotency,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancel(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Param('bookingId') rawBookingId: string,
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
    try {
      const result = await this.idempotency.execute({
        context,
        operation: 'bookings.cancel',
        get request() {
          const { key, target } = describeRequest(request);
          // The route template is shared by all bookings.
          return { key, target: JSON.stringify([target, bookingId]) };
        },
        payload: body,
        authorize: () => this.command.requireCrmCancellation(context),
        authorizeInScope: (scope) =>
          this.command.requireCrmCancellationInScope(scope, context),
        run: async (scope) => {
          const input = parseRequest(cancelBookingRequestSchema, body, '');
          await this.command.executeCrmInScope(
            scope,
            context,
            bookingId,
            input,
          );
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
      // PLT-01 cannot replay booking reasons or the late-change notice yet.
      // Convert the refusal after it has rolled back the transaction.
      if (!(error instanceof CancellationRefused)) throw error;
      throw new DomainProblemException(
        statuses[error.code],
        error.reason,
        error.lateChange,
      );
    }
  }
}
