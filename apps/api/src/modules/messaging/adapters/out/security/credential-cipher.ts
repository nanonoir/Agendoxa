// Server-only AES-256-GCM credential envelope cipher for encrypted webhook
// HMAC secrets stored in PostgreSQL (MSG-04, ADR-0002, ND-6A).
// Zero external dependencies: uses `node:crypto`.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const ENVELOPE_PREFIX = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export interface CredentialCipher {
  encrypt(plaintext: string): string;
  decrypt(envelope: string): string;
}

export const CREDENTIAL_CIPHER = Symbol('CREDENTIAL_CIPHER');

/**
 * Derives a 32-byte AES-256 key from either a 64-char hex string or a
 * high-entropy UTF-8 secret (>= 32 bytes). Rejects short/blank keys.
 */
function deriveAes256Key(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (Buffer.byteLength(trimmed, 'utf8') < 32) {
    throw new Error(
      'MESSAGING_CREDENTIALS_KEY must be a 64-char hex string or at least 32 bytes',
    );
  }
  return createHash('sha256').update(trimmed, 'utf8').digest();
}

export class AesGcmCredentialCipher implements CredentialCipher {
  private readonly key: Buffer;

  constructor(rawKey: string) {
    this.key = deriveAes256Key(rawKey);
  }

  encrypt(plaintext: string): string {
    if (!plaintext) {
      throw new Error('Cannot encrypt empty secret');
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      ENVELOPE_PREFIX,
      iv.toString('base64url'),
      tag.toString('base64url'),
      encrypted.toString('base64url'),
    ].join(':');
  }

  decrypt(envelope: string): string {
    const parts = envelope.split(':');
    if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
      throw new Error('Unsupported encrypted credential envelope format');
    }
    const iv = Buffer.from(parts[1] ?? '', 'base64url');
    const tag = Buffer.from(parts[2] ?? '', 'base64url');
    const ciphertext = Buffer.from(parts[3] ?? '', 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
      throw new Error('Malformed encrypted credential envelope');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}

export function generateWebhookSecret(): string {
  return randomBytes(32).toString('base64url');
}
