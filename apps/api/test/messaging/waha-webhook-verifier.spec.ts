import { describe, expect, it } from 'vitest';
import {
  WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
  WAHA_WEBHOOK_HMAC_HEADER,
  WahaWebhookVerifier,
  computeWahaWebhookHmacSha512,
} from '../../src/modules/messaging/adapters/in/webhook/waha-webhook-verifier.js';
import { InMemoryWebhookSecretResolver } from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import { WAHA_PROVIDER_ID } from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';
import {
  FIXTURE_TIMESTAMPS,
  identityAndAttributionFixtures,
  webhookAuthenticationFixtures,
} from '../conformance/messaging-transport.fixtures.js';

const encoder = new TextEncoder();

describe('WahaWebhookVerifier (MSG-03 I2)', () => {
  const activeKey = 'waha-hmac-active-secret-v2';
  const previousKey = 'waha-hmac-previous-secret-v1';

  function createVerifier(nowRef: { value: number }) {
    const secretResolver = new InMemoryWebhookSecretResolver(
      [
        {
          credentialRef:
            webhookAuthenticationFixtures.primaryCredential.credentialRef,
          providerInstanceKey:
            identityAndAttributionFixtures.activePrimary.providerInstanceKey,
          connectionId:
            identityAndAttributionFixtures.activePrimary.connectionId,
          secret: {
            activeKey,
            previousKeys: [
              { key: previousKey, expiresAtMs: nowRef.value + 30_000 },
            ],
          },
        },
      ],
      { now: () => nowRef.value },
    );

    return new WahaWebhookVerifier({
      secretResolver,
      now: () => nowRef.value,
    });
  }

  it('authenticates valid HMAC-SHA512 over exact rawBody bytes and emits branded cryptographic ingress', async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const verifier = createVerifier(nowRef);
    const rawBody = encoder.encode(
      JSON.stringify({ event: 'message.any', session: 'inst-alpha-main' }),
    );
    const signature = computeWahaWebhookHmacSha512(rawBody, activeKey);

    const result = await verifier.verifyWebhookIngress({
      rawBody,
      headers: {
        'X-Webhook-Hmac': signature,
        'X-Webhook-Hmac-Algorithm': 'sha512',
      },
      credential: webhookAuthenticationFixtures.primaryCredential,
      assignment: identityAndAttributionFixtures.activePrimary,
      receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
    });

    expect(result.kind).toBe('authenticated');
    if (result.kind === 'authenticated') {
      expect(result.ingress.provider).toBe(WAHA_PROVIDER_ID);
      expect(result.ingress.authenticationKind).toBe('cryptographic_signature');
      expect(result.ingress.assignment).toEqual(
        identityAndAttributionFixtures.activePrimary,
      );
      expect(result.ingress.parsedPayload).toEqual({
        event: 'message.any',
        session: 'inst-alpha-main',
      });
    }
  });

  it('accepts rotated previous key within transition window and rejects it once expired', async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const verifier = createVerifier(nowRef);
    const rawBody = encoder.encode('{"event":"session.status"}');
    const prevSignature = computeWahaWebhookHmacSha512(rawBody, previousKey);

    const duringWindow = await verifier.verifyWebhookIngress({
      rawBody,
      headers: {
        [WAHA_WEBHOOK_HMAC_HEADER]: prevSignature,
        [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
      },
      credential: webhookAuthenticationFixtures.primaryCredential,
      assignment: identityAndAttributionFixtures.activePrimary,
      receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
    });
    expect(duringWindow.kind).toBe('authenticated');

    nowRef.value += 30_000;
    const afterExpiry = await verifier.verifyWebhookIngress({
      rawBody,
      headers: {
        [WAHA_WEBHOOK_HMAC_HEADER]: prevSignature,
        [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha512',
      },
      credential: webhookAuthenticationFixtures.primaryCredential,
      assignment: identityAndAttributionFixtures.activePrimary,
      receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
    });
    expect(afterExpiry).toEqual({
      kind: 'rejected',
      reason: 'invalid_signature',
    });
  });

  it('enforces maxBodyBytes BEFORE signature verification, lookup or JSON parsing', async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const verifier = createVerifier(nowRef);
    const oversized = new Uint8Array(64).fill(0x7b);

    const result = await verifier.verifyWebhookIngress({
      rawBody: oversized,
      headers: {},
      credential: webhookAuthenticationFixtures.blankCredential,
      assignment: identityAndAttributionFixtures.activePrimary,
      receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      maxBodyBytes: 32,
    });

    expect(result).toEqual({
      kind: 'rejected',
      reason: 'payload_too_large',
      maxBodyBytes: 32,
      actualBytes: 64,
    });
  });

  it('rejects unsupported algorithms, duplicate/ambiguous headers, wrong lengths, and body-tampered payloads', async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const verifier = createVerifier(nowRef);
    const rawBody = encoder.encode('{"event":"message.any"}');
    const validSig = computeWahaWebhookHmacSha512(rawBody, activeKey);

    // Unsupported algorithm header
    expect(
      await verifier.verifyWebhookIngress({
        rawBody,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: validSig,
          [WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER]: 'sha256',
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'invalid_signature' });

    // Duplicate case-variant HMAC headers (ambiguous)
    expect(
      await verifier.verifyWebhookIngress({
        rawBody,
        headers: {
          'X-Webhook-Hmac': validSig,
          'x-webhook-hmac': validSig,
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'invalid_signature' });

    // Multi-value HMAC header array (ambiguous)
    expect(
      await verifier.verifyWebhookIngress({
        rawBody,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: [validSig, validSig],
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'invalid_signature' });

    // Non-hex / truncated digest
    expect(
      await verifier.verifyWebhookIngress({
        rawBody,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: 'not-a-valid-hex-digest',
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'invalid_signature' });

    // Single-byte tampered rawBody fails HMAC
    const tamperedBody = encoder.encode('{"event":"message.anX"}');
    expect(
      await verifier.verifyWebhookIngress({
        rawBody: tamperedBody,
        headers: { [WAHA_WEBHOOK_HMAC_HEADER]: validSig },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'invalid_signature' });
  });

  it('rejects missing credentials and malformed JSON / non-object / invalid UTF-8 after valid HMAC', async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const verifier = createVerifier(nowRef);

    // Unknown connection scope
    const rawValid = encoder.encode('{"event":"message.any"}');
    expect(
      await verifier.verifyWebhookIngress({
        rawBody: rawValid,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
            rawValid,
            activeKey,
          ),
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activeOtherTenant,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      }),
    ).toEqual({ kind: 'rejected', reason: 'missing_credentials' });

    for (const badBytes of [
      encoder.encode(webhookAuthenticationFixtures.malformedJsonRawBody),
      ...webhookAuthenticationFixtures.nonObjectJsonPayloads.map((s) =>
        encoder.encode(s),
      ),
      webhookAuthenticationFixtures.invalidUtf8Bytes,
    ]) {
      const result = await verifier.verifyWebhookIngress({
        rawBody: badBytes,
        headers: {
          [WAHA_WEBHOOK_HMAC_HEADER]: computeWahaWebhookHmacSha512(
            badBytes,
            activeKey,
          ),
        },
        credential: webhookAuthenticationFixtures.primaryCredential,
        assignment: identityAndAttributionFixtures.activePrimary,
        receivedAt: FIXTURE_TIMESTAMPS.receivedAt,
      });
      expect(result).toEqual({ kind: 'rejected', reason: 'malformed_payload' });
    }
  });
});
