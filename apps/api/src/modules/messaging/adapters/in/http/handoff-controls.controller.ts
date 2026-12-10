// Private CRM HTTP controller for global AI settings, per-connection controls,
// conversation takeover/handback, and ambiguity clearance (MSG-07 #116, CFG-06, OPE-05).

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  channelConnectionSchema,
  clearAmbiguityRequestSchema,
  conversationControlStateSchema,
  handbackConversationRequestSchema,
  takeoverConversationRequestSchema,
  tenantAiSettingsSchema,
  updateChannelConnectionControlsRequestSchema,
  updateTenantAiSettingsRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import { HandoffControlsService } from '../../../application/use-cases/handoff-controls.service.js';
import {
  MESSAGING_REQUEST_CONTEXT,
  rethrowAsHttpProblem,
  type MessagingRequestContext,
} from './messaging-request-context.js';

@Controller('tenants/:tenantId')
export class HandoffControlsController {
  constructor(
    @Inject(HandoffControlsService)
    private readonly controls: HandoffControlsService,
    @Inject(MESSAGING_REQUEST_CONTEXT)
    private readonly requestContext: MessagingRequestContext,
  ) {}

  @Get('settings/ai')
  @Header('Cache-Control', 'no-store')
  async getTenantAiSettings(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.controls.getTenantAiSettings(context),
    );
    return tenantAiSettingsSchema.parse(result);
  }

  @Put('settings/ai')
  @Header('Cache-Control', 'no-store')
  async updateTenantAiSettings(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.controls.updateTenantAiSettings(
        context,
        parseRequest(updateTenantAiSettingsRequestSchema, body, ''),
      ),
    );
    return tenantAiSettingsSchema.parse(result);
  }

  @Patch('channel-connections/:connectionId/controls')
  @Header('Cache-Control', 'no-store')
  async updateConnectionControls(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.controls.updateConnectionControls(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
        parseRequest(updateChannelConnectionControlsRequestSchema, body, ''),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Post('conversations/:conversationId/takeover')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async takeoverConversation(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const payload = body === undefined || body === null ? {} : body;
    const result = await this.run(request, tenantId, (context) =>
      this.controls.takeoverConversation(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
        parseRequest(takeoverConversationRequestSchema, payload, ''),
      ),
    );
    return conversationControlStateSchema.parse(result);
  }

  @Post('conversations/:conversationId/handback')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async handbackConversation(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const payload = body === undefined || body === null ? {} : body;
    const result = await this.run(request, tenantId, (context) =>
      this.controls.handbackConversation(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
        parseRequest(handbackConversationRequestSchema, payload, ''),
      ),
    );
    return conversationControlStateSchema.parse(result);
  }

  @Post('conversations/:conversationId/ambiguity/clear')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async clearAmbiguity(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Body() body: unknown,
  ) {
    const payload = body === undefined || body === null ? {} : body;
    const result = await this.run(request, tenantId, (context) =>
      this.controls.clearAmbiguitySuspension(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
        parseRequest(clearAmbiguityRequestSchema, payload, ''),
      ),
    );
    return conversationControlStateSchema.parse(result);
  }

  private async run<T>(
    request: Request,
    tenantId: string,
    work: (context: TenantContext) => Promise<T>,
  ): Promise<T> {
    try {
      const context = await this.requestContext.resolve(request, tenantId);
      return await work(context);
    } catch (error) {
      rethrowAsHttpProblem(error);
    }
  }
}
