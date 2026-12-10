// Production authenticated WAHA webhook controller (MSG-05 #114, ADR-0002, CON-03 §4.1).
// Receives exact unparsed raw bytes via `express.raw` configured in `configureHttp`.

import { Controller, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { DomainProblemException } from '../../../../../platform/http/domain-problem.js';
import type { WebhookHeaders } from '../../../application/ports/messaging-transport.port.js';
import { WebhookIntakeService } from '../../../application/use-cases/webhook-intake.service.js';

function extractRawBody(req: Request): Uint8Array {
  const rawBody = (req as Request & { rawBody?: unknown }).rawBody;
  if (Buffer.isBuffer(rawBody)) {
    return new Uint8Array(
      rawBody.buffer,
      rawBody.byteOffset,
      rawBody.byteLength,
    );
  }
  const body: unknown = req.body;
  if (Buffer.isBuffer(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  if (typeof body === 'string') {
    return new TextEncoder().encode(body);
  }
  return new Uint8Array(0);
}

function extractHeaders(req: Request): WebhookHeaders {
  const headers: Record<string, string | readonly string[] | undefined> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    headers[key.toLowerCase()] = value;
  }
  return headers;
}

@Controller('webhooks/waha')
export class WahaWebhookController {
  constructor(
    @Inject(WebhookIntakeService)
    private readonly intake: WebhookIntakeService,
  ) {}

  @Post(':connectionId')
  @HttpCode(200)
  async receiveWahaWebhook(
    @Param('connectionId') connectionId: string,
    @Req() request: Request,
  ) {
    const result = await this.intake.handleWahaWebhook({
      connectionId,
      rawBody: extractRawBody(request),
      headers: extractHeaders(request),
    });

    if (result.httpStatus !== 200) {
      throw new DomainProblemException(result.httpStatus, result.reason);
    }

    return { ok: true, outcome: result.outcome };
  }
}
