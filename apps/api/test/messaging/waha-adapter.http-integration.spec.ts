// Simulated-HTTP integration tests for the concrete WAHA/GOWS adapters
// (`WahaMessagingTransportAdapter`, `WahaSessionLifecycleAdapter`,
// `WahaPresenceAdapter`) against a real loopback `node:http` mock server
// (MSG-03 #112, I4).

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
  computeWahaWebhookHmacSha512,
} from '../../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import {
  InMemoryWebhookSecretResolver,
  validateWahaAdapterConfig,
} from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WahaHttpClient } from '../../src/modules/messaging/adapters/out/waha/waha-http.client.js';
import { WahaMessagingTransportAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-messaging-transport.adapter.js';
import { WAHA_PINNED_ENGINE } from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import { WahaPresenceAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-presence.adapter.js';
import { WahaSessionLifecycleAdapter } from '../../src/modules/messaging/adapters/out/waha/waha-session-lifecycle.adapter.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  normalizationAndTransportFixtures,
  webhookAuthenticationFixtures,
} from '../conformance/messaging-transport.fixtures.js';
import {
  TIMELOCK_ENDS_AT,
  wahaSendErrorBody,
  wahaTimelock,
} from './waha-restriction.fixtures.js';

const encoder = new TextEncoder();

interface MockRequestRecord {
  readonly method: string;
  readonly url: string;
  readonly apiKey: string | string[] | undefined;
  readonly bodyText: string;
}

type MockRouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  bodyText: string,
) => void;

async function startMockWahaServer(handler: MockRouteHandler): Promise<{
  readonly server: Server;
  readonly baseUrl: string;
  readonly requests: MockRequestRecord[];
}> {
  const requests: MockRequestRecord[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        apiKey: req.headers['x-api-key'],
        bodyText,
      });
      handler(req, res, bodyText);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
  };
}

describe('WAHA/GOWS adapters · simulated HTTP integration (MSG-03 I4)', () => {
  const openServers: Server[] = [];

  afterEach(async () => {
    while (openServers.length > 0) {
      const server = openServers.pop();
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });

  function createHarness(
    baseUrl: string,
    overrides: {
      readonly timeoutMs?: number;
      readonly inboundMediaDownload?: boolean;
      readonly statusRecovery?: boolean;
    } = {},
  ) {
    const apiKey = 'waha-outbound-integration-key';
    const webhookSecret = 'waha-inbound-hmac-integration-secret';
    const config = validateWahaAdapterConfig({
      baseUrl,
      apiKey,
      timeoutMs: overrides.timeoutMs ?? 2_000,
      presenceTimeoutMs: 1_000,
      maxMediaBytes: 1_024,
      webhookCallbackUrl: 'http://host.docker.internal:3199/webhooks/waha',
      enableMessageStorage: true,
      ...(overrides.inboundMediaDownload !== undefined
        ? { inboundMediaDownload: overrides.inboundMediaDownload }
        : {}),
      ...(overrides.statusRecovery !== undefined
        ? { statusRecovery: overrides.statusRecovery }
        : {}),
    });
    const secretResolver = new InMemoryWebhookSecretResolver([
      {
        credentialRef:
          webhookAuthenticationFixtures.primaryCredential.credentialRef,
        providerInstanceKey:
          identityAndAttributionFixtures.activePrimary.providerInstanceKey,
        connectionId: identityAndAttributionFixtures.activePrimary.connectionId,
        secret: { activeKey: webhookSecret },
      },
    ]);
    const httpClient = new WahaHttpClient({ config });
    const transport = new WahaMessagingTransportAdapter({
      config,
      httpClient,
      secretResolver,
      now: () => FIXTURE_TIMESTAMPS.acceptedAt,
    });
    const lifecycle = new WahaSessionLifecycleAdapter({
      config,
      httpClient,
      secretResolver,
      now: () => FIXTURE_TIMESTAMPS.receivedAt,
    });
    const presence = new WahaPresenceAdapter({ config, httpClient });

    return {
      apiKey,
      webhookSecret,
      transport,
      lifecycle,
      presence,
      secretResolver,
    };
  }

  it('provisions GOWS session idempotently with storage.messages only, reads status and pulls QR', async () => {
    const sessions = new Map<
      string,
      { status: string; createdBody?: Record<string, unknown> }
    >();

    const mock = await startMockWahaServer((req, res, bodyText) => {
      if (req.method === 'GET' && req.url === '/api/sessions/inst-alpha-main') {
        const existing = sessions.get('inst-alpha-main');
        if (!existing) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Session not found' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ name: 'inst-alpha-main', status: existing.status }),
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/api/sessions') {
        const parsed = JSON.parse(bodyText) as Record<string, unknown>;
        sessions.set(String(parsed.name), {
          status: 'SCAN_QR_CODE',
          createdBody: parsed,
        });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: parsed.name, status: 'SCAN_QR_CODE' }));
        return;
      }

      if (req.method === 'PUT' && req.url === '/api/sessions/inst-alpha-main') {
        const parsed = JSON.parse(bodyText) as Record<string, unknown>;
        const existing = sessions.get('inst-alpha-main');
        sessions.set('inst-alpha-main', {
          status: existing?.status ?? 'SCAN_QR_CODE',
          createdBody: parsed,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            name: 'inst-alpha-main',
            status: existing?.status ?? 'SCAN_QR_CODE',
          }),
        );
        return;
      }

      if (
        req.method === 'GET' &&
        req.url === '/api/inst-alpha-main/auth/qr?format=raw'
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ value: '2@waha-raw-qr-token-v1' }));
        return;
      }

      res.writeHead(404).end();
    });
    openServers.push(mock.server);

    const { apiKey, webhookSecret, lifecycle } = createHarness(mock.baseUrl);
    const primary = identityAndAttributionFixtures.activePrimary;

    const first = await lifecycle.ensureInstance({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(first).toEqual({
      kind: 'ready',
      providerInstanceKey: primary.providerInstanceKey,
      alreadyExisted: false,
    });

    const second = await lifecycle.ensureInstance({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(second).toEqual({
      kind: 'ready',
      providerInstanceKey: primary.providerInstanceKey,
      alreadyExisted: true,
    });

    // Verify exact session payload: GOWS engine, storage.messages=true only, HMAC webhook configured.
    const createdBody = sessions.get('inst-alpha-main')?.createdBody as {
      config?: {
        engine?: string;
        gows?: { storage?: Record<string, boolean> };
        ignore?: Record<string, boolean>;
        webhooks?: Array<{
          url?: string;
          hmac?: { key?: string };
          events?: string[];
        }>;
      };
    };
    expect(createdBody.config?.engine).toBe(WAHA_PINNED_ENGINE);
    expect(createdBody.config?.gows?.storage).toEqual({
      messages: true,
      groups: false,
      chats: false,
      labels: false,
      contacts: true,
    });
    expect(createdBody.config?.ignore).toEqual({
      status: true,
      groups: true,
      channels: true,
    });
    expect(createdBody.config?.webhooks?.[0]?.url).toBe(
      `http://host.docker.internal:3199/webhooks/waha/${primary.connectionId}`,
    );
    expect(createdBody.config?.webhooks?.[0]?.hmac?.key).toBe(webhookSecret);
    expect(createdBody.config?.webhooks?.[0]?.events).toEqual([
      'message.any',
      'message.ack',
      'session.status',
    ]);

    // Every outbound request carried X-Api-Key header.
    for (const r of mock.requests) {
      expect(r.apiKey).toBe(apiKey);
    }

    const qr = await lifecycle.readQr({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
    });
    expect(qr).toEqual({
      kind: 'challenge',
      challenge: {
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        qrData: '2@waha-raw-qr-token-v1',
        observedAt: FIXTURE_TIMESTAMPS.receivedAt,
      },
    });

    sessions.set('inst-alpha-main', { status: 'WORKING' });
    const conn = await lifecycle.readConnection({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
    });
    expect(conn).toEqual({
      kind: 'observed',
      observation: {
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        state: 'CONNECTED',
        pairing: 'linked',
        observedAt: FIXTURE_TIMESTAMPS.receivedAt,
      },
    });

    const qrWhenConnected = await lifecycle.readQr({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
    });
    expect(qrWhenConnected.kind).toBe('already_connected');
  });

  it('classifies sendText conservatively across accepted, rejected, 5xx unknown, and timeout without implicit resends', async () => {
    let callIndex = 0;
    const mock = await startMockWahaServer((_req, res) => {
      callIndex += 1;
      if (callIndex === 1) {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'true_184729104829104@lid_SENT1' }));
        return;
      }
      if (callIndex === 2) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ message: 'ChatId not registered on WhatsApp' }),
        );
        return;
      }
      if (callIndex === 3) {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '3',
        });
        res.end(JSON.stringify({ message: 'Too many requests' }));
        return;
      }
      if (callIndex === 4) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Internal GOWS error' }));
        return;
      }
      // Call 5: stall longer than timeoutMs to verify unknown/timeout with zero retries.
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200).end('{}');
        }
      }, 500);
    });
    openServers.push(mock.server);

    const { transport } = createHarness(mock.baseUrl, { timeoutMs: 120 });

    const accepted = await transport.sendText(
      normalizationAndTransportFixtures.sendTextCommand({
        correlationRef: 'corr-1',
      }),
    );
    expect(accepted).toEqual({
      kind: 'accepted',
      providerMessageId: 'true_184729104829104@lid_SENT1',
      correlationRef: 'corr-1',
      acceptedAt: FIXTURE_TIMESTAMPS.acceptedAt,
    });

    const invalidRecipient = await transport.sendText(
      normalizationAndTransportFixtures.sendTextCommand({
        correlationRef: 'corr-2',
      }),
    );
    expect(invalidRecipient).toEqual({
      kind: 'rejected',
      correlationRef: 'corr-2',
      rejection: { code: 'invalid_recipient' },
    });

    const rateLimited = await transport.sendText(
      normalizationAndTransportFixtures.sendTextCommand({
        correlationRef: 'corr-3',
      }),
    );
    expect(rateLimited).toEqual({
      kind: 'rejected',
      correlationRef: 'corr-3',
      rejection: { code: 'rate_limited', retryAfterMs: 3_000 },
    });

    // HTTP 500 must NEVER be treated as definitive rejection.
    const serverError = await transport.sendText(
      normalizationAndTransportFixtures.sendTextCommand({
        correlationRef: 'corr-4',
      }),
    );
    expect(serverError).toEqual({
      kind: 'unknown',
      correlationRef: 'corr-4',
      failure: { code: 'unavailable' },
    });

    const timedOut = await transport.sendText(
      normalizationAndTransportFixtures.sendTextCommand({
        correlationRef: 'corr-5',
      }),
    );
    expect(timedOut).toEqual({
      kind: 'unknown',
      correlationRef: 'corr-5',
      failure: { code: 'timeout' },
    });

    // Exactly 5 requests total: zero automatic retries.
    expect(mock.requests).toHaveLength(5);
  });

  it('enforces anti-SSRF redirect blocking, streaming byte caps, session isolation and message-ID linkage on readMessageMedia', async () => {
    const mock = await startMockWahaServer((req, res) => {
      if (
        req.url ===
        '/api/files/inst-alpha-main/false_184729104829104%40lid_IMG1.jpg'
      ) {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(
          Buffer.from(normalizationAndTransportFixtures.sampleImageBytes),
        );
        return;
      }
      if (req.url === '/api/files/inst-alpha-main/redirect-trap.jpg') {
        res.writeHead(302, {
          location: 'http://169.254.169.254/latest/meta-data/',
        });
        res.end();
        return;
      }
      if (req.url === '/api/files/inst-alpha-main/oversized.pdf') {
        // Chunked response without Content-Length exceeding maxBytes.
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.write(Buffer.alloc(300, 0x25));
        res.end(Buffer.alloc(300, 0x50));
        return;
      }
      res.writeHead(404).end();
    });
    openServers.push(mock.server);

    const { transport } = createHarness(mock.baseUrl);

    const ok = await transport.readMessageMedia(
      normalizationAndTransportFixtures.readMediaCommand({
        providerMessageId: 'false_184729104829104@lid_IMG1',
        mediaRef: 'false_184729104829104@lid_IMG1.jpg',
      }),
    );
    expect(ok).toEqual({
      kind: 'bytes',
      declaredMimeType: 'image/jpeg',
      bytes: normalizationAndTransportFixtures.sampleImageBytes,
    });

    // Redirect attempt is blocked (never followed to metadata IP).
    const redirected = await transport.readMessageMedia(
      normalizationAndTransportFixtures.readMediaCommand({
        mediaRef: 'redirect-trap.jpg',
      }),
    );
    expect(redirected).toEqual({
      kind: 'failed',
      failure: { code: 'unavailable' },
    });

    // Streaming cap enforced on chunked response without Content-Length.
    const tooBig = await transport.readMessageMedia(
      normalizationAndTransportFixtures.readMediaCommand({
        mediaRef: 'oversized.pdf',
        maxBytes: 256,
      }),
    );
    expect(tooBig).toEqual({
      kind: 'failed',
      failure: { code: 'payload_too_large' },
    });

    // Cross-tenant/session request hits isolated session path and returns not_found.
    const crossTenant = await transport.readMessageMedia(
      normalizationAndTransportFixtures.readMediaCommand({
        tenantId: identityAndAttributionFixtures.activeOtherTenant.tenantId,
        connectionId:
          identityAndAttributionFixtures.activeOtherTenant.connectionId,
        providerInstanceKey:
          identityAndAttributionFixtures.activeOtherTenant.providerInstanceKey,
        providerMessageId: 'false_184729104829104@lid_IMG1',
        mediaRef: 'false_184729104829104@lid_IMG1.jpg',
      }),
    );
    expect(crossTenant).toEqual({
      kind: 'failed',
      failure: { code: 'not_found' },
    });

    // Message-ID mismatch is blocked locally BEFORE issuing any HTTP request.
    const requestCountBefore = mock.requests.length;
    const wrongMessage = await transport.readMessageMedia(
      normalizationAndTransportFixtures.readMediaCommand({
        providerMessageId: 'false_184729104829104@lid_DIFFERENT_MSG',
        mediaRef: 'false_184729104829104@lid_IMG1.jpg',
      }),
    );
    expect(wrongMessage).toEqual({
      kind: 'failed',
      failure: { code: 'not_found' },
    });
    expect(mock.requests).toHaveLength(requestCountBefore);
  });

  it('recovers message status by parsed chatId or GOWS all, returns conservative FAILED/uncertain, and never resends', async () => {
    const mock = await startMockWahaServer((req, res) => {
      if (
        req.method === 'GET' &&
        req.url ===
          '/api/inst-alpha-main/chats/184729104829104%40lid/messages/true_184729104829104%40lid_REC1?downloadMedia=false'
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'true_184729104829104@lid_REC1',
            ack: 2,
            ackName: 'DEVICE',
            timestamp: Date.parse(FIXTURE_TIMESTAMPS.deliveryOccurredAt) / 1000,
          }),
        );
        return;
      }
      if (
        req.method === 'GET' &&
        req.url ===
          '/api/inst-alpha-main/chats/all/messages/PLAIN_ID_ERR?downloadMedia=false'
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'PLAIN_ID_ERR',
            ack: -1,
            ackName: 'ERROR',
            timestamp: Date.parse(FIXTURE_TIMESTAMPS.failedOccurredAt) / 1000,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    openServers.push(mock.server);

    const { transport } = createHarness(mock.baseUrl);

    const delivered = await transport.recoverStatus(
      normalizationAndTransportFixtures.recoverStatusCommand({
        providerMessageId: 'true_184729104829104@lid_REC1',
      }),
    );
    expect(delivered).toEqual({
      kind: 'known',
      state: 'DELIVERED',
      providerMessageId: 'true_184729104829104@lid_REC1',
      observedAt: FIXTURE_TIMESTAMPS.deliveryOccurredAt,
    });

    const failedUncertain = await transport.recoverStatus(
      normalizationAndTransportFixtures.recoverStatusCommand({
        providerMessageId: 'PLAIN_ID_ERR',
      }),
    );
    expect(failedUncertain).toEqual({
      kind: 'known',
      state: 'FAILED',
      failureEvidence: 'uncertain',
      providerMessageId: 'PLAIN_ID_ERR',
      observedAt: FIXTURE_TIMESTAMPS.failedOccurredAt,
    });

    const missingIdCountBefore = mock.requests.length;
    const withoutId = await transport.recoverStatus(
      normalizationAndTransportFixtures.recoverStatusCommand({
        providerMessageId: undefined,
      }),
    );
    expect(withoutId).toEqual({ kind: 'unresolved', reason: 'pending' });
    expect(mock.requests).toHaveLength(missingIdCountBefore);

    const notFound = await transport.recoverStatus(
      normalizationAndTransportFixtures.recoverStatusCommand({
        providerMessageId: 'true_184729104829104@lid_MISSING',
      }),
    );
    expect(notFound).toEqual({ kind: 'unresolved', reason: 'not_found' });

    // Never issues any POST /api/sendText during recovery.
    expect(mock.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('executes presence signals over real loopback HTTP and handles webhook HMAC end-to-end', async () => {
    const mock = await startMockWahaServer((req, res) => {
      if (
        req.method === 'POST' &&
        (req.url === '/api/sendSeen' ||
          req.url === '/api/startTyping' ||
          req.url === '/api/stopTyping')
      ) {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(500).end();
    });
    openServers.push(mock.server);

    const { webhookSecret, transport, presence } = createHarness(mock.baseUrl);
    const primary = identityAndAttributionFixtures.activePrimary;

    expect(
      await presence.markRead({
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        chatExternalId: '184729104829104@lid',
        providerMessageIds: ['false_184729104829104@lid_M1'],
      }),
    ).toEqual({ kind: 'applied' });
    expect(
      await presence.startTyping({
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        chatExternalId: '184729104829104@lid',
      }),
    ).toEqual({ kind: 'applied' });
    expect(
      await presence.stopTyping({
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        chatExternalId: '184729104829104@lid',
      }),
    ).toEqual({ kind: 'applied' });

    // Real HMAC-SHA512 webhook verification + normalization via transport adapter.
    const rawBody = encoder.encode(
      JSON.stringify({
        event: 'message.any',
        session: primary.providerInstanceKey,
        payload: {
          id: 'false_184729104829104@lid_E2E1',
          from: '184729104829104@lid',
          to: '5491100000000@c.us',
          fromMe: false,
          timestamp: Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
          body: 'Hola end-to-end',
        },
      }),
    );
    const verified = await transport.verifyWebhookIngress({
      rawBody,
      headers: {
        [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
          rawBody,
          webhookSecret,
        ),
        [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
      },
      credential: webhookAuthenticationFixtures.primaryCredential,
      assignment: primary,
      receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
    });
    expect(verified.kind).toBe('authenticated');
    if (verified.kind === 'authenticated') {
      const normalized = transport.normalizeEvent(verified.ingress);
      expect(normalized.kind).toBe('normalized');
      if (
        normalized.kind === 'normalized' &&
        normalized.event.kind === 'message'
      ) {
        expect(normalized.event.message.author).toBe('CUSTOMER');
        expect(normalized.event.message.content).toEqual({
          kind: 'text',
          text: 'Hola end-to-end',
        });
      }
    }
  });

  it('skips PUT restart when existing SCAN_QR_CODE webhook config already matches, starts STOPPED sessions, and PUTs only on drift/rotation', async () => {
    const primary = identityAndAttributionFixtures.activePrimary;
    let currentSecret = 'initial-hmac-secret-for-qr-regression-test';
    let sessionStatus = 'SCAN_QR_CODE';
    let storedWebhookKey = currentSecret;
    let putCount = 0;
    let startCount = 0;

    const mock = await startMockWahaServer((req, res, bodyText) => {
      if (
        req.method === 'GET' &&
        req.url === `/api/sessions/${primary.providerInstanceKey}`
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            name: primary.providerInstanceKey,
            status: sessionStatus,
            config: {
              webhooks: [
                {
                  url: `http://127.0.0.1:3001/api/v1/webhooks/waha/${encodeURIComponent(primary.connectionId)}`,
                  events: ['message.any', 'message.ack', 'session.status'],
                  hmac: { key: storedWebhookKey },
                },
              ],
            },
          }),
        );
        return;
      }

      if (
        req.method === 'PUT' &&
        req.url === `/api/sessions/${primary.providerInstanceKey}`
      ) {
        putCount += 1;
        const parsed = JSON.parse(bodyText) as {
          config?: { webhooks?: Array<{ hmac?: { key?: string } }> };
        };
        storedWebhookKey = parsed.config?.webhooks?.[0]?.hmac?.key ?? '';
        // Simulate real WAHA/GOWS behavior: PUT restarts the session into STARTING.
        sessionStatus = 'STARTING';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            name: primary.providerInstanceKey,
            status: sessionStatus,
          }),
        );
        return;
      }

      if (
        req.method === 'POST' &&
        req.url === `/api/sessions/${primary.providerInstanceKey}/start`
      ) {
        startCount += 1;
        sessionStatus = 'SCAN_QR_CODE';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            name: primary.providerInstanceKey,
            status: sessionStatus,
          }),
        );
        return;
      }

      if (
        req.method === 'GET' &&
        req.url === `/api/${primary.providerInstanceKey}/auth/qr?format=raw`
      ) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ value: '2@live-qr-without-restart-loop' }));
        return;
      }

      res.writeHead(404).end();
    });
    openServers.push(mock.server);

    const config = validateWahaAdapterConfig({
      baseUrl: mock.baseUrl,
      apiKey: 'waha-test-api-key-1234567890',
      webhookCallbackUrl: 'http://127.0.0.1:3001/api/v1/webhooks/waha',
    });
    const httpClient = new WahaHttpClient({ config });
    const lifecycle = new WahaSessionLifecycleAdapter({
      config,
      httpClient,
      secretResolver: {
        resolveVerificationKeys: () => Promise.resolve([currentSecret]),
        resolveActiveKey: () => Promise.resolve(currentSecret),
      },
      now: () => FIXTURE_TIMESTAMPS.receivedAt,
    });

    // 1. Existing SCAN_QR_CODE session with matching webhook config MUST NOT call PUT.
    const ensuredQr = await lifecycle.ensureInstance({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(ensuredQr).toEqual({
      kind: 'ready',
      providerInstanceKey: primary.providerInstanceKey,
      alreadyExisted: true,
    });
    expect(putCount).toBe(0);
    expect(startCount).toBe(0);

    // readQr immediately succeeds because session was NOT restarted into STARTING.
    const qr = await lifecycle.readQr({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
    });
    expect(qr.kind).toBe('challenge');
    if (qr.kind === 'challenge') {
      expect(qr.challenge.qrData).toBe('2@live-qr-without-restart-loop');
    }

    // 2. STOPPED session with matching config starts cleanly via POST /start without PUT.
    sessionStatus = 'STOPPED';
    const ensuredStopped = await lifecycle.ensureInstance({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(ensuredStopped.kind).toBe('ready');
    expect(startCount).toBe(1);
    expect(putCount).toBe(0);

    // 3. After HMAC secret rotation, ensureInstance MUST call PUT to sync the new active key.
    currentSecret = 'rotated-hmac-secret-for-qr-regression-test';
    const ensuredRotated = await lifecycle.ensureInstance({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(ensuredRotated.kind).toBe('ready');
    expect(putCount).toBe(1);
    expect(storedWebhookKey).toBe(currentSecret);
  });

  it('bounds a stalled credential read before writing session config', async () => {
    const mock = await startMockWahaServer((_req, res) =>
      res.writeHead(404).end(),
    );
    openServers.push(mock.server);
    const { lifecycle, secretResolver } = createHarness(mock.baseUrl);
    let resolving = false;
    secretResolver.resolveActiveKey = () => {
      resolving = true;
      return new Promise(() => {});
    };
    const { tenantId, connectionId, providerInstanceKey } =
      identityAndAttributionFixtures.activePrimary;
    await expect(
      lifecycle.ensureInstance({
        tenantId,
        connectionId,
        providerInstanceKey,
        webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
        timeoutMs: 250,
      }),
    ).resolves.toEqual({ kind: 'failed', failure: { code: 'timeout' } });
    expect(resolving).toBe(true);
  });

  it.each([
    [404, null, 'starting'],
    ['STARTING', null, 'starting'],
    ['STOPPED', null, 'not_ready'],
    ['FAILED', null, 'not_ready'],
    ['WORKING', null, 'already_connected'],
    ['SCAN_QR_CODE', 404, 'starting'],
    ['SCAN_QR_CODE', 422, 'starting'],
    ['SCAN_QR_CODE', 200, 'starting'],
    ['SCAN_QR_CODE', 500, 'failed'],
  ] as const)(
    'reads session %s and QR %s as %s',
    async (status, qrStatus, expected) => {
      const methods: string[] = [];
      const mock = await startMockWahaServer((req, res) => {
        methods.push(req.method ?? '');
        const qr = req.url?.includes('/auth/qr');
        const code = qr ? (qrStatus ?? 500) : status === 404 ? 404 : 200;
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(qr ? { value: '' } : { status }));
      });
      openServers.push(mock.server);
      const { lifecycle } = createHarness(mock.baseUrl);
      const result = await lifecycle.readQr({
        ...identityAndAttributionFixtures.activePrimary,
        timeoutMs: 1500,
      });
      expect(result.kind === 'unavailable' ? result.reason : result.kind).toBe(
        expected,
      );
      expect(methods).toEqual(qrStatus ? ['GET', 'GET'] : ['GET']);
    },
  );

  it('re-hydrates expired WAHA media files on 404 via downloadMedia=true and enforces maxBytes', async () => {
    const primary = identityAndAttributionFixtures.activePrimary;
    const chatId = '184729104829104@lid';
    const providerMessageId = `false_${chatId}_MEDIAEXPIRED1`;
    const mediaRef = 'MEDIAEXPIRED1.pdf';
    const pdfPayload = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');
    let hydrated = false;
    let rehydrateCalls = 0;

    const mock = await startMockWahaServer((req, res) => {
      if (
        req.method === 'GET' &&
        req.url === `/api/files/${primary.providerInstanceKey}/${mediaRef}`
      ) {
        if (!hydrated) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'File expired' }));
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-length': String(pdfPayload.length),
        });
        res.end(pdfPayload);
        return;
      }

      if (
        req.method === 'GET' &&
        req.url ===
          `/api/${primary.providerInstanceKey}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(providerMessageId)}?downloadMedia=true`
      ) {
        rehydrateCalls += 1;
        hydrated = true;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: providerMessageId,
            media: {
              url: `http://127.0.0.1:3100/api/files/${primary.providerInstanceKey}/${mediaRef}`,
              mimetype: 'application/pdf',
            },
          }),
        );
        return;
      }

      res.writeHead(404).end();
    });
    openServers.push(mock.server);

    const { transport } = createHarness(mock.baseUrl);

    const downloaded = await transport.readMessageMedia({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      providerMessageId,
      externalSenderId: chatId,
      mediaRef,
      maxBytes: 1024,
    });
    expect(rehydrateCalls).toBe(1);
    expect(downloaded.kind).toBe('bytes');
    if (downloaded.kind === 'bytes') {
      expect(downloaded.declaredMimeType).toBe('application/pdf');
      expect(Buffer.from(downloaded.bytes).equals(pdfPayload)).toBe(true);
    }

    const tooLarge = await transport.readMessageMedia({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      providerMessageId,
      externalSenderId: chatId,
      mediaRef,
      maxBytes: 8,
    });
    expect(tooLarge).toEqual({
      kind: 'failed',
      failure: { code: 'payload_too_large' },
    });

    // Cold 404 -> rehydrate -> payload_too_large in a single call.
    hydrated = false;
    const coldTooLarge = await transport.readMessageMedia({
      tenantId: primary.tenantId,
      connectionId: primary.connectionId,
      providerInstanceKey: primary.providerInstanceKey,
      providerMessageId,
      externalSenderId: chatId,
      mediaRef,
      maxBytes: 8,
    });
    expect(rehydrateCalls).toBe(2);
    expect(coldTooLarge).toEqual({
      kind: 'failed',
      failure: { code: 'payload_too_large' },
    });

    // Malformed '..' segments return typed failures instead of throwing.
    expect(
      await transport.readMessageMedia({
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        providerMessageId: 'false_184729104829104@lid_..MEDIAEXPIRED1',
        externalSenderId: '../escape@lid',
        mediaRef,
        maxBytes: 1024,
      }),
    ).toEqual({
      kind: 'failed',
      failure: { code: 'not_found' },
    });

    expect(
      await transport.recoverStatus({
        tenantId: primary.tenantId,
        connectionId: primary.connectionId,
        providerInstanceKey: primary.providerInstanceKey,
        providerMessageId: 'true_..escape@lid_MSG1',
        correlationRef: 'corr-bad-segment',
      }),
    ).toEqual({
      kind: 'failed',
      failure: { code: 'invalid_response' },
    });
  });

  it.each([463, 475])(
    'keeps a %i send unknown and carries the restriction signal',
    async (status) => {
      const mock = await startMockWahaServer((_req, res) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'synthetic restriction' }));
      });
      openServers.push(mock.server);
      const { transport } = createHarness(mock.baseUrl);

      const outcome = await transport.sendText(
        normalizationAndTransportFixtures.sendTextCommand({
          correlationRef: 'corr-restricted',
        }),
      );

      expect(outcome).toMatchObject({
        kind: 'unknown',
        correlationRef: 'corr-restricted',
        signals: { restriction: 'active' },
      });
      expect(mock.requests).toHaveLength(1);
    },
  );

  it.each([
    ['server returned error 463', 'Hola', { restriction: 'active' }],
    ['context deadline exceeded', 'server returned error 463', undefined],
  ])(
    'keeps an HTTP 500 send (%s) unknown and reads only the engine error',
    async (details, text, signals) => {
      const mock = await startMockWahaServer((_req, res) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify(wahaSendErrorBody(details, text)));
      });
      openServers.push(mock.server);
      const { transport } = createHarness(mock.baseUrl);

      const outcome = await transport.sendText(
        normalizationAndTransportFixtures.sendTextCommand({ text }),
      );

      expect(outcome).toMatchObject({
        kind: 'unknown',
        failure: { code: 'unavailable' },
      });
      expect(outcome.signals).toEqual(signals);
      // Neither the provider body nor the customer text travels with it.
      expect(JSON.stringify(outcome)).not.toContain('463');
      expect(mock.requests).toHaveLength(1);
    },
  );

  it('restarts a FAILED session: WAHA ignores /start for it', async () => {
    const primary = identityAndAttributionFixtures.activePrimary;
    const base = `/api/sessions/${primary.providerInstanceKey}`;
    let status = 'FAILED';
    const mock = await startMockWahaServer((req, res) => {
      if (req.method === 'POST' && req.url === `${base}/restart`) {
        status = 'SCAN_QR_CODE';
      }
      const qr = req.url?.includes('/auth/qr') === true;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(qr ? { value: '2@synthetic' } : { status }));
    });
    openServers.push(mock.server);
    const config = validateWahaAdapterConfig({
      baseUrl: mock.baseUrl,
      apiKey: 'waha-outbound-integration-key',
    });
    const lifecycle = new WahaSessionLifecycleAdapter({
      config,
      httpClient: new WahaHttpClient({ config }),
      secretResolver: new InMemoryWebhookSecretResolver([]),
    });

    await lifecycle.ensureInstance({
      ...primary,
      webhookCredentialRef: webhookAuthenticationFixtures.primaryCredential,
    });
    expect(
      mock.requests
        .filter(({ method }) => method === 'POST')
        .map(({ url }) => url),
    ).toEqual([`${base}/restart`]);
    await expect(lifecycle.readQr({ ...primary })).resolves.toMatchObject({
      kind: 'challenge',
    });
  });

  describe('connection reads', () => {
    const primary = identityAndAttributionFixtures.activePrimary;

    async function reader(routes: {
      session: unknown;
      timelock?: [status: number, body: unknown];
      capping?: [status: number, body: unknown];
    }) {
      const mock = await startMockWahaServer((req, res) => {
        const [status, body] = req.url?.endsWith('/timelock')
          ? (routes.timelock ?? [500, {}])
          : req.url?.endsWith('/capping')
            ? (routes.capping ?? [500, {}])
            : [200, routes.session];
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      });
      openServers.push(mock.server);
      const { lifecycle } = createHarness(mock.baseUrl);
      return {
        reads: () =>
          mock.requests.map(({ url }) => url.split('/').pop()).slice(1),
        read: async (
          verify: { verifyRestriction?: boolean; verifyCap?: boolean } = {},
        ) => {
          const result = await lifecycle.readConnection({
            tenantId: primary.tenantId,
            connectionId: primary.connectionId,
            providerInstanceKey: primary.providerInstanceKey,
            ...verify,
          });
          if (result.kind !== 'observed') throw new Error(result.kind);
          return result.observation;
        },
      };
    }

    const cached = (me: Record<string, unknown>) => ({ status: 'WORKING', me });

    it('verifies a restriction with the fresh read whatever `me` says', async () => {
      for (const reachoutTimelock of [
        wahaTimelock.active,
        wahaTimelock.inactive,
        null,
      ]) {
        const session = cached({ reachoutTimelock });
        const ended = await reader({
          session,
          timelock: [200, wahaTimelock.inactive],
        });
        const observation = await ended.read({ verifyRestriction: true });
        expect(observation.restriction).toBe('ended');
        expect(observation).not.toHaveProperty('restrictionEndsAt');
        expect(ended.reads()).toEqual(['timelock']);

        const active = await reader({
          session,
          timelock: [200, wahaTimelock.active],
        });
        expect(await active.read({ verifyRestriction: true })).toMatchObject({
          restriction: 'active',
          restrictionEndsAt: TIMELOCK_ENDS_AT,
        });

        // A failed read is unknown: never an end.
        const failed = await reader({ session });
        expect(
          (await failed.read({ verifyRestriction: true })).restriction,
        ).not.toBe('ended');
      }
    });

    it('verifies a cap with the fresh read whatever `me` says', async () => {
      const session = cached({ messageCapping: { cappingStatus: 'CAPPED' } });
      const cleared = await reader({
        session,
        capping: [200, { cappingStatus: 'NONE' }],
      });
      expect((await cleared.read({ verifyCap: true })).cap).toBe('clear');
      expect(cleared.reads()).toEqual(['capping']);
      const failed = await reader({ session });
      expect((await failed.read({ verifyCap: true })).cap).toBe('capped');
    });

    it('queries WhatsApp only when asked and the session works', async () => {
      const healthy = await reader({ session: cached({}) });
      await healthy.read();
      expect(healthy.reads()).toEqual([]);
      const down = await reader({ session: { status: 'FAILED' } });
      expect(
        await down.read({ verifyRestriction: true, verifyCap: true }),
      ).toMatchObject({ state: 'DISCONNECTED' });
      expect(down.reads()).toEqual([]);
    });

    it.each([[{}], [{ status: 'NEW_STATUS' }], [null]])(
      'reports %j as an unknown state, not a disconnection',
      async (session) => {
        const { read } = await reader({ session });
        expect(await read()).toMatchObject({ stateUnknown: true });
      },
    );

    it.each(['STOPPED', 'STARTING', 'SCAN_QR_CODE', 'PASSKEY_REQUIRED'])(
      'still reports %s as disconnected',
      async (status) => {
        const { read } = await reader({ session: { status } });
        const observation = await read();
        expect(observation.state).toBe('DISCONNECTED');
        expect(observation).not.toHaveProperty('stateUnknown');
      },
    );
  });
});
