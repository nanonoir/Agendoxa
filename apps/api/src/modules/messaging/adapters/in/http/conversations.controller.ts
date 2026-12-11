// Private CRM HTTP controller for conversations inbox, message history, and
// manual WhatsApp replies (MSG-06 #115, OPE-05).

import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  conversationListQuerySchema,
  conversationPageSchema,
  conversationSummarySchema,
  messageListQuerySchema,
  messagePageSchema,
  messagingIdempotencyKeySchema,
  sendManualMessageRequestSchema,
  sendManualMessageResponseSchema,
  uuidSchema,
} from '@agendoxa/shared';
import type { Request } from 'express';
import type { TenantContext } from '../../../../../platform/context/tenant-context.js';
import { parseRequest } from '../../../../../platform/http/request-validation.js';
import { ConversationsService } from '../../../application/use-cases/conversations.service.js';
import {
  MESSAGING_REQUEST_CONTEXT,
  rethrowAsHttpProblem,
  type MessagingRequestContext,
} from './messaging-request-context.js';

@Controller('tenants/:tenantId/conversations')
export class ConversationsController {
  constructor(
    @Inject(ConversationsService)
    private readonly conversations: ConversationsService,
    @Inject(MESSAGING_REQUEST_CONTEXT)
    private readonly requestContext: MessagingRequestContext,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async listConversations(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.conversations.listConversations(
        context,
        parseRequest(conversationListQuerySchema, query, ''),
      ),
    );
    return conversationPageSchema.parse(result);
  }

  @Get(':conversationId')
  @Header('Cache-Control', 'no-store')
  async getConversation(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.conversations.getConversation(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
      ),
    );
    return conversationSummarySchema.parse(result);
  }

  @Get(':conversationId/messages')
  @Header('Cache-Control', 'no-store')
  async listMessages(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.conversations.listMessages(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
        parseRequest(messageListQuerySchema, query, ''),
      ),
    );
    return messagePageSchema.parse(result);
  }

  @Post(':conversationId/messages')
  @Header('Cache-Control', 'no-store')
  async sendManualMessage(
    @Req() request: Request,
    @Param('tenantId') tenantId: string,
    @Param('conversationId') conversationId: string,
    @Headers('idempotency-key') rawIdempotencyKey: unknown,
    @Body() body: unknown,
  ) {
    const result = await this.run(request, tenantId, (context) =>
      this.conversations.sendManualMessage(
        context,
        parseRequest(uuidSchema, conversationId, '/conversationId'),
        parseRequest(sendManualMessageRequestSchema, body, ''),
        parseRequest(
          messagingIdempotencyKeySchema,
          rawIdempotencyKey,
          '/Idempotency-Key',
        ),
      ),
    );
    return sendManualMessageResponseSchema.parse(result);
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
