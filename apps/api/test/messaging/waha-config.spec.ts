import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_SECRET_ROTATION_WINDOW_MS,
  InMemoryWebhookSecretResolver,
  isPrivateNetworkHost,
  isSafeWahaMediaFilename,
  isSafeWahaSessionName,
  validatePrivateHttpUrl,
  validateWahaAdapterConfig,
} from '../../src/modules/messaging/adapters/out/waha/waha-config.js';
import {
  WAHA_IMAGE_PINS,
  WAHA_LOCAL_IMAGE_PIN,
  WAHA_PINNED_ENGINE,
  WAHA_PINNED_VERSION,
  WAHA_PROVIDER_ID,
} from '../../src/modules/messaging/adapters/out/waha/waha-pinning.js';

describe('WAHA pinning & configuration (MSG-03 I1)', () => {
  it('pins WAHA 2026.11.1 GOWS with immutable amd64 and arm64 digests', () => {
    expect(WAHA_PROVIDER_ID).toBe('waha-gows');
    expect(WAHA_PINNED_VERSION).toBe('2026.11.1');
    expect(WAHA_PINNED_ENGINE).toBe('GOWS');
    expect(WAHA_LOCAL_IMAGE_PIN).toBe(WAHA_IMAGE_PINS.amd64);

    for (const pin of [WAHA_IMAGE_PINS.amd64, WAHA_IMAGE_PINS.arm64]) {
      expect(pin.repository).toBe('devlikeapro/waha');
      expect(pin.indexDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(pin.manifestDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(pin.immutableImageRef).toBe(
        `${pin.repository}@${pin.indexDigest}`,
      );
    }
  });

  it('accepts only private/internal/loopback hosts and rejects public or metadata hosts', () => {
    expect(isPrivateNetworkHost('127.0.0.1')).toBe(true);
    expect(isPrivateNetworkHost('localhost')).toBe(true);
    expect(isPrivateNetworkHost('[::1]')).toBe(true);
    expect(isPrivateNetworkHost('10.20.30.40')).toBe(true);
    expect(isPrivateNetworkHost('172.16.0.5')).toBe(true);
    expect(isPrivateNetworkHost('172.31.255.10')).toBe(true);
    expect(isPrivateNetworkHost('192.168.1.50')).toBe(true);
    expect(isPrivateNetworkHost('waha')).toBe(true);
    expect(isPrivateNetworkHost('waha-qual')).toBe(true);
    expect(isPrivateNetworkHost('host.docker.internal')).toBe(true);
    expect(isPrivateNetworkHost('waha.internal')).toBe(true);

    // Public hosts, link-local cloud metadata and IPv4-mapped public IPv6 must fail.
    expect(isPrivateNetworkHost('169.254.169.254')).toBe(false);
    expect(isPrivateNetworkHost('8.8.8.8')).toBe(false);
    expect(isPrivateNetworkHost('172.32.0.1')).toBe(false);
    expect(isPrivateNetworkHost('example.com')).toBe(false);
    expect(isPrivateNetworkHost('api.whatsapp.com')).toBe(false);
    expect(isPrivateNetworkHost('[fe80::1]')).toBe(false);
    expect(isPrivateNetworkHost('[::ffff:8.8.8.8]')).toBe(false);
    expect(isPrivateNetworkHost('[::ffff:169.254.169.254]')).toBe(false);
  });

  it('rejects credentials, queries, fragments, non-HTTP schemes and public URLs', () => {
    expect(validatePrivateHttpUrl('http://127.0.0.1:3100/', 'test')).toBe(
      'http://127.0.0.1:3100',
    );
    expect(
      validatePrivateHttpUrl('https://waha.internal:3000/sub/', 'test'),
    ).toBe('https://waha.internal:3000/sub');

    expect(() =>
      validatePrivateHttpUrl('http://user:pass@127.0.0.1:3100', 'test'),
    ).toThrow(/credentials/i);
    expect(() =>
      validatePrivateHttpUrl('http://127.0.0.1:3100?apiKey=secret', 'test'),
    ).toThrow(/query/i);
    expect(() =>
      validatePrivateHttpUrl('ftp://127.0.0.1:3100', 'test'),
    ).toThrow(/http/i);
    expect(() =>
      validatePrivateHttpUrl('https://waha.example.com', 'test'),
    ).toThrow(/private/i);
  });

  it('validates adapter config and safe session/media path segments', () => {
    const config = validateWahaAdapterConfig({
      baseUrl: 'http://127.0.0.1:3100/',
      apiKey: 'outbound-api-key-test',
      webhookCallbackUrl: 'http://host.docker.internal:3199/webhooks/waha',
    });

    expect(config.baseUrl).toBe('http://127.0.0.1:3100');
    expect(config.enableMessageStorage).toBe(true);
    expect(config.statusRecovery).toBe(true);
    expect(config.inboundMediaDownload).toBe(true);

    expect(isSafeWahaSessionName('inst-alpha-main')).toBe(true);
    expect(isSafeWahaSessionName('../other')).toBe(false);
    expect(isSafeWahaSessionName('a/b')).toBe(false);

    expect(isSafeWahaMediaFilename('false_5491112345678@c.us_ABC123.jpg')).toBe(
      true,
    );
    expect(isSafeWahaMediaFilename('../secret.env')).toBe(false);
    expect(isSafeWahaMediaFilename('dir/file.jpg')).toBe(false);
  });

  it('supports bounded HMAC secret rotation, expiration, connection isolation and non-leakage', async () => {
    let nowMs = 1_700_000_000_000;
    const resolver = new InMemoryWebhookSecretResolver(
      [
        {
          credentialRef: 'cred-main',
          providerInstanceKey: 'inst-alpha-main',
          connectionId: 'conn-alpha-main',
          secret: {
            activeKey: 'active-secret-v2',
            previousKeys: [
              { key: 'previous-secret-v1', expiresAtMs: nowMs + 60_000 },
            ],
          },
        },
      ],
      { now: () => nowMs },
    );

    // During transition window, both active and previous keys are valid.
    await expect(
      resolver.resolveVerificationKeys({
        credentialRef: 'cred-main',
        providerInstanceKey: 'inst-alpha-main',
        connectionId: 'conn-alpha-main',
      }),
    ).resolves.toEqual(['active-secret-v2', 'previous-secret-v1']);

    // Active key helper returns only the active key.
    await expect(
      resolver.resolveActiveKey({
        credentialRef: 'cred-main',
        providerInstanceKey: 'inst-alpha-main',
        connectionId: 'conn-alpha-main',
      }),
    ).resolves.toBe('active-secret-v2');

    // Cross-connection lookup must not resolve another connection's secret.
    await expect(
      resolver.resolveVerificationKeys({
        credentialRef: 'cred-main',
        providerInstanceKey: 'inst-beta-main',
        connectionId: 'conn-beta-main',
      }),
    ).resolves.toBeUndefined();

    // Once previous key expires, only the active key remains accepted.
    nowMs += 60_000;
    await expect(
      resolver.resolveVerificationKeys({
        credentialRef: 'cred-main',
        providerInstanceKey: 'inst-alpha-main',
        connectionId: 'conn-alpha-main',
      }),
    ).resolves.toEqual(['active-secret-v2']);

    // Indefinite or oversized rotation windows are rejected.
    expect(() =>
      resolver.register({
        credentialRef: 'cred-too-long',
        providerInstanceKey: 'inst-alpha-main',
        secret: {
          activeKey: 'active-secret-v3',
          previousKeys: [
            {
              key: 'forever-secret',
              expiresAtMs: nowMs + DEFAULT_MAX_SECRET_ROTATION_WINDOW_MS + 1,
            },
          ],
        },
      }),
    ).toThrow(/rotation transition window/i);

    // JSON serialization must never leak secret values.
    const serialized = JSON.stringify(resolver);
    expect(serialized).not.toContain('active-secret-v2');
    expect(serialized).not.toContain('previous-secret-v1');
  });
});
