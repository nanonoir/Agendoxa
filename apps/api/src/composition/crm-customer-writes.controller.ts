import {
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  InternalServerErrorException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  applyRestrictionRequestSchema,
  createCustomerRequestSchema,
  customerDetailSchema,
  removeRestrictionRequestSchema,
  restrictionSchema,
  updateCustomerRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import {
  CUSTOMER_RESTRICTIONS,
  CustomerRestrictionRefused,
  type CustomerRestrictions,
} from '../modules/customers/contracts/customer-restrictions.js';
import {
  CUSTOMER_WRITES,
  CustomerWriteRefused,
  type CustomerWrites,
} from '../modules/customers/contracts/customer-writes.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from '../modules/identity/index.js';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
  type TenantContext,
} from '../platform/context/tenant-context.js';
import { ConflictReasonError } from '../platform/errors/conflict-reason.js';
import { DomainProblemException } from '../platform/http/domain-problem.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../platform/http/idempotency/index.js';
import {
  parseRequest,
  RequestValidationException,
} from '../platform/http/request-validation.js';
import type { TransactionScope } from '../platform/transactions/transaction-runner.js';
import { CrmCustomerViews } from './crm-customer-views.js';

const manage = 'customers.manage';
const restrict = 'customers.restrict';

function validateText(value: string | undefined, path: string) {
  if (value !== undefined && (!value.trim() || value.includes('\u0000'))) {
    throw new RequestValidationException([
      { path, message: 'Provide non-blank text without a null character' },
    ]);
  }
}

function translateRefusal(error: unknown): never {
  if (
    error instanceof CustomerWriteRefused ||
    error instanceof CustomerRestrictionRefused
  ) {
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException();
      case 'phone_change_not_supported':
        throw new DomainProblemException(422, error.reason);
      default:
        throw new ConflictReasonError(error.reason);
    }
  }
  throw error;
}

@Controller('tenants/:tenantId/customers')
export class CrmCustomerWritesController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(PERMISSION_CHECKER) private readonly permissions: PermissionChecker,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
    @Inject(CUSTOMER_WRITES) private readonly customers: CustomerWrites,
    @Inject(CUSTOMER_RESTRICTIONS)
    private readonly restrictions: CustomerRestrictions,
    @Inject(CrmCustomerViews) private readonly views: CrmCustomerViews,
  ) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    const receipt = await this.execute(
      request,
      tenantId,
      body,
      'customers.create',
      manage,
      201,
      async (scope, context) => {
        const input = parseRequest(createCustomerRequestSchema, body, '');
        validateText(input.fullName, '/fullName');
        return this.customers.createInScope(scope, context.tenantId, input);
      },
    );
    return this.compose(receipt.tenantId, receipt.body);
  }

  @Patch(':customerId')
  @Header('Cache-Control', 'no-store')
  async update(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ) {
    const receipt = await this.execute(
      request,
      tenantId,
      body,
      'customers.update',
      manage,
      200,
      async (scope, context) => {
        const id = parseRequest(uuidSchema, customerId, '/customerId');
        const input = parseRequest(updateCustomerRequestSchema, body, '');
        validateText(input.fullName, '/fullName');
        return this.customers.updateInScope(scope, context.tenantId, id, input);
      },
    );
    return this.compose(receipt.tenantId, receipt.body);
  }

  @Post(':customerId/restrictions')
  @Header('Cache-Control', 'no-store')
  async apply(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ) {
    const result = await this.execute(
      request,
      tenantId,
      body,
      'customers.restrictions.apply',
      restrict,
      201,
      async (scope, context) => {
        const id = parseRequest(uuidSchema, customerId, '/customerId');
        const input = parseRequest(applyRestrictionRequestSchema, body, '');
        validateText(input.reason, '/reason');
        return restrictionSchema.parse(
          await this.restrictions.applyInScope(scope, context, id, input),
        );
      },
    );
    return restrictionSchema.parse(result.body);
  }

  @Post(':customerId/restrictions/current/removal')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async remove(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ) {
    const result = await this.execute(
      request,
      tenantId,
      body,
      'customers.restrictions.remove',
      restrict,
      200,
      async (scope, context) => {
        const id = parseRequest(uuidSchema, customerId, '/customerId');
        const input = parseRequest(removeRestrictionRequestSchema, body, '');
        validateText(input.reason, '/reason');
        return restrictionSchema.parse(
          await this.restrictions.removeInScope(scope, context, id, input),
        );
      },
    );
    return restrictionSchema.parse(result.body);
  }

  private async compose(tenantId: string, receipt: unknown) {
    try {
      const id = uuidSchema.parse(receipt);
      return customerDetailSchema.parse(await this.views.get(tenantId, id));
    } catch (cause) {
      throw new InternalServerErrorException(
        'Could not compose customer detail after commit',
        { cause },
      );
    }
  }

  private async execute(
    request: Request,
    rawTenantId: string,
    payload: unknown,
    operation: string,
    permission: string,
    status: 200 | 201,
    run: (scope: TransactionScope, context: TenantContext) => Promise<unknown>,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();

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
      authorize: () => this.permissions.require(context, permission),
      authorizeInScope: (scope) =>
        this.permissions.requireInScope(scope, context, permission),
      run: async (scope) => {
        try {
          return { status, body: await run(scope, context) };
        } catch (error) {
          translateRefusal(error);
        }
      },
    });
    return { tenantId, body: result.body };
  }
}
