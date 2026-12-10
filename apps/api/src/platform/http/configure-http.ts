import type { IncomingMessage, ServerResponse } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import {
  ProblemDetailsFilter,
  resolveRequestId,
} from './problem-details.filter.js';

// Raw body ceiling above the adapter's maxBodyBytes (1 MiB) so webhook
// verifiers enforce exact byte limits and return 413 deterministically.
const MAX_WEBHOOK_RAW_BYTES = 2 * 1024 * 1024;

type RawBodyRequest = IncomingMessage & {
  body?: unknown;
  rawBody?: Buffer;
  _body?: boolean;
};

function captureWebhookRawBody(
  req: RawBodyRequest,
  res: ServerResponse,
  next: (err?: unknown) => void,
): void {
  if (
    (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') ||
    Buffer.isBuffer(req.rawBody) ||
    req.readableEnded
  ) {
    next();
    return;
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let exceeded = false;

  req.on('data', (chunk: Buffer) => {
    if (exceeded) return;
    totalBytes += chunk.byteLength;
    if (totalBytes > MAX_WEBHOOK_RAW_BYTES) {
      exceeded = true;
      res.statusCode = 413;
      res.setHeader('Content-Type', 'application/problem+json');
      res.setHeader('Cache-Control', 'no-store');
      // Same request ID contract as ProblemDetailsFilter (body and header).
      const requestId = resolveRequestId(req.headers['x-request-id']);
      res.setHeader('X-Request-Id', requestId);
      res.end(
        JSON.stringify({
          type: 'urn:agendoxa:problem:validation',
          title: 'The request body is too large',
          status: 413,
          code: 'validation',
          reason: 'payload_too_large',
          requestId,
        }),
      );
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (exceeded) return;
    const raw = Buffer.concat(chunks);
    req.rawBody = raw;
    req.body = raw;
    req._body = true;
    next();
  });
  req.on('error', (err) => {
    if (!exceeded) next(err);
  });
}

/**
 * HTTP conventions shared by `main.ts` and the HTTP tests, so both serve the
 * same contract: every endpoint under `/api/v1` except `GET /health`
 * (API-DM-03), raw bytes preserved for webhook signature authentication
 * (ADR-0002 / CON-03 §4.1), and errors as problem details (API-DM-09).
 */
export function configureHttp(app: INestApplication): void {
  app.use('/api/v1/webhooks', captureWebhookRawBody);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalFilters(new ProblemDetailsFilter());
}
