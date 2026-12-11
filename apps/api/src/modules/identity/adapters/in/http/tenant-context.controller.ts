import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Req,
} from '@nestjs/common';
import {
  tenantContextViewSchema,
  uuidSchema,
  type TenantContextView,
} from '@agendoxa/shared';
import type { Request } from 'express';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  TENANT_CONTEXT_READER,
  type TenantContextReader,
} from '../../../application/ports.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from './tenant-request-context.js';

/**
 * `GET /tenants/{tenantId}/me` (CON-02 §7.1): the actor's role and effective
 * permissions, for showing allowed actions. The backend still checks every
 * request. It uses the one session and membership resolution of the module, so
 * every outcome is the shared one: 401, 404 for a tenant the actor cannot see,
 * and 503 (never 401) when the stores cannot answer.
 */
@Controller('tenants/:tenantId/me')
export class TenantContextController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(TENANT_CONTEXT_READER)
    private readonly reader: TenantContextReader,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async current(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
  ): Promise<TenantContextView> {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    // Revoked between the two reads: the same answer as an unseen tenant.
    const view = await this.reader.describe(context);
    if (!view) throw new NotFoundException();
    return tenantContextViewSchema.parse(view);
  }
}
