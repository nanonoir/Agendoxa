import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  catalogIdempotencyKeySchema,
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
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  CatalogAdminService,
  CatalogItemNotFoundError,
} from '../../../application/use-cases/catalog-admin.service.js';

export const CATALOG_REQUEST_CONTEXT = Symbol('CATALOG_REQUEST_CONTEXT');

export interface CatalogRequestContext {
  /** Resolves an active membership from the session, with Origin/CSRF checks for writes. */
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

// Register when IAM-02 (#81), PLT-01 (#85) and the tenant guard from RES-01 (#31) are wired.
@Controller('tenants/:tenantId')
export class CatalogAdminController {
  constructor(
    @Inject(CatalogAdminService)
    private readonly catalog: CatalogAdminService,
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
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
  async createService(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) => {
      // PLT-01 (#85) owns replay and conflict handling for this key.
      parseRequest(catalogIdempotencyKeySchema, key, '/Idempotency-Key');
      return this.catalog.createService(
        context,
        parseRequest(createServiceRequestSchema, body, ''),
      );
    });
    return serviceSchema.parse(result);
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
  async createResource(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Headers('idempotency-key') key: unknown,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) => {
      parseRequest(catalogIdempotencyKeySchema, key, '/Idempotency-Key');
      return this.catalog.createResource(
        context,
        parseRequest(createResourceRequestSchema, body, ''),
      );
    });
    return resourceSchema.parse(result);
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

  private async run<T>(
    request: Request,
    rawTenantId: string,
    work: (context: TenantContext) => Promise<T>,
  ): Promise<T> {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    try {
      return await work(context);
    } catch (error) {
      if (error instanceof CatalogItemNotFoundError)
        throw new NotFoundException();
      throw error;
    }
  }
}
