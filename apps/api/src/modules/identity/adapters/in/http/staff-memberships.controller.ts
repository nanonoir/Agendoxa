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
  staffMembershipListSchema,
  staffMembershipSchema,
  updateStaffMembershipRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import {
  StaffMembershipNotFoundError,
  StaffMemberships,
} from '../../../application/staff-memberships.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from './tenant-request-context.js';

/**
 * Admin-only membership administration (IAM-04, CON-02 §7.1). The same one
 * `TenantRequestContext` as the role routes; the Admin authority is read fresh
 * before any input is validated and rechecked by `MembershipCommands` inside
 * its guarded transaction. There is no route to create a membership.
 */
@Controller('tenants/:tenantId/memberships')
export class StaffMembershipsController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(StaffMemberships) private readonly staff: StaffMemberships,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: Request, @Param('tenantId') tenantId: string) {
    const context = await this.resolve(request, tenantId);
    return staffMembershipListSchema.parse(await this.staff.list(context));
  }

  @Patch(':membershipId')
  @Header('Cache-Control', 'no-store')
  async update(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Body() body: unknown,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.staff.requireAdmin(context);
    const id = parseRequest(
      uuidSchema,
      membershipId,
      '/membershipId',
    ).toLowerCase();
    const change = parseRequest(updateStaffMembershipRequestSchema, body, '');
    try {
      return staffMembershipSchema.parse(
        await this.staff.update(context, id, change),
      );
    } catch (error) {
      if (error instanceof StaffMembershipNotFoundError) {
        throw new NotFoundException();
      }
      throw error;
    }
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
