import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  catalogIncludeInactiveSchema,
  createResourceRequestSchema,
  createServiceRequestSchema,
  resourceListSchema,
  resourceSchema,
  serviceListSchema,
  serviceSchema,
  updateResourceRequestSchema,
  updateServiceRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request, Response } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../../platform/http/idempotency/index.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  CatalogAdminService,
  CatalogItemNotFoundError,
} from '../../../application/use-cases/catalog-admin.service.js';

export const CATALOG_REQUEST_CONTEXT = Symbol('CATALOG_REQUEST_CONTEXT');

export interface CatalogRequestContext {
  /** Resolves an active membership from the session, with Origin/CSRF checks for writes. */
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

/** An answer of the command's owner, so it can be recorded and replayed. */
async function mapNotFound<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CatalogItemNotFoundError)
      throw new NotFoundException();
    throw error;
  }
}

// Not registered by `AppModule`: the explicit composition provides the context
// (IAM-02), the catalog service and `HTTP_IDEMPOTENCY` (PLT-01).
@Controller('tenants/:tenantId')
export class CatalogAdminController {
  constructor(
    @Inject(CatalogAdminService)
    private readonly catalog: CatalogAdminService,
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
    @Inject(HTTP_IDEMPOTENCY)
    private readonly idempotency: HttpIdempotency,
  ) {}

  @Get('services')
  @Header('Cache-Control', 'no-store')
  async listServices(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query('includeInactive') includeInactive: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.listServices(
        context,
        parseRequest(
          catalogIncludeInactiveSchema,
          includeInactive,
          '/includeInactive',
        ),
      ),
    );
    return serviceListSchema.parse(result);
  }

  @Post('services')
  createService(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    return this.runKeyed(
      request,
      response,
      tenantId,
      'catalog.services.create',
      body,
      async (scope, context) =>
        serviceSchema.parse(
          await this.catalog.createServiceInScope(
            scope,
            context,
            parseRequest(createServiceRequestSchema, body, ''),
          ),
        ),
    );
  }

  @Get('services/:serviceId')
  @Header('Cache-Control', 'no-store')
  async getService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.getService(
        context,
        parseRequest(uuidSchema, serviceId, '/serviceId'),
      ),
    );
    return serviceSchema.parse(result);
  }

  @Patch('services/:serviceId')
  async updateService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.updateService(
        context,
        parseRequest(uuidSchema, serviceId, '/serviceId'),
        parseRequest(updateServiceRequestSchema, body, ''),
      ),
    );
    return serviceSchema.parse(result);
  }

  @Get('resources')
  @Header('Cache-Control', 'no-store')
  async listResources(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query('includeInactive') includeInactive: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.listResources(
        context,
        parseRequest(
          catalogIncludeInactiveSchema,
          includeInactive,
          '/includeInactive',
        ),
      ),
    );
    return resourceListSchema.parse(result);
  }

  @Post('resources')
  createResource(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    return this.runKeyed(
      request,
      response,
      tenantId,
      'catalog.resources.create',
      body,
      async (scope, context) =>
        resourceSchema.parse(
          await this.catalog.createResourceInScope(
            scope,
            context,
            parseRequest(createResourceRequestSchema, body, ''),
          ),
        ),
    );
  }

  @Get('resources/:resourceId')
  @Header('Cache-Control', 'no-store')
  async getResource(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('resourceId') resourceId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.getResource(
        context,
        parseRequest(uuidSchema, resourceId, '/resourceId'),
      ),
    );
    return resourceSchema.parse(result);
  }

  @Patch('resources/:resourceId')
  async updateResource(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('resourceId') resourceId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.updateResource(
        context,
        parseRequest(uuidSchema, resourceId, '/resourceId'),
        parseRequest(updateResourceRequestSchema, body, ''),
      ),
    );
    return resourceSchema.parse(result);
  }

  @Get('services/:serviceId/resources')
  @Header('Cache-Control', 'no-store')
  async listServiceResources(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.catalog.listServiceResources(
        context,
        parseRequest(uuidSchema, serviceId, '/serviceId'),
      ),
    );
    return resourceListSchema.parse(result);
  }

  @Put('services/:serviceId/resources/:resourceId')
  @HttpCode(204)
  linkServiceResource(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
    @Param('resourceId') resourceId: string,
  ) {
    return this.run(request, tenantId, (context) =>
      this.catalog.linkServiceResource(
        context,
        parseRequest(uuidSchema, serviceId, '/serviceId'),
        parseRequest(uuidSchema, resourceId, '/resourceId'),
      ),
    );
  }

  @Delete('services/:serviceId/resources/:resourceId')
  @HttpCode(204)
  unlinkServiceResource(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('serviceId') serviceId: string,
    @Param('resourceId') resourceId: string,
  ) {
    return this.run(request, tenantId, (context) =>
      this.catalog.unlinkServiceResource(
        context,
        parseRequest(uuidSchema, serviceId, '/serviceId'),
        parseRequest(uuidSchema, resourceId, '/resourceId'),
      ),
    );
  }

  /**
   * A creation POST (API-DM-10): same session and tenant resolution as `run`,
   * then one transaction that holds the effect and its replay record. The
   * command answers `201`; a replay answers the recorded status and body.
   */
  private async runKeyed(
    request: Request,
    response: Response,
    rawTenantId: string,
    operation: string,
    payload: unknown,
    effect: (
      scope: TransactionScope,
      context: TenantContext,
    ) => Promise<unknown>,
  ): Promise<unknown> {
    const context = await this.resolve(request, rawTenantId);
    const result = await this.idempotency.execute({
      context,
      operation,
      request: describeRequest(request),
      payload,
      authorize: () => this.catalog.requireManage(context),
      authorizeInScope: (scope) =>
        this.catalog.requireManageInScope(scope, context),
      run: async (scope) => ({
        status: 201,
        body: await mapNotFound(() => effect(scope, context)),
      }),
    });
    response.status(result.status);
    return result.body;
  }

  private async run<T>(
    request: Request,
    rawTenantId: string,
    work: (context: TenantContext) => Promise<T>,
  ): Promise<T> {
    const context = await this.resolve(request, rawTenantId);
    return mapNotFound(() => work(context));
  }

  private async resolve(
    request: Request,
    rawTenantId: string,
  ): Promise<TenantContext> {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    return context;
  }
}
