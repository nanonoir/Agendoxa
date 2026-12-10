import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  channelConnectionSchema,
  conversationSummarySchema,
  messageItemSchema,
  publicWhatsappLinkListSchema,
} from '@agendoxa/shared';
import { describe, expect, it } from 'vitest';
import {
  AesGcmCredentialCipher,
  generateWebhookSecret,
} from '../../src/modules/messaging/adapters/out/security/credential-cipher.js';

describe('AesGcmCredentialCipher & shared messaging fixtures (MSG-04)', () => {
  it('encrypts and decrypts webhook secrets with authenticated envelopes and detects tampering', () => {
    const cipher = new AesGcmCredentialCipher(
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    );
    const secret = generateWebhookSecret();
    const enc1 = cipher.encrypt(secret);
    const enc2 = cipher.encrypt(secret);

    expect(enc1.startsWith('v1:')).toBe(true);
    expect(enc1).not.toBe(enc2);
    expect(enc1).not.toContain(secret);
    expect(cipher.decrypt(enc1)).toBe(secret);
    expect(cipher.decrypt(enc2)).toBe(secret);

    // Tampered ciphertext must throw.
    const parts = enc1.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA${parts[3]?.slice(4) ?? ''}`;
    expect(() => cipher.decrypt(tampered)).toThrow();
  });

  it('rejects short encryption keys', () => {
    expect(() => new AesGcmCredentialCipher('too-short')).toThrow();
  });

  it('validates packages/shared/fixtures/messaging.examples.json against shared Zod contracts', () => {
    const fixturePath = fileURLToPath(
      new URL(
        '../../../../packages/shared/fixtures/messaging.examples.json',
        import.meta.url,
      ),
    );
    const examples = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      channelConnection: unknown;
      publicWhatsappLinks: unknown;
      conversationSummary: unknown;
      messageItem: unknown;
    };

    expect(
      channelConnectionSchema.parse(examples.channelConnection),
    ).toBeDefined();
    expect(
      publicWhatsappLinkListSchema.parse(examples.publicWhatsappLinks),
    ).toBeDefined();
    expect(
      conversationSummarySchema.parse(examples.conversationSummary),
    ).toBeDefined();
    expect(messageItemSchema.parse(examples.messageItem)).toBeDefined();
  });
});
