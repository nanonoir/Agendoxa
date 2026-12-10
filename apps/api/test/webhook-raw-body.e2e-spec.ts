import { Controller, Post, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { problemSchema } from '@agendoxa/shared';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureHttp } from '../src/platform/http/configure-http.js';

@Controller('webhooks/probe')
class WebhookProbeController {
  @Post()
  receive(): { ok: true } {
    return { ok: true };
  }
}

const oversizedBody = Buffer.alloc(2 * 1024 * 1024 + 1, 'a');

describe('Webhook raw-body ceiling over HTTP', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [WebhookProbeController],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureHttp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('answers 413 with a generated request ID in body and X-Request-Id header', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/webhooks/probe')
      .set('Content-Type', 'application/octet-stream')
      .send(oversizedBody)
      .ok(() => true);

    expect(response.status).toBe(413);
    expect(response.headers['content-type']).toMatch(
      /application\/problem\+json/,
    );
    expect(response.headers['cache-control']).toBe('no-store');
    const problem = problemSchema.parse(JSON.parse(response.text));
    expect(problem).toMatchObject({
      status: 413,
      code: 'validation',
      reason: 'payload_too_large',
    });
    expect(problem.requestId).not.toBe('00000000-0000-4000-8000-000000000000');
    expect(response.headers['x-request-id']).toBe(problem.requestId);
  });

  it('echoes a well-formed incoming X-Request-Id', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/webhooks/probe')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Request-Id', 'req_webhook_01')
      .send(oversizedBody)
      .ok(() => true);

    expect(response.status).toBe(413);
    expect(response.headers['x-request-id']).toBe('req_webhook_01');
    expect(JSON.parse(response.text)).toMatchObject({
      requestId: 'req_webhook_01',
    });
  });

  it('replaces a malformed incoming X-Request-Id', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/webhooks/probe')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Request-Id', 'not valid!')
      .send(oversizedBody)
      .ok(() => true);

    expect(response.status).toBe(413);
    const problem = problemSchema.parse(JSON.parse(response.text));
    expect(problem.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(problem.requestId).not.toBe('00000000-0000-4000-8000-000000000000');
    expect(response.headers['x-request-id']).toBe(problem.requestId);
  });

  it('accepts a body under the ceiling', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/webhooks/probe')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('{}'))
      .expect(201);
  });
});
