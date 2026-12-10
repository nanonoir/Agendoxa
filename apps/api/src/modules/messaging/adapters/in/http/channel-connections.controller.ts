// Private CRM HTTP controller for WhatsApp channel connections (MSG-04 #113, CFG-06).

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
  Req,
} from '@nestjs/common';
import {
  channelConnectionListSchema,
  channelConnectionSchema,
  channelQrChallengeSchema,
  createChannelConnectionRequestSchema,
  rotateWebhookSecretRequestSchema,
  rotateWebhookSecretResponseSchema,
  updateChannelConnectionRequestSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import { ChannelConnectionsService } from '../../../application/use-cases/channel-connections.service.js';
import {
  MESSAGING_REQUEST_CONTEXT,
  rethrowAsHttpProblem,
  type MessagingRequestContext,
} from './messaging-request-context.js';

@Controller('tenants/:tenantId/channel-connections')
export class ChannelConnectionsController {
  constructor(
    @Inject(ChannelConnectionsService)
    private readonly connections: ChannelConnectionsService,
    @Inject(MESSAGING_REQUEST_CONTEXT)
    private readonly requestContext: MessagingRequestContext,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async listConnections(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.listConnections(context),
    );
    return channelConnectionListSchema.parse(result);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  async createConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.createConnection(
        context,
        parseRequest(createChannelConnectionRequestSchema, body, ''),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Get(':connectionId')
  @Header('Cache-Control', 'no-store')
  async getConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.getConnection(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Patch(':connectionId')
  @Header('Cache-Control', 'no-store')
  async updateConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.updateConnection(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
        parseRequest(updateChannelConnectionRequestSchema, body, ''),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Post(':connectionId/pause')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pauseConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.pauseConnection(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Post(':connectionId/resume')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async resumeConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.resumeConnection(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Post(':connectionId/retire')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async retireConnection(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.retireConnection(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
      ),
    );
    return channelConnectionSchema.parse(result);
  }

  @Post(':connectionId/qr')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async requestQr(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.connections.requestQrChallenge(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
      ),
    );
    return channelQrChallengeSchema.parse(result);
  }

  @Post(':connectionId/rotate-webhook-secret')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async rotateWebhookSecret(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
    @Body() body: unknown,
  ) {
    const parsedBody =
      body === undefined || body === null
        ? {}
        : parseRequest(rotateWebhookSecretRequestSchema, body, '');
    const result = await this.run(request, tenantId, (context) =>
      this.connections.rotateWebhookSecret(
        context,
        parseRequest(uuidSchema, connectionId, '/connectionId'),
        parsedBody.overlapMinutes,
      ),
    );
    return rotateWebhookSecretResponseSchema.parse(result);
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
