// Inbound cryptographic webhook verifier for WAHA/GOWS (MSG-03 #112, ND-6A).
// Lives under `messaging/adapters/in/webhook/` so only inbound adapters import
// `createAuthenticatedWebhookIngress` (MSG-02 PR #147 boundary enforcement).
//
// Security invariants:
// 1. Enforces `maxBodyBytes` on `rawBody.byteLength` BEFORE credential lookup,
//    HMAC computation, UTF-8 decoding, or JSON parsing.
// 2. Computes HMAC-SHA512 directly over `rawBody: Uint8Array` without copying.
// 3. Rejects missing, duplicate, multi-value, malformed, or unsupported-algo
//    authentication headers.
// 4. Compares digests with `node:crypto` `timingSafeEqual` against the active
//    key and any non-expired previous keys from `WebhookSecretResolver`.
// 5. Decodes UTF-8 fatally and parses JSON exactly once into a plain object.
// 6. Never trusts tenant, phone, displayName, or apiKey fields from the body.

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  type VerifyWebhookIngressInput,
  type WebhookHeaders,
  type WebhookIngressVerificationResult,
} from '../../../application/ports/index.js';
import type { WebhookSecretResolver } from '../../out/waha/waha-config.js';
import { WAHA_PROVIDER_ID } from '../../out/waha/waha-pinning.js';
import { createAuthenticatedWebhookIngress } from './authenticated-webhook-ingress.factory.js';

export const WAHA_WEBHOOK_HMAC_HEADER = 'x-webhook-hmac';
export const WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER = 'x-webhook-hmac-algorithm';
export const WAHA_WEBHOOK_HMAC_ALGORITHM = 'sha512';

const SHA512_HEX_PATTERN = /^[0-9a-f]{128}$/i;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

type HeaderLookupResult =
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'present'; readonly value: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSingleHeaderStrict(
  headers: WebhookHeaders,
  targetHeaderLower: string,
): HeaderLookupResult {
  let found: string | undefined;
  let count = 0;

  for (const [key, rawValue] of Object.entries(headers)) {
    if (key.toLowerCase() !== targetHeaderLower) {
      continue;
    }
    if (rawValue === undefined) {
      continue;
    }
    if (Array.isArray(rawValue)) {
      if (rawValue.length === 0) {
        continue;
      }
      if (rawValue.length > 1) {
        return { kind: 'ambiguous' };
      }
      const first = rawValue[0];
      if (typeof first !== 'string') {
        return { kind: 'ambiguous' };
      }
      found = first;
      count += 1;
      continue;
    }
    if (typeof rawValue !== 'string') {
      return { kind: 'ambiguous' };
    }
    found = rawValue;
    count += 1;
  }

  if (count === 0) {
    return { kind: 'missing' };
  }
  if (count > 1 || found === undefined) {
    return { kind: 'ambiguous' };
  }
  const trimmed = found.trim();
  if (!trimmed) {
    return { kind: 'missing' };
  }
  return { kind: 'present', value: trimmed };
}

/**
 * Computes WAHA's lowercase hex HMAC-SHA512 digest directly over exact raw bytes
 * without copying `rawBody`.
 */
export function computeWahaWebhookHmacSha512(
  rawBody: Uint8Array,
  secret: string,
): string {
  return createHmac(WAHA_WEBHOOK_HMAC_ALGORITHM, secret)
    .update(rawBody)
    .digest('hex');
}

export interface WahaWebhookVerifierOptions {
  readonly secretResolver: WebhookSecretResolver;
  readonly now?: () => number;
}

export class WahaWebhookVerifier {
  private readonly secretResolver: WebhookSecretResolver;
  private readonly now: () => number;

  constructor(options: WahaWebhookVerifierOptions) {
    this.secretResolver = options.secretResolver;
    this.now = options.now ?? (() => Date.now());
  }

  async verifyWebhookIngress(
    input: VerifyWebhookIngressInput,
  ): Promise<WebhookIngressVerificationResult> {
    const maxBodyBytes = input.maxBodyBytes ?? DEFAULT_WEBHOOK_MAX_BODY_BYTES;
    if (!Number.isFinite(maxBodyBytes) || maxBodyBytes < 0) {
      throw new RangeError('maxBodyBytes must be a finite non-negative number');
    }

    // 1. Enforce body size cap BEFORE any authentication, lookup, or parsing.
    const actualBytes = input.rawBody.byteLength;
    if (actualBytes > maxBodyBytes) {
      return {
        kind: 'rejected',
        reason: 'payload_too_large',
        maxBodyBytes,
        actualBytes,
      };
    }

    // 2. Validate trusted credentialRef and strict presence of HMAC headers.
    const credentialRef = input.credential.credentialRef.trim();
    const hmacHeader = readSingleHeaderStrict(
      input.headers,
      WAHA_WEBHOOK_HMAC_HEADER,
    );
    const algoHeader = readSingleHeaderStrict(
      input.headers,
      WAHA_WEBHOOK_HMAC_ALGORITHM_HEADER,
    );

    if (!credentialRef || hmacHeader.kind === 'missing') {
      return { kind: 'rejected', reason: 'missing_credentials' };
    }
    if (hmacHeader.kind === 'ambiguous' || algoHeader.kind === 'ambiguous') {
      return { kind: 'rejected', reason: 'invalid_signature' };
    }
    if (
      algoHeader.kind === 'present' &&
      algoHeader.value.toLowerCase() !== WAHA_WEBHOOK_HMAC_ALGORITHM
    ) {
      return { kind: 'rejected', reason: 'invalid_signature' };
    }
    if (!SHA512_HEX_PATTERN.test(hmacHeader.value)) {
      return { kind: 'rejected', reason: 'invalid_signature' };
    }

    // 3. Resolve active + non-expired previous keys for this connection scope.
    const connectionId =
      'connectionId' in input.assignment
        ? input.assignment.connectionId
        : undefined;
    const candidateKeys = await this.secretResolver.resolveVerificationKeys({
      credentialRef,
      providerInstanceKey: input.assignment.providerInstanceKey,
      ...(connectionId !== undefined ? { connectionId } : {}),
      nowMs: this.now(),
    });
    if (!candidateKeys || candidateKeys.length === 0) {
      return { kind: 'rejected', reason: 'missing_credentials' };
    }

    // 4. Constant-time HMAC-SHA512 comparison directly over rawBody bytes.
    const providedDigest = Buffer.from(hmacHeader.value, 'hex');
    let matched = false;
    for (const candidateKey of candidateKeys) {
      const expectedDigest = createHmac(
        WAHA_WEBHOOK_HMAC_ALGORITHM,
        candidateKey,
      )
        .update(input.rawBody)
        .digest();
      if (
        expectedDigest.byteLength === providedDigest.byteLength &&
        timingSafeEqual(expectedDigest, providedDigest)
      ) {
        matched = true;
      }
    }

    if (!matched) {
      return { kind: 'rejected', reason: 'invalid_signature' };
    }

    // 5. Single fatal UTF-8 decode and single JSON.parse into a plain object.
    let parsedPayload: unknown;
    try {
      const decodedText = utf8Decoder.decode(input.rawBody);
      parsedPayload = JSON.parse(decodedText);
    } catch {
      return { kind: 'rejected', reason: 'malformed_payload' };
    }

    if (!isPlainRecord(parsedPayload)) {
      return { kind: 'rejected', reason: 'malformed_payload' };
    }

    // 6. Emit branded AuthenticatedWebhookIngress bound to trusted assignment.
    const ingress = createAuthenticatedWebhookIngress({
      provider: WAHA_PROVIDER_ID,
      assignment: input.assignment,
      receivedAt: input.receivedAt,
      parsedPayload,
      authenticationKind: 'cryptographic_signature',
    });

    return { kind: 'authenticated', ingress };
  }
}
