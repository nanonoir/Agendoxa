import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import {
  createStaffRoleRequestSchema,
  replaceStaffRolePermissionsRequestSchema,
  staffPermissionListSchema,
  staffRoleListSchema,
  staffRoleSchema,
  updateStaffRoleRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request, Response } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
} from '../../../../../platform/http/idempotency/index.js';
import {
  parseRequest,
  RequestValidationException,
} from '../../../../../platform/http/request-validation.js';
import {
  StaffPermissionKeysError,
  StaffRoleNotFoundError,
  StaffRoles,
} from '../../../application/staff-roles.js';
import {
  TENANT_REQUEST_CONTEXT,
  type TenantRequestContext,
} from './tenant-request-context.js';

/** Owner errors that are answers: a missing role, keys outside the catalog. */
async function mapAnswers<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StaffRoleNotFoundError) throw new NotFoundException();
    if (error instanceof StaffPermissionKeysError) {
      throw new RequestValidationException(
        error.indexes.map((index) => ({
          path: `/permissions/${index}`,
          message: 'Unknown or non-delegable permission key',
        })),
      );
    }
    throw error;
  }
}

/**
 * Admin-only role administration (IAM-04, CON-02 §7.1). The session, tenant and
 * membership come from the one `TenantRequestContext` of the module; the Admin
 * authority is read fresh by role system key, before the write and again inside
 * its guarded transaction. Only registered with the session routes.
 */
@Controller('tenants/:tenantId')
export class StaffRolesController {
  constructor(
    @Inject(TENANT_REQUEST_CONTEXT)
    private readonly requestContext: TenantRequestContext,
    @Inject(StaffRoles) private readonly staff: StaffRoles,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
  ) {}

  @Get('permissions')
  @Header('Cache-Control', 'no-store')
  async listPermissions(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const context = await this.resolve(request, tenantId);
    return staffPermissionListSchema.parse(
      await this.staff.listPermissions(context),
    );
  }

  @Get('roles')
  @Header('Cache-Control', 'no-store')
  async listRoles(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const context = await this.resolve(request, tenantId);
    return staffRoleListSchema.parse(await this.staff.listRoles(context));
  }

  /**
   * A creation POST (API-DM-10, PLT-01): the effect, its audit event and the
   * replay record commit together; a replay returns the recorded answer.
   */
  @Post('roles')
  async createRole(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    const context = await this.resolve(request, tenantId);
    const result = await this.idempotency.execute({
      context,
      operation: 'identity.roles.create',
      // Defer key/target validation until execute has checked Admin authority.
      get request() {
        return describeRequest(request);
      },
      payload: body,
      authorize: () => this.staff.requireAdmin(context),
      authorizeInScope: (scope) =>
        this.staff.requireAdminInScope(scope, context),
      run: async (scope) => ({
        status: 201,
        body: staffRoleSchema.parse(
          await this.staff.createInScope(
            scope,
            context,
            parseRequest(createStaffRoleRequestSchema, body, '').name,
          ),
        ),
      }),
    });
    response.status(result.status).setHeader('Cache-Control', 'no-store');
    return result.body;
  }

  @Patch('roles/:roleId')
  @Header('Cache-Control', 'no-store')
  async renameRole(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('roleId') roleId: string,
    @Body() body: unknown,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.staff.requireAdmin(context);
    const id = parseRequest(uuidSchema, roleId, '/roleId').toLowerCase();
    const { name } = parseRequest(updateStaffRoleRequestSchema, body, '');
    return staffRoleSchema.parse(
      await mapAnswers(() => this.staff.rename(context, id, name)),
    );
  }

  @Put('roles/:roleId/permissions')
  @Header('Cache-Control', 'no-store')
  async replacePermissions(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('roleId') roleId: string,
    @Body() body: unknown,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.staff.requireAdmin(context);
    const id = parseRequest(uuidSchema, roleId, '/roleId').toLowerCase();
    const { permissions } = parseRequest(
      replaceStaffRolePermissionsRequestSchema,
      body,
      '',
    );
    return staffRoleSchema.parse(
      await mapAnswers(() =>
        this.staff.replacePermissions(context, id, permissions),
      ),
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
