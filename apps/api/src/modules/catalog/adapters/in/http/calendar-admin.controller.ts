import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  availabilityExceptionListSchema,
  availabilityExceptionsQuerySchema,
  availabilityExceptionSchema,
  calendarListSchema,
  calendarSchema,
  createAvailabilityExceptionRequestSchema,
  uuidSchema,
  weeklyRulesSchema,
} from '@agendoxa/shared';
import type { Request, Response } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import {
  describeRequest,
  HTTP_IDEMPOTENCY,
  type HttpIdempotency,
  type IdempotentResult,
} from '../../../../../platform/http/idempotency/index.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import {
  CalendarAdminService,
  DELETE_AVAILABILITY_EXCEPTION,
  type DeleteAvailabilityException,
} from '../../../application/use-cases/calendar-admin.service.js';
import { CatalogItemNotFoundError } from '../../../application/use-cases/catalog-admin.service.js';
import {
  CATALOG_REQUEST_CONTEXT,
  type CatalogRequestContext,
} from './catalog-admin.controller.js';

const parseId = (value: string, path: string) =>
  parseRequest(uuidSchema, value, path).toLowerCase();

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
export class CalendarAdminController {
  constructor(
    @Inject(CalendarAdminService)
    private readonly calendars: CalendarAdminService,
    @Inject(CATALOG_REQUEST_CONTEXT)
    private readonly requestContext: CatalogRequestContext,
    @Inject(HTTP_IDEMPOTENCY) private readonly idempotency: HttpIdempotency,
    @Inject(DELETE_AVAILABILITY_EXCEPTION)
    private readonly removeException: DeleteAvailabilityException,
  ) {}

  @Get('calendars')
  @Header('Cache-Control', 'no-store')
  async listCalendars(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.calendars.requireView(context);
    return calendarListSchema.parse(
      await this.calendars.listCalendars(context),
    );
  }

  @Get('calendars/:calendarId/rules')
  @Header('Cache-Control', 'no-store')
  async getRules(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('calendarId') calendarId: string,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.calendars.requireView(context);
    return mapNotFound(async () =>
      weeklyRulesSchema.parse(
        await this.calendars.listRules(
          context,
          parseId(calendarId, '/calendarId'),
        ),
      ),
    );
  }

  @Get('availability-exceptions')
  @Header('Cache-Control', 'no-store')
  async listExceptions(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: unknown,
  ) {
    const context = await this.resolve(request, tenantId);
    await this.calendars.requireView(context);
    return mapNotFound(async () =>
      availabilityExceptionListSchema.parse(
        await this.calendars.listExceptions(
          context,
          parseRequest(availabilityExceptionsQuerySchema, query, ''),
        ),
      ),
    );
  }

  @Put('resources/:resourceId/calendar')
  ensureCalendar(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('resourceId') resourceId: string,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.calendars.ensure',
      undefined,
      async (scope, context) => {
        const { created, calendar } =
          await this.calendars.ensureResourceCalendar(
            scope,
            context,
            parseId(resourceId, '/resourceId'),
          );
        return {
          status: created ? 201 : 200,
          body: calendarSchema.parse(calendar),
        };
      },
    );
  }

  @Delete('resources/:resourceId/calendar')
  deleteCalendar(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('resourceId') resourceId: string,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.calendars.delete',
      undefined,
      async (scope, context) => {
        await this.calendars.deleteResourceCalendar(
          scope,
          context,
          parseId(resourceId, '/resourceId'),
        );
        return { status: 204, body: null };
      },
    );
  }

  @Put('calendars/:calendarId/rules')
  replaceRules(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('calendarId') calendarId: string,
    @Body() body: unknown,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.calendars.replaceRules',
      body,
      async (scope, context) => {
        const rules = await this.calendars.replaceRules(
          scope,
          context,
          parseId(calendarId, '/calendarId'),
          parseRequest(weeklyRulesSchema, body, ''),
        );
        return { status: 200, body: rules };
      },
    );
  }

  @Post('availability-exceptions')
  createException(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.exceptions.create',
      body,
      async (scope, context) => {
        const item = await this.calendars.createException(
          scope,
          context,
          parseRequest(createAvailabilityExceptionRequestSchema, body, ''),
        );
        return { status: 201, body: availabilityExceptionSchema.parse(item) };
      },
    );
  }

  @Delete('availability-exceptions/:exceptionId')
  deleteException(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('tenantId') tenantId: string,
    @Param('exceptionId') exceptionId: string,
  ) {
    return this.write(
      request,
      response,
      tenantId,
      'catalog.exceptions.delete',
      undefined,
      async (scope, context) => {
        await this.removeException(
          scope,
          context,
          parseId(exceptionId, '/exceptionId'),
        );
        return { status: 204, body: null };
      },
    );
  }

  private async write(
    request: Request,
    response: Response,
    tenantId: string,
    operation: string,
    payload: unknown,
    run: (
      scope: TransactionScope,
      context: TenantContext,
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
      authorize: () => this.calendars.requireManage(context),
      authorizeInScope: (scope) =>
        this.calendars.requireManageInScope(scope, context),
      run: (scope) => mapNotFound(() => run(scope, context)),
    });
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
