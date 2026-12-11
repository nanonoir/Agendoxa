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
import {
  createCrmBookingWithoutDepositRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from '../modules/identity/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../platform/http/idempotency/index.js';
import { parseRequest } from '../platform/http/request-validation.js';
import {
  throwCrmBookingCreationProblem,
  validateBookingAttendeeName,
} from '../workflows/adapters/in/http/crm-booking-creation-problems.js';
import { CreateCrmBooking } from '../workflows/application/use-cases/create-crm-booking.js';

const createPermission = 'bookings.create';

@Controller('tenants/:tenantId/bookings')
export class CrmBookingCreateController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
    @Inject(CreateCrmBooking) private readonly command: CreateCrmBooking,
  ) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();

    try {
      const result = await this.idempotency.execute({
        context,
        operation: 'bookings.create',
        get request() {
          return describeRequest(request);
        },
        payload: body,
        authorize: () => this.permissions.require(context, createPermission),
        authorizeInScope: (scope) =>
          this.permissions.requireInScope(scope, context, createPermission),
        run: async (scope) => {
          const input = parseRequest(
            createCrmBookingWithoutDepositRequestSchema,
            body,
            '',
          );
          validateBookingAttendeeName(input.attendeeName);
          return {
            status: 201,
            body: await this.command.executeInScope(scope, context, input),
          };
        },
      });
      return result.body;
    } catch (error) {
      throwCrmBookingCreationProblem(error);
    }
  }
}
