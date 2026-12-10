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
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  webhookAuthenticationFixtures,
} from '../conformance/messaging-transport.fixtures.js';
import { WahaQualificationWebhookReceiver } from './waha-webhook-receiver.js';

const encoder = new TextEncoder();

describe('WahaQualificationWebhookReceiver (MSG-03 I5 · D4-A)', () => {
  const receivers: WahaQualificationWebhookReceiver[] = [];

  afterEach(async () => {
    while (receivers.length > 0) {
      const receiver = receivers.pop();
      if (receiver) {
        await receiver.stop();
      }
    }
  });

  function buildReceiver(webhookSecret: string, maxBodyBytes = 16_384) {
    const config = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3100',
      apiKey: 'qual-receiver-test-outbound-key',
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
    const transport = new WahaMessagingTransportAdapter({
      config,
      httpClient: new WahaHttpClient({ config }),
      secretResolver,
    });
    const receiver = new WahaQualificationWebhookReceiver({
      transport,
      assignment: identityAndAttributionFixtures.activePrimary,
      credential: webhookAuthenticationFixtures.primaryCredential,
      maxBodyBytes,
      now: () => FIXTURE_TIMESTAMPS.receivedAt,
    });
    receivers.push(receiver);
    return receiver;
  }

  it('authenticates real HMAC-SHA512 webhooks, rejects bad/oversized requests, and records sanitized telemetry with zero PII or secrets', async () => {
    const secret = 'qual-hmac-secret-never-log';
    const receiver = buildReceiver(secret, 512);
    const { url } = await receiver.start();

    // 1. Missing HMAC -> 401
    const unsignedRes = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'session.status' }),
    });
    expect(unsignedRes.status).toBe(401);

    // 2. Oversized payload -> 413
    const oversizedBody = 'x'.repeat(1_024);
    const oversizedRes = await fetch(url, {
      method: 'POST',
      body: oversizedBody,
    });
    expect(oversizedRes.status).toBe(413);

    // 3. Valid HMAC with sensitive phone & message text -> 200, telemetry sanitized
    const secretMessageText = 'DNI 99.888.777 transferir a CBU privado';
    const sensitivePhoneJid = '5491155551234@s.whatsapp.net';
    const payload = JSON.stringify({
      event: 'message.any',
      session: identityAndAttributionFixtures.activePrimary.providerInstanceKey,
      payload: {
        id: 'false_5491155551234@s.whatsapp.net_QUAL1',
        from: sensitivePhoneJid,
        to: '5491100000000@c.us',
        fromMe: false,
        timestamp: Date.parse(FIXTURE_TIMESTAMPS.providerSentAt) / 1000,
        body: secretMessageText,
      },
    });
    const rawBytes = encoder.encode(payload);
    const sig = computeWahaWebhookHmacSha512(rawBytes, secret);

    const okRes = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WAHA_WEBHOOK_HMAC_HEADER]: sig,
        [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
      },
      body: rawBytes,
    });
    expect(okRes.status).toBe(200);

    // 4. Duplicate replay is flagged in telemetry
    const replayRes = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WAHA_WEBHOOK_HMAC_HEADER]: sig,
        [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
      },
      body: rawBytes,
    });
    expect(replayRes.status).toBe(200);

    expect(receiver.rejectedRequests).toHaveLength(2);
    expect(receiver.acceptedEvents).toHaveLength(2);
    expect(receiver.acceptedEvents[0]?.message).toMatchObject({
      direction: 'INBOUND',
      author: 'CUSTOMER',
      senderJidKind: 's_whatsapp_net',
      hasVerifiedPhoneE164: true,
      clockSkewMs: 4_000,
      contentKind: 'text',
      textLength: secretMessageText.length,
      duplicateProviderMessageId: false,
    });
    expect(
      receiver.acceptedEvents[1]?.message?.duplicateProviderMessageId,
    ).toBe(true);

    const serializedTelemetry = JSON.stringify({
      events: receiver.acceptedEvents,
      rejected: receiver.rejectedRequests,
      summary: receiver.getSummary(),
    });
    expect(serializedTelemetry).not.toContain(secret);
    expect(serializedTelemetry).not.toContain(sig);
    expect(serializedTelemetry).not.toContain(secretMessageText);
    expect(serializedTelemetry).not.toContain('5491155551234');
  });
});
