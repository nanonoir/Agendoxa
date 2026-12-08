import { describe, expect, it } from 'vitest';
import { createAuthenticatedWebhookIngress } from '../../src/modules/messaging/adapters/in/webhook/authenticated-webhook-ingress.factory.js';
import {
  type SendTextCommand,
  type TrustedConnectionAssignment,
} from '../../src/modules/messaging/application/ports/index.js';
import {
  DOUBLE_WEBHOOK_SIGNATURE_HEADER,
  FakeMessagingSessionLifecycleDouble,
  FakeMessagingTransportDouble,
  buildSimulatedWebhookSignature,
} from './messaging-transport.double.js';

const encoder = new TextEncoder();

const activeAssignment: TrustedConnectionAssignment = {
  status: 'active',
  tenantId: 'tenant-1',
  connectionId: 'conn-1',
  providerInstanceKey: 'inst-1',
};

function makeSendCommand(
  overrides: Partial<SendTextCommand> = {},
): SendTextCommand {
  return {
    tenantId: 'tenant-1',
    connectionId: 'conn-1',
    providerInstanceKey: 'inst-1',
    conversationId: 'conv-1',
    dispatchId: 'disp-1',
    attemptId: 'att-1',
    correlationRef: 'corr-1',
    recipientExternalId: 'sender-abc@lid',
    text: 'Tu reserva fue confirmada.',
    authorizationRevision: 'rev-1',
    ...overrides,
  };
}

describe('FakeMessagingTransportDouble', () => {
  it('declares honest simulated capabilities and never claims live qualification', () => {
    const double = new FakeMessagingTransportDouble();

    expect(double.capabilities).toEqual({
      provider: 'fake-double',
      sessionLifecycle: 'qr_managed',
      inboundMediaDownload: true,
      statusRecovery: true,
      nativeHumanDetection: 'unqualified',
      webhookAuthenticationKind: 'simulated_double',
      supportedMediaMimeTypes: [
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf',
      ],
    });
  });

  it('validates retired assignment connectionId in createAuthenticatedWebhookIngress', () => {
    expect(() =>
      createAuthenticatedWebhookIngress({
        provider: 'fake-double',
        assignment: {
          status: 'retired',
          connectionId: '   ',
          providerInstanceKey: 'inst-1',
        },
        receivedAt: '2026-12-07T15:00:00.000Z',
        parsedPayload: {},
        authenticationKind: 'simulated_double',
      }),
    ).toThrow(/retired connection assignment requires connectionId/i);
  });

  it('records sends in order and supports scripted accepted, rejected and unknown outcomes', async () => {
    const double = new FakeMessagingTransportDouble({
      now: () => '2026-12-07T15:00:00.000Z',
    });
    double.scriptSendOutcomes(
      (cmd) => ({
        kind: 'rejected',
        correlationRef: cmd.correlationRef,
        rejection: { code: 'rate_limited', retryAfterMs: 3000 },
      }),
      (cmd) => ({
        kind: 'unknown',
        correlationRef: cmd.correlationRef,
        failure: { code: 'timeout', detail: 'provider_timeout' },
      }),
    );

    const first = await double.sendText(
      makeSendCommand({ attemptId: 'att-1', correlationRef: 'corr-1' }),
    );
    const second = await double.sendText(
      makeSendCommand({ attemptId: 'att-2', correlationRef: 'corr-2' }),
    );
    const third = await double.sendText(
      makeSendCommand({ attemptId: 'att-3', correlationRef: 'corr-3' }),
    );

    expect(first).toEqual({
      kind: 'rejected',
      correlationRef: 'corr-1',
      rejection: { code: 'rate_limited', retryAfterMs: 3000 },
    });
    expect(second).toEqual({
      kind: 'unknown',
      correlationRef: 'corr-2',
      failure: { code: 'timeout', detail: 'provider_timeout' },
    });
    expect(third).toEqual({
      kind: 'accepted',
      providerMessageId: 'fake-double-msg-1',
      correlationRef: 'corr-3',
      acceptedAt: '2026-12-07T15:00:00.000Z',
    });
    expect(double.recordedSends).toHaveLength(3);
  });

  it('replays authenticated events deterministically without deduplicating or reordering', () => {
    const double = new FakeMessagingTransportDouble();
    const ingress1 = createAuthenticatedWebhookIngress({
      provider: 'fake-double',
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:01:00.000Z',
      authenticationKind: 'simulated_double',
      parsedPayload: {
        eventType: 'message',
        providerMessageId: 'wamid-1',
        externalSenderId: 'lid-42',
        quotedProviderMessageId: 'wamid-quoted-0',
        contentType: 'text',
        text: 'Hola',
      },
    });
    const ingress2 = createAuthenticatedWebhookIngress({
      provider: 'fake-double',
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:01:05.000Z',
      authenticationKind: 'simulated_double',
      parsedPayload: {
        eventType: 'message',
        providerMessageId: 'wamid-1',
        externalSenderId: 'lid-42',
        contentType: 'text',
        text: 'Hola',
      },
    });

    const results = double.replayAuthenticatedEvents([ingress1, ingress2]);

    expect(results).toHaveLength(2);
    expect(double.replayedEvents).toHaveLength(2);
    expect(results[0]).toMatchObject({
      kind: 'normalized',
      event: {
        kind: 'message',
        message: {
          providerMessageId: 'wamid-1',
          quotedProviderMessageId: 'wamid-quoted-0',
        },
      },
    });
    expect(results[1]).toMatchObject({
      kind: 'normalized',
      event: { kind: 'message', message: { providerMessageId: 'wamid-1' } },
    });
  });

  it('checks maxBodyBytes before verifying signature or parsing JSON and rejects invalid maxBodyBytes', async () => {
    const double = new FakeMessagingTransportDouble();
    const rawBody = encoder.encode('not even json and far too big');

    const result = await double.verifyWebhookIngress({
      rawBody,
      headers: {},
      credential: { credentialRef: 'cred-1' },
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:02:00.000Z',
      maxBodyBytes: 8,
    });

    expect(result).toEqual({
      kind: 'rejected',
      reason: 'payload_too_large',
      maxBodyBytes: 8,
      actualBytes: rawBody.byteLength,
    });
    expect(double.recordedWebhookVerifications[0]).toMatchObject({
      result: 'rejected',
      rejectionReason: 'payload_too_large',
    });

    await expect(
      double.verifyWebhookIngress({
        rawBody: encoder.encode('{}'),
        headers: {},
        credential: { credentialRef: 'cred-1' },
        assignment: activeAssignment,
        receivedAt: '2026-12-07T15:02:00.000Z',
        maxBodyBytes: Number.NaN,
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('does not silently classify contradictory direction values as customer inbound', () => {
    const double = new FakeMessagingTransportDouble();
    const ingress = createAuthenticatedWebhookIngress({
      provider: 'fake-double',
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:02:30.000Z',
      authenticationKind: 'simulated_double',
      parsedPayload: {
        eventType: 'message',
        providerMessageId: 'wamid-odd-dir',
        externalSenderId: 'lid-42',
        direction: 'UNEXPECTED',
        technicalOrigin: 'api_echo',
        contentType: 'text',
        text: 'Ambiguous direction',
      },
    });

    const result = double.normalizeEvent(ingress);
    expect(result).toMatchObject({
      kind: 'normalized',
      event: {
        kind: 'message',
        message: {
          direction: 'OUTBOUND',
          author: 'UNRESOLVED',
          technicalOrigin: 'unknown',
          authorshipEvidence: 'insufficient_provider_signal',
        },
      },
    });
  });

  it.each(['api_echo', 'native_client', 'ambiguous'])(
    'keeps an INBOUND message with contradicting %s origin indeterminate',
    (technicalOrigin) => {
      const double = new FakeMessagingTransportDouble();
      const result = double.normalizeEvent(
        createAuthenticatedWebhookIngress({
          provider: 'fake-double',
          assignment: activeAssignment,
          receivedAt: '2026-12-07T15:02:40.000Z',
          authenticationKind: 'simulated_double',
          parsedPayload: {
            eventType: 'message',
            providerMessageId: 'wamid-contradiction',
            externalSenderId: 'lid-42',
            direction: 'INBOUND',
            technicalOrigin,
            contentType: 'text',
            text: 'Contradictory signals',
          },
        }),
      );

      expect(result).toMatchObject({
        event: {
          message: {
            direction: 'OUTBOUND',
            author: 'UNRESOLVED',
            technicalOrigin: 'unknown',
            authorshipEvidence: 'insufficient_provider_signal',
          },
        },
      });
    },
  );

  it.each([
    ['2028-02-29T10:00:00Z', '2028-02-29T10:00:00Z'],
    ['2026-12-31T23:30:00-03:00', '2026-12-31T23:30:00-03:00'],
    ['2026-02-29T10:00:00Z', undefined],
    ['2026-02-30T10:00:00Z', undefined],
    ['2026-04-31T10:00:00-03:00', undefined],
    ['2026-13-01T10:00:00Z', undefined],
    ['2026-12-07T24:00:00Z', undefined],
  ])('validates providerSentAt %s', (sentAt, expected) => {
    const double = new FakeMessagingTransportDouble();
    const result = double.normalizeEvent(
      createAuthenticatedWebhookIngress({
        provider: 'fake-double',
        assignment: activeAssignment,
        receivedAt: '2026-12-07T15:02:50.000Z',
        authenticationKind: 'simulated_double',
        parsedPayload: {
          eventType: 'message',
          providerMessageId: 'wamid-calendar',
          externalSenderId: 'lid-42',
          providerSentAt: sentAt,
          contentType: 'text',
          text: 'Calendar check',
        },
      }),
    );
    if (result.kind !== 'normalized' || result.event.kind !== 'message') {
      throw new Error('Expected a normalized message');
    }

    if (expected === undefined) {
      expect(result.event.message).not.toHaveProperty('providerSentAt');
    } else {
      expect(result.event.message.providerSentAt).toBe(expected);
    }
    expect(result.event.message.receivedAt).toBe('2026-12-07T15:02:50.000Z');
  });

  it('normalizes connection and qr events and authenticates raw bytes via simulated header', async () => {
    const double = new FakeMessagingTransportDouble();
    const connectionBody = encoder.encode(
      JSON.stringify({
        eventType: 'connection',
        state: 'CONNECTED',
        observedAt: '2026-12-07T15:03:00.000Z',
      }),
    );
    const qrBody = encoder.encode(
      JSON.stringify({
        eventType: 'qr',
        qrData: 'qr-secret-payload',
        observedAt: '2026-12-07T15:03:01.000Z',
        expiresAt: '2026-12-07T15:04:01.000Z',
      }),
    );

    const verifiedConn = await double.verifyWebhookIngress({
      rawBody: connectionBody,
      headers: {
        [DOUBLE_WEBHOOK_SIGNATURE_HEADER.toUpperCase()]:
          buildSimulatedWebhookSignature('cred-conn-1'),
      },
      credential: { credentialRef: 'cred-conn-1' },
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:03:02.000Z',
    });
    const verifiedQr = await double.verifyWebhookIngress({
      rawBody: qrBody,
      headers: {
        [DOUBLE_WEBHOOK_SIGNATURE_HEADER]:
          buildSimulatedWebhookSignature('cred-conn-1'),
      },
      credential: { credentialRef: 'cred-conn-1' },
      assignment: activeAssignment,
      receivedAt: '2026-12-07T15:03:03.000Z',
    });

    expect(verifiedConn.kind).toBe('authenticated');
    expect(verifiedQr.kind).toBe('authenticated');
    if (
      verifiedConn.kind === 'authenticated' &&
      verifiedQr.kind === 'authenticated'
    ) {
      expect(double.normalizeEvent(verifiedConn.ingress)).toEqual({
        kind: 'normalized',
        event: {
          kind: 'connection',
          observation: {
            tenantId: 'tenant-1',
            connectionId: 'conn-1',
            providerInstanceKey: 'inst-1',
            state: 'CONNECTED',
            observedAt: '2026-12-07T15:03:00.000Z',
          },
        },
      });
      expect(double.normalizeEvent(verifiedQr.ingress)).toEqual({
        kind: 'normalized',
        event: {
          kind: 'qr',
          challenge: {
            tenantId: 'tenant-1',
            connectionId: 'conn-1',
            providerInstanceKey: 'inst-1',
            qrData: 'qr-secret-payload',
            observedAt: '2026-12-07T15:03:01.000Z',
            expiresAt: '2026-12-07T15:04:01.000Z',
          },
        },
      });
    }
  });

  it('scopes media assets and status recovery by tenantId, connectionId and providerInstanceKey', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const withMedia = new FakeMessagingTransportDouble();
    withMedia.seedMediaAsset(
      {
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        mediaRef: 'media-pdf-1',
      },
      {
        declaredMimeType: 'application/pdf',
        bytes,
      },
    );
    withMedia.scriptStatusRecovery(
      {
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        correlationRef: 'corr-1',
        providerMessageId: 'wamid-1',
      },
      {
        kind: 'known',
        state: 'DELIVERED',
        providerMessageId: 'wamid-1',
        observedAt: '2026-12-07T15:05:00.000Z',
      },
    );

    expect(
      await withMedia.readMessageMedia({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        providerMessageId: 'msg-1',
        externalSenderId: 'lid-1',
        mediaRef: 'media-pdf-1',
      }),
    ).toEqual({
      kind: 'bytes',
      declaredMimeType: 'application/pdf',
      bytes,
    });
    expect(
      await withMedia.readMessageMedia({
        tenantId: 'tenant-2',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        providerMessageId: 'msg-1',
        externalSenderId: 'lid-1',
        mediaRef: 'media-pdf-1',
      }),
    ).toEqual({
      kind: 'failed',
      failure: { code: 'not_found', detail: 'media_not_found' },
    });
    expect(
      await withMedia.recoverStatus({
        tenantId: 'tenant-2',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        correlationRef: 'corr-1',
        providerMessageId: 'wamid-1',
      }),
    ).toEqual({ kind: 'unresolved', reason: 'not_found' });

    const withoutCapabilities = new FakeMessagingTransportDouble({
      capabilities: { inboundMediaDownload: false, statusRecovery: false },
    });
    expect(
      await withoutCapabilities.readMessageMedia({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        providerMessageId: 'msg-1',
        externalSenderId: 'lid-1',
        mediaRef: 'media-pdf-1',
      }),
    ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
    expect(
      await withoutCapabilities.recoverStatus({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
        correlationRef: 'corr-1',
      }),
    ).toEqual({ kind: 'unsupported', reason: 'capability_unavailable' });
  });
});

describe('FakeMessagingSessionLifecycleDouble', () => {
  it('supports tenant-scoped ensureInstance, connection reads and QR challenges independently of transport', async () => {
    const lifecycle = new FakeMessagingSessionLifecycleDouble({
      now: () => '2026-12-07T15:10:00.000Z',
    });

    const first = await lifecycle.ensureInstance({
      tenantId: 'tenant-1',
      connectionId: 'conn-1',
      providerInstanceKey: 'inst-1',
      webhookCredentialRef: { credentialRef: 'cred-1' },
    });
    const second = await lifecycle.ensureInstance({
      tenantId: 'tenant-1',
      connectionId: 'conn-1',
      providerInstanceKey: 'inst-1',
      webhookCredentialRef: { credentialRef: 'cred-1' },
    });

    expect(first).toEqual({
      kind: 'ready',
      providerInstanceKey: 'inst-1',
      alreadyExisted: false,
    });
    expect(second).toEqual({
      kind: 'ready',
      providerInstanceKey: 'inst-1',
      alreadyExisted: true,
    });

    lifecycle.seedQrChallenge({
      tenantId: 'tenant-1',
      connectionId: 'conn-1',
      providerInstanceKey: 'inst-1',
      qrData: 'synthetic-qr-token',
      observedAt: '2026-12-07T15:11:00.000Z',
    });
    expect(
      await lifecycle.readQr({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
      }),
    ).toMatchObject({
      kind: 'challenge',
      challenge: { qrData: 'synthetic-qr-token' },
    });
    // Different tenant with same instance key cannot see tenant-1's QR.
    expect(
      await lifecycle.readQr({
        tenantId: 'tenant-2',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
      }),
    ).toEqual({ kind: 'unavailable', reason: 'not_ready' });

    lifecycle.seedConnectionState({
      tenantId: 'tenant-1',
      connectionId: 'conn-1',
      providerInstanceKey: 'inst-1',
      state: 'CONNECTED',
      observedAt: '2026-12-07T15:12:00.000Z',
    });
    expect(
      await lifecycle.readConnection({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
      }),
    ).toMatchObject({
      kind: 'observed',
      observation: { state: 'CONNECTED' },
    });
    expect(
      await lifecycle.readQr({
        tenantId: 'tenant-1',
        connectionId: 'conn-1',
        providerInstanceKey: 'inst-1',
      }),
    ).toMatchObject({
      kind: 'already_connected',
      observation: { state: 'CONNECTED' },
    });
  });
});
