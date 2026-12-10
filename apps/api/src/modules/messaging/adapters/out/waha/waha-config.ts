// Configuration, private-network enforcement, and bounded HMAC secret rotation
// for the WAHA/GOWS adapter (MSG-03 #112, ADR-0002, ND-5A, ND-6A).
//
// Security invariants:
// - WAHA must be reachable only over a private/internal network or loopback;
//   public hosts and cloud-metadata link-local addresses are rejected.
// - Outbound WAHA `apiKey` is strictly separate from inbound webhook HMAC
//   secrets and from CRM operator sessions.
// - Rotated previous HMAC keys always require a finite expiration timestamp
//   within a bounded transition window (never indefinite).
// - Secrets never appear in errors, serialized config objects, or logs.

export const DEFAULT_WAHA_TIMEOUT_MS = 10_000;
export const DEFAULT_WAHA_PRESENCE_TIMEOUT_MS = 2_500;
export const DEFAULT_WAHA_MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MiB (INT-DM-09)
export const DEFAULT_MAX_SECRET_ROTATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const SAFE_SESSION_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_MEDIA_FILENAME_PATTERN = /^[A-Za-z0-9._@-]{1,255}$/;
const INTERNAL_DOCKER_HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PRIVATE_DNS_SUFFIXES = ['.internal', '.local', '.lan', '.docker'];

export interface ExpiringWebhookSecret {
  readonly key: string;
  /** UTC epoch milliseconds after which this previous key is no longer accepted. */
  readonly expiresAtMs: number;
}

export interface RotatingWebhookSecret {
  readonly activeKey: string;
  /** Optional previous keys accepted only until their finite `expiresAtMs`. */
  readonly previousKeys?: readonly ExpiringWebhookSecret[];
}

export interface WebhookSecretLookup {
  readonly credentialRef: string;
  readonly providerInstanceKey: string;
  readonly connectionId?: string;
  /** Optional clock override in epoch milliseconds (defaults to `Date.now()`). */
  readonly nowMs?: number;
}

/**
 * Resolves webhook HMAC verification keys by trusted credential reference and
 * connection/instance scope. Keeps inbound webhook secrets isolated from
 * outbound WAHA API keys and CRM credentials (ND-6A).
 */
export interface WebhookSecretResolver {
  resolveVerificationKeys(
    lookup: WebhookSecretLookup,
  ): Promise<readonly string[] | undefined>;
  resolveActiveKey?(lookup: WebhookSecretLookup): Promise<string | undefined>;
}

export interface WebhookSecretBinding {
  readonly credentialRef: string;
  readonly providerInstanceKey: string;
  readonly connectionId?: string;
  readonly secret: RotatingWebhookSecret;
}

export interface InMemoryWebhookSecretResolverOptions {
  /** Maximum allowed transition window from registration/now for previous keys. */
  readonly maxRotationWindowMs?: number;
  readonly now?: () => number;
}

function bindingKey(
  credentialRef: string,
  providerInstanceKey: string,
  connectionId?: string,
): string {
  return JSON.stringify([
    credentialRef.trim(),
    providerInstanceKey.trim(),
    connectionId?.trim() ?? null,
  ]);
}

/**
 * Deterministic server-side secret resolver supporting active + bounded
 * expiring previous HMAC keys per `(credentialRef, providerInstanceKey, connectionId?)`.
 */
export class InMemoryWebhookSecretResolver implements WebhookSecretResolver {
  private readonly entries = new Map<string, RotatingWebhookSecret>();
  private readonly maxRotationWindowMs: number;
  private readonly now: () => number;

  constructor(
    bindings: readonly WebhookSecretBinding[] = [],
    options: InMemoryWebhookSecretResolverOptions = {},
  ) {
    const maxWindow =
      options.maxRotationWindowMs ?? DEFAULT_MAX_SECRET_ROTATION_WINDOW_MS;
    if (!Number.isFinite(maxWindow) || maxWindow <= 0) {
      throw new RangeError(
        'maxRotationWindowMs must be a positive finite number',
      );
    }
    this.maxRotationWindowMs = maxWindow;
    this.now = options.now ?? (() => Date.now());

    for (const binding of bindings) {
      this.register(binding);
    }
  }

  register(binding: WebhookSecretBinding): void {
    const credentialRef = binding.credentialRef.trim();
    const providerInstanceKey = binding.providerInstanceKey.trim();
    const activeKey = binding.secret.activeKey.trim();

    if (!credentialRef || !providerInstanceKey) {
      throw new Error(
        'Webhook secret binding requires non-empty credentialRef and providerInstanceKey',
      );
    }
    if (!activeKey) {
      throw new Error('Webhook secret binding requires a non-empty activeKey');
    }

    const nowMs = this.now();
    const previousKeys: ExpiringWebhookSecret[] = [];
    for (const prev of binding.secret.previousKeys ?? []) {
      const key = prev.key.trim();
      if (!key) {
        throw new Error('Previous webhook secret key must be non-empty');
      }
      if (!Number.isFinite(prev.expiresAtMs)) {
        throw new Error(
          'Previous webhook secret key requires a finite expiresAtMs timestamp',
        );
      }
      if (prev.expiresAtMs - nowMs > this.maxRotationWindowMs) {
        throw new RangeError(
          'Previous webhook secret expiration exceeds allowed rotation transition window',
        );
      }
      previousKeys.push(Object.freeze({ key, expiresAtMs: prev.expiresAtMs }));
    }

    const stored: RotatingWebhookSecret = Object.freeze({
      activeKey,
      ...(previousKeys.length > 0
        ? { previousKeys: Object.freeze(previousKeys) }
        : {}),
    });

    this.entries.set(
      bindingKey(credentialRef, providerInstanceKey, binding.connectionId),
      stored,
    );
  }

  resolveVerificationKeys(
    lookup: WebhookSecretLookup,
  ): Promise<readonly string[] | undefined> {
    const record = this.findRecord(lookup);
    if (!record) {
      return Promise.resolve(undefined);
    }

    const nowMs = lookup.nowMs ?? this.now();
    const validKeys: string[] = [record.activeKey];
    for (const prev of record.previousKeys ?? []) {
      if (
        prev.expiresAtMs > nowMs &&
        prev.expiresAtMs - nowMs <= this.maxRotationWindowMs &&
        !validKeys.includes(prev.key)
      ) {
        validKeys.push(prev.key);
      }
    }
    return Promise.resolve(Object.freeze(validKeys));
  }

  resolveActiveKey(lookup: WebhookSecretLookup): Promise<string | undefined> {
    const record = this.findRecord(lookup);
    return Promise.resolve(record?.activeKey);
  }

  /** Prevents accidental secret leakage if serialized. */
  toJSON(): Record<string, unknown> {
    return {
      registeredBindings: this.entries.size,
      maxRotationWindowMs: this.maxRotationWindowMs,
    };
  }

  private findRecord(
    lookup: WebhookSecretLookup,
  ): RotatingWebhookSecret | undefined {
    const credentialRef = lookup.credentialRef.trim();
    const providerInstanceKey = lookup.providerInstanceKey.trim();
    if (!credentialRef || !providerInstanceKey) {
      return undefined;
    }

    if (lookup.connectionId?.trim()) {
      const exact = this.entries.get(
        bindingKey(credentialRef, providerInstanceKey, lookup.connectionId),
      );
      if (exact) {
        return exact;
      }
    }

    return this.entries.get(
      bindingKey(credentialRef, providerInstanceKey, undefined),
    );
  }
}

function parseIpv4Octets(hostname: string): readonly number[] | undefined {
  const parts = hostname.split('.');
  if (parts.length !== 4) {
    return undefined;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const num = Number(part);
    if (num < 0 || num > 255) {
      return undefined;
    }
    octets.push(num);
  }
  return octets;
}

function isAllowedPrivateIpv4(octets: readonly number[]): boolean {
  const [a, b] = octets;
  if (a === undefined || b === undefined) {
    return false;
  }
  // Explicitly block link-local / cloud metadata 169.254.0.0/16 and 0.0.0.0/8.
  if (a === 169 && b === 254) {
    return false;
  }
  if (a === 0) {
    return false;
  }
  // Loopback 127.0.0.0/8
  if (a === 127) {
    return true;
  }
  // RFC 1918 private ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  if (a === 10) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  return false;
}

function isAllowedPrivateIpv6(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (normalized === '::1') {
    return true;
  }
  // Reject IPv4-mapped IPv6 unless the mapped IPv4 itself is strictly private.
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    const octets = parseIpv4Octets(mapped);
    if (octets) {
      return isAllowedPrivateIpv4(octets);
    }
    // Node URL normalizes ::ffff:a.b.c.d into hex form ::ffff:xxxx:yyyy.
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1] ?? '', 16);
      const lo = Number.parseInt(hexMatch[2] ?? '', 16);
      return isAllowedPrivateIpv4([
        (hi >> 8) & 0xff,
        hi & 0xff,
        (lo >> 8) & 0xff,
        lo & 0xff,
      ]);
    }
    return false;
  }
  // Reject link-local fe80::/10 explicitly.
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) {
    return false;
  }
  // Unique Local Addresses fc00::/7 (fc00:: - fdff::).
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) {
    return true;
  }
  return false;
}

/**
 * Enforces ADR-0002 private-network policy on WAHA endpoint URLs.
 * Rejects public internet hosts, embedded credentials, query/fragment parts,
 * non-HTTP(S) schemes, and link-local cloud metadata addresses.
 */
export function isPrivateNetworkHost(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase();
  if (!hostname) {
    return false;
  }
  if (hostname === 'localhost' || hostname === 'host.docker.internal') {
    return true;
  }
  if (hostname.includes(':')) {
    return isAllowedPrivateIpv6(hostname);
  }
  const ipv4 = parseIpv4Octets(hostname);
  if (ipv4) {
    return isAllowedPrivateIpv4(ipv4);
  }
  // Single-label internal Docker/Kubernetes service hostnames (e.g. `waha`, `waha-qual`).
  if (!hostname.includes('.')) {
    return INTERNAL_DOCKER_HOSTNAME_PATTERN.test(hostname);
  }
  return PRIVATE_DNS_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

export function validatePrivateHttpUrl(rawUrl: string, label: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(`${label} must be a non-empty URL`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid HTTP(S) URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http: or https: protocol`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials in the URL`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${label} must not include query parameters or fragments`);
  }
  if (!isPrivateNetworkHost(parsed.hostname)) {
    throw new Error(
      `${label} host must stay on a private/internal network or loopback`,
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

export function isSafeWahaSessionName(value: string): boolean {
  if (!SAFE_SESSION_NAME_PATTERN.test(value)) {
    return false;
  }
  return value !== '.' && value !== '..' && !value.includes('..');
}

export function isSafeWahaMediaFilename(value: string): boolean {
  if (!SAFE_MEDIA_FILENAME_PATTERN.test(value)) {
    return false;
  }
  return value !== '.' && value !== '..' && !value.includes('..');
}

export interface WahaAdapterConfigInput {
  /** Private-network base URL of the pinned WAHA instance (e.g. `http://127.0.0.1:3100`). */
  readonly baseUrl: string;
  /** Outbound WAHA REST API key (strictly separate from inbound webhook HMAC secrets). */
  readonly apiKey: string;
  /** Request timeout for standard transport and session lifecycle calls. */
  readonly timeoutMs?: number;
  /** Short timeout for best-effort presence operations (sendSeen / typing). */
  readonly presenceTimeoutMs?: number;
  /** Maximum allowed media download size in bytes (default 10 MiB per INT-DM-09). */
  readonly maxMediaBytes?: number;
  /** Private-network webhook callback URL configured on sessions created via `ensureInstance`. */
  readonly webhookCallbackUrl?: string;
  /** Enables WAHA GOWS `storage.messages` on session creation for `recoverStatus` (ND-5A). */
  readonly enableMessageStorage?: boolean;
  /** Optional capability switches (useful for explicit degradation). */
  readonly inboundMediaDownload?: boolean;
  readonly statusRecovery?: boolean;
  readonly readReceipts?: boolean;
  readonly typingIndicators?: boolean;
}

export interface ValidatedWahaAdapterConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly presenceTimeoutMs: number;
  readonly maxMediaBytes: number;
  readonly webhookCallbackUrl?: string;
  readonly enableMessageStorage: boolean;
  readonly inboundMediaDownload: boolean;
  readonly statusRecovery: boolean;
  readonly readReceipts: boolean;
  readonly typingIndicators: boolean;
}

function validatePositiveFiniteInt(value: number, label: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer`);
  }
  return value;
}

export function validateWahaAdapterConfig(
  input: WahaAdapterConfigInput,
): ValidatedWahaAdapterConfig {
  const baseUrl = validatePrivateHttpUrl(input.baseUrl, 'WAHA baseUrl');
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new Error('WAHA apiKey must be non-empty');
  }

  const timeoutMs = validatePositiveFiniteInt(
    input.timeoutMs ?? DEFAULT_WAHA_TIMEOUT_MS,
    'WAHA timeoutMs',
  );
  const presenceTimeoutMs = validatePositiveFiniteInt(
    input.presenceTimeoutMs ?? DEFAULT_WAHA_PRESENCE_TIMEOUT_MS,
    'WAHA presenceTimeoutMs',
  );
  const maxMediaBytes = validatePositiveFiniteInt(
    input.maxMediaBytes ?? DEFAULT_WAHA_MAX_MEDIA_BYTES,
    'WAHA maxMediaBytes',
  );

  const webhookCallbackUrl =
    input.webhookCallbackUrl !== undefined
      ? validatePrivateHttpUrl(
          input.webhookCallbackUrl,
          'WAHA webhookCallbackUrl',
        )
      : undefined;

  return Object.freeze({
    baseUrl,
    apiKey,
    timeoutMs,
    presenceTimeoutMs,
    maxMediaBytes,
    ...(webhookCallbackUrl !== undefined ? { webhookCallbackUrl } : {}),
    enableMessageStorage: input.enableMessageStorage ?? true,
    inboundMediaDownload: input.inboundMediaDownload ?? true,
    statusRecovery: input.statusRecovery ?? true,
    readReceipts: input.readReceipts ?? true,
    typingIndicators: input.typingIndicators ?? true,
  });
}
