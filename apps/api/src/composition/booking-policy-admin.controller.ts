import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  bookingPolicyListSchema,
  effectiveBookingPolicyQuerySchema,
  effectiveBookingPolicySchema,
  overridePolicyFieldsSchema,
  resourceAssignmentSchema,
  tenantPolicyFieldsSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request, Response } from 'express';
import { ManageResourceAssignment } from '../modules/bookings/application/use-cases/manage-resource-assignment.js';
import {
  CATALOG_REQUEST_CONTEXT,
  type CatalogRequestContext,
} from '../modules/catalog/adapters/in/http/catalog-admin.controller.js';
import { BookingPolicyAdmin } from '../modules/catalog/application/use-cases/booking-policy-admin.js';
import { CatalogItemNotFoundError } from '../modules/catalog/application/use-cases/catalog-admin.service.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
} from '../platform/context/tenant-context.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
  type IdempotentResult,
} from '../platform/http/idempotency/index.js';
import { parseRequest } from '../platform/http/request-validation.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
  type TransactionScope,
} from '../platform/transactions/transaction-runner.js';

const overrideRoutes = [
  'booking-policies/services/:serviceId',
  'booking-policies/resources/:resourceId',
];

function parseId(value: unknown, path: string) {
  return parseRequest(uuidSchema, value, path).toLowerCase();
}

function overrideTarget(serviceId?: string, resourceId?: string) {
  return serviceId !== undefined
    ? { scope: 'SERVICE' as const, id: parseId(serviceId, '/serviceId') }
    : { scope: 'RESOURCE' as const, id: parseId(resourceId, '/resourceId') };
}

async function mapNotFound<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CatalogItemNotFoundError)
      throw new NotFoundException();
    throw error;
  }
}

@Controller('tenants/:tenantId')
export class BookingPolicyAdminController {
  constructor(
    @Inject(BookingPolicyAdmin) private readonly policies: BookingPolicyAdmin,
    @Inject(ManageResourceAssignment)
    private readonly assignment: ManageResourceAssignment,
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(TRANSACTION_RUNNER)
    private readonly transactions: TransactionRunner,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
  ) {}

  @Get('booking-policies')
  @Header('Cache-Control', 'no-store')
  list(@Req() request: Request, @Param('tenantId') tenantId: string) {
    return this.read(request, tenantId, async (scope, id) =>
      bookingPolicyListSchema.parse(await this.policies.list(scope, id)),
    );
  }

  @Get('booking-policies/effective')
  @Header('Cache-Control', 'no-store')
  preview(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: unknown,
  ) {
    return this.read(request, tenantId, async (scope, id) => {
      const { serviceId, resourceId } = parseRequest(
        effectiveBookingPolicyQuerySchema,
        query,
        '',
      );
      return effectiveBookingPolicySchema.parse(
        await this.policies.preview(scope, {
          tenantId: id,
          serviceId: serviceId.toLowerCase(),
          resourceId: resourceId.toLowerCase(),
        }),
      );
    });
  }

  @Put('booking-policies/tenant')
  replaceTenant(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.policies.replace-tenant',
      body,
      async (scope, id) => ({
        status: 200,
        body: await this.policies.replace(scope, id, {
          scope: 'TENANT',
          fields: parseRequest(tenantPolicyFieldsSchema, body, ''),
        }),
      }),
    );
  }

  @Put(overrideRoutes)
  replaceOverride(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string | undefined,
    @Param('resourceId') resourceId: string | undefined,
    @Body() body: unknown,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.policies.replace-override',
      body,
      async (scope, id) => ({
        status: 200,
        body: await this.policies.replace(scope, id, {
          ...overrideTarget(serviceId, resourceId),
          fields: parseRequest(overridePolicyFieldsSchema, body, ''),
        }),
      }),
    );
  }

  @Delete(overrideRoutes)
  removeOverride(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string | undefined,
    @Param('resourceId') resourceId: string | undefined,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.policies.delete-override',
      undefined,
      async (scope, id) => {
        await this.policies.removeOverride(
          scope,
          id,
          overrideTarget(serviceId, resourceId),
        );
        return { status: 204, body: null };
      },
    );
  }

  @Get('settings/resource-assignment')
  @Header('Cache-Control', 'no-store')
  readAssignment(@Req() request: Request, @Param('tenantId') tenantId: string) {
    return this.read(request, tenantId, async (scope, id) =>
      resourceAssignmentSchema.parse(await this.assignment.read(scope, id)),
    );
  }

  @Put('settings/resource-assignment')
  replaceAssignment(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'bookings.resource-assignment.replace',
      body,
      async (scope, id) => ({
        status: 200,
        body: resourceAssignmentSchema.parse(
          await this.assignment.replace(
            scope,
            id,
            parseRequest(resourceAssignmentSchema, body, ''),
          ),
        ),
      }),
    );
  }

  private async read<T>(
    request: Request,
    tenantId: string,
    run: (scope: TransactionScope, tenantId: string) => Promise<T>,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.permissions.require(context, 'schedule.view');
    return this.transactions.runInTenant(context.tenantId, async (scope) => {
      await this.permissions.requireInScope(scope, context, 'schedule.view');
      return mapNotFound(() => run(scope, context.tenantId));
    });
  }

  private async write(
    request: Request,
    response: Response,
    tenantId: string,
    operation: string,
    payload: unknown,
    run: (
      scope: TransactionScope,
      tenantId: string,
    ) => Promise<IdempotentResult>,
  ) {
    const context = await this.resolve(request, tenantId);
    const result = await this.idempotency.execute({
      context,
      operation,
      get request() {
        const identity = describeRequest(request);
        return {
          ...identity,
          target: JSON.stringify([identity.target, request.path]),
        };
      },
      payload,
      authorize: () => this.permissions.require(context, 'policies.manage'),
      authorizeInScope: (scope) =>
        this.permissions.requireInScope(scope, context, 'policies.manage'),
      run: (scope) => mapNotFound(() => run(scope, context.tenantId)),
    });
    response.setHeader('Cache-Control', 'no-store');
    response.status(result.status);
    return result.body;
  }

  private async resolve(request: Request, rawTenantId: string) {
    const tenantId = parseId(rawTenantId, '/tenantId');
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    return context;
  }
}
