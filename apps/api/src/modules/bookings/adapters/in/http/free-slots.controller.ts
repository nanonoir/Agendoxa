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
  freeSlotListSchema,
  freeSlotsQuerySchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import {
  PERMISSION_CHECKER,
  type PermissionChecker,
  type TenantContext,
} from '../../../../../platform/context/tenant-context.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../../platform/http/request-validation.js';
import {
  AVAILABILITY_READER,
  type AvailabilityReader,
} from '../../../contracts/availability-reader.js';

export const FREE_SLOTS_REQUEST_CONTEXT = Symbol('FREE_SLOTS_REQUEST_CONTEXT');

export interface FreeSlotsRequestContext {
  resolve(request: Request, tenantId: string): Promise<TenantContext>;
}

// Register with real tenant context and permissions in IAM-02.
@Controller('tenants/:tenantId/free-slots')
export class FreeSlotsController {
  constructor(
    @Inject(FREE_SLOTS_REQUEST_CONTEXT)
    private readonly requestContext: FreeSlotsRequestContext,
    @Inject(PERMISSION_CHECKER)
    private readonly permissions: PermissionChecker,
    @Inject(AVAILABILITY_READER)
    private readonly availability: AvailabilityReader,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async listFreeSlots(
    @Req() request: Request,
    @Param('tenantId') rawTenantId: string,
    @Query() rawQuery: unknown,
  ) {
    const tenantId = parseRequest(
      uuidSchema,
      rawTenantId,
      '/tenantId',
    ).toLowerCase();
    const context = await this.requestContext.resolve(request, tenantId);
    if (context.tenantId !== tenantId) throw new NotFoundException();
    await this.permissions.require(context, 'schedule.view');

    const { serviceId, resourceId, from, to } = parseRequest(
      freeSlotsQuerySchema,
      rawQuery,
      '',
    );
    const result = await this.availability.findFreeSlots(
      { kind: 'crm', context },
      {
        serviceId,
        from,
        to,
        resource: resourceId
          ? { mode: 'SPECIFIC', resourceId }
          : { mode: 'ANY' },
      },
    );
    if (result.kind === 'refused') {
      if (
        result.reason === 'range_too_large' ||
        result.reason === 'invalid_query'
      ) {
        throw new RequestValidationException(
          [],
          result.reason === 'range_too_large' ? result.reason : undefined,
        );
      }
      throw new NotFoundException();
    }
    return freeSlotListSchema.parse({
      serviceId: result.serviceId,
      items: result.items.map(({ resourceId, startAt, endAt }) => ({
        resourceId,
        startAt,
        endAt,
      })),
    });
  }
}
