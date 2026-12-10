import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Req,
} from '@nestjs/common';
import {
  tenantProfileSchema,
  updateTenantProfileRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  TenantProfileNotFoundError,
  TenantProfiles,
} from '../../../application/tenant-profiles.js';

export const TENANT_PROFILE_REQUEST_CONTEXT = Symbol(
  'TENANT_PROFILE_REQUEST_CONTEXT',
);

export interface TenantProfileRequestContext {
  /** An active membership from the session, with Origin/CSRF checks for writes. */
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

async function mapNotFound<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TenantProfileNotFoundError) {
      throw new NotFoundException();
    }
    throw error;
  }
}

// Not registered by `AppModule`: the explicit composition above `identity`
// binds the request context and the permission checker (IAM-05).
@Controller('tenants/:tenantId')
export class TenantProfileController {
  constructor(
    @Inject(TenantProfiles) private readonly profiles: TenantProfiles,
    @Inject(TENANT_PROFILE_REQUEST_CONTEXT)
    private readonly requestContext: TenantProfileRequestContext,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@Req() request: Request, @Param('tenantId') rawTenantId: string) {
    const context = await this.resolve(request, rawTenantId);
    return tenantProfileSchema.parse(
      await mapNotFound(() => this.profiles.get(context)),
    );
  }

  @Patch()
  @Header('Cache-Control', 'no-store')
  async update(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Body() body: unknown,
  ) {
    const context = await this.resolve(request, rawTenantId);
    await this.profiles.requireManage(context);
    const patch = parseRequest(updateTenantProfileRequestSchema, body, '');
    return tenantProfileSchema.parse(
      await mapNotFound(() => this.profiles.update(context, patch)),
    );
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
