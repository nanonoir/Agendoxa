import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import {
  internalNoticeListQuerySchema,
  internalNoticePageSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../../platform/http/request-validation.js';
import { InvalidNoticeCursorError } from '../../../application/ports/internal-notice-store.js';
import { ListInternalNotices } from '../../../application/use-cases/list-internal-notices.js';

export const INTERNAL_NOTICES_REQUEST_CONTEXT = Symbol(
  'INTERNAL_NOTICES_REQUEST_CONTEXT',
);

export interface InternalNoticesRequestContext {
  /** Resolves an active tenant membership from the session (API-DM-07). */
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

/**
 * Authorized CRM query endpoint for internal automatic-booking notices
 * (NOT-01 #117, API-DM-27). Coordinated with OPE-05 (#101).
 *
 * Opt-in composition: not registered by `AppModule` until IAM-02 (#81) and
 * persistent notice storage are wired together.
 */
@Controller('tenants/:tenantId/internal-notices')
export class InternalNoticesController {
  constructor(
    @Inject(ListInternalNotices)
    private readonly listNotices: ListInternalNotices,
    @Inject(INTERNAL_NOTICES_REQUEST_CONTEXT)
    private readonly requestContext: InternalNoticesRequestContext,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Query() rawQuery: Record<string, unknown>,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();

    const query = parseRequest(internalNoticeListQuerySchema, rawQuery, '');
    try {
      const page = await this.listNotices.execute(context, query);
      return internalNoticePageSchema.parse(page);
    } catch (error) {
      if (error instanceof InvalidNoticeCursorError) {
        throw new RequestValidationException([
          { path: '/cursor', message: 'Invalid cursor' },
        ]);
      }
      throw error;
    }
  }
}
