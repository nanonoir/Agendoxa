// Concrete WAHA/GOWS implementation of `MessagingSessionLifecyclePort` (MSG-03 #112).
// Server-only channel setup adapter; never exposed to customer tools or LLM context.
//
// Invariants:
// - Configures WAHA sessions explicitly for `GOWS` with `storage.messages`
//   matching config (`enableMessageStorage`) and disables unnecessary extra
//   storage categories (`groups`, `chats`, `labels`) per ND-5A. `contacts`
//   storage is enabled (ND-5A change, 2026-12-18) so the saved name of senders
//   who wrote can be read (BR-CLI-01).
// - Ignores non-individual feeds (`status`, `groups`, `channels`) at source.
// - Resolves active webhook HMAC keys strictly via `WebhookSecretResolver`
//   and never logs or returns raw secret material.

import { timingSafeEqual } from 'node:crypto';
import type {
  ConnectionSignals,
  ConnectionState,
  EnsureInstanceCommand,
  EnsureInstanceResult,
  MessagingSessionLifecyclePort,
  ReadConnectionCommand,
  ReadConnectionResult,
  ReadQrCommand,
  ReadQrResult,
  UtcInstant,
} from '../../../application/ports/index.js';
import {
  parseWahaCappingResponse,
  parseWahaSessionSignals,
  parseWahaTimelockResponse,
} from './waha-connection-signals.js';
import {
  isSafeWahaSessionName,
  type ValidatedWahaAdapterConfig,
  type WebhookSecretResolver,
} from './waha-config.js';
import {
  WahaHttpClient,
  mapWahaHttpStatusToFailure,
} from './waha-http.client.js';
import { WAHA_PINNED_ENGINE } from './waha-pinning.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractSessionStatus(body: unknown): string | undefined {
  if (!isPlainRecord(body)) {
    return undefined;
  }
  return nonEmptyString(body.status)?.toUpperCase();
}

/** `undefined` for a missing or unknown status: it says nothing about the link. */
function mapSessionStatusToConnectionState(
  status: string | undefined,
): ConnectionState | undefined {
  switch (status) {
    case 'WORKING':
      return 'CONNECTED';
    case 'STOPPED':
    case 'STARTING':
    case 'SCAN_QR_CODE':
    case 'PASSKEY_REQUIRED':
    case 'PASSKEY_CONFIRMATION_REQUIRED':
    case 'FAILED':
      return 'DISCONNECTED';
    default:
      return undefined;
  }
}

function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

const REQUIRED_WEBHOOK_EVENTS = [
  'message.any',
  'message.ack',
  'session.status',
] as const;

function hasMatchingWebhookConfig(
  existingBody: unknown,
  expectedUrl: string,
  expectedKey: string,
): boolean {
  if (!isPlainRecord(existingBody) || !isPlainRecord(existingBody.config)) {
    return false;
  }
  const webhooks = existingBody.config.webhooks;
  if (!Array.isArray(webhooks)) {
    return false;
  }
  return webhooks.some((entry) => {
    if (!isPlainRecord(entry)) {
      return false;
    }
    if (entry.url !== expectedUrl) {
      return false;
    }
    const events = Array.isArray(entry.events) ? entry.events : [];
    const hasAllEvents = REQUIRED_WEBHOOK_EVENTS.every((ev) =>
      events.includes(ev),
    );
    if (!hasAllEvents) {
      return false;
    }
    if (!isPlainRecord(entry.hmac) || typeof entry.hmac.key !== 'string') {
      return false;
    }
    return secretsMatch(entry.hmac.key, expectedKey);
  });
}

/**
 * True only when the stored session config explicitly disables GOWS contacts
 * storage (the pre-ND-5A configuration). An absent or unreadable value never
 * counts as drift, so a response that omits config cannot restart the session
 * on every `ensureInstance`.
 */
function hasContactsStorageDisabled(existingBody: unknown): boolean {
  if (!isPlainRecord(existingBody) || !isPlainRecord(existingBody.config)) {
    return false;
  }
  const gows = existingBody.config.gows;
  if (!isPlainRecord(gows) || !isPlainRecord(gows.storage)) {
    return false;
  }
  return gows.storage.contacts === false;
}

function buildConnectionWebhookUrl(
  baseCallbackUrl: string,
  connectionId: string,
): string {
  const trimmed = baseCallbackUrl.replace(/\/+$/, '');
  const encodedId = encodeURIComponent(connectionId);
  return trimmed.endsWith(`/${encodedId}`)
    ? trimmed
    : `${trimmed}/${encodedId}`;
}

export interface WahaSessionLifecycleAdapterOptions {
  readonly config: ValidatedWahaAdapterConfig;
  readonly httpClient: WahaHttpClient;
  readonly secretResolver: WebhookSecretResolver;
  readonly now?: () => UtcInstant;
}

export class WahaSessionLifecycleAdapter implements MessagingSessionLifecyclePort {
  private readonly config: ValidatedWahaAdapterConfig;
  private readonly httpClient: WahaHttpClient;
  private readonly secretResolver: WebhookSecretResolver;
  private readonly now: () => UtcInstant;

  constructor(options: WahaSessionLifecycleAdapterOptions) {
    this.config = options.config;
    this.httpClient = options.httpClient;
    this.secretResolver = options.secretResolver;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * One provider call bounded by the remaining operation budget. Without a
   * budget it behaves exactly like the client default.
   */
  private callWithin(
    deadlineAtMs: number | undefined,
    params: Parameters<WahaHttpClient['requestJson']>[0],
  ): ReturnType<WahaHttpClient['requestJson']> {
    if (deadlineAtMs === undefined) {
      return this.httpClient.requestJson(params);
    }
    const remaining = deadlineAtMs - Date.now();
    if (remaining <= 0) {
      return Promise.resolve({
        kind: 'network_error' as const,
        failure: { code: 'timeout' as const },
      });
    }
    return this.httpClient.requestJson({
      ...params,
      timeoutMs: Math.min(remaining, this.config.timeoutMs),
    });
  }

  private async buildSessionConfig(
    command: EnsureInstanceCommand,
    session: string,
  ): Promise<
    | { readonly kind: 'ok'; readonly config: Record<string, unknown> }
    | {
        readonly kind: 'failed';
        readonly failure: { readonly code: 'authentication_failed' };
      }
  > {
    const webhooks: Array<Record<string, unknown>> = [];
    if (this.config.webhookCallbackUrl) {
      const activeKey = this.secretResolver.resolveActiveKey
        ? await this.secretResolver.resolveActiveKey({
            credentialRef: command.webhookCredentialRef.credentialRef,
            providerInstanceKey: session,
            connectionId: command.connectionId,
          })
        : (
            await this.secretResolver.resolveVerificationKeys({
              credentialRef: command.webhookCredentialRef.credentialRef,
              providerInstanceKey: session,
              connectionId: command.connectionId,
            })
          )?.[0];

      if (!activeKey) {
        return {
          kind: 'failed',
          failure: { code: 'authentication_failed' },
        };
      }

      webhooks.push({
        url: buildConnectionWebhookUrl(
          this.config.webhookCallbackUrl,
          command.connectionId,
        ),
        events: ['message.any', 'message.ack', 'session.status'],
        hmac: { key: activeKey },
      });
    }

    return {
      kind: 'ok',
      config: {
        engine: WAHA_PINNED_ENGINE,
        ignore: {
          status: true,
          groups: true,
          channels: true,
        },
        gows: {
          storage: {
            messages: this.config.enableMessageStorage,
            groups: false,
            chats: false,
            labels: false,
            // ND-5A (2026-12-18): contacts are stored so the saved name of
            // senders who wrote can be read (BR-CLI-01).
            contacts: true,
          },
        },
        ...(webhooks.length > 0 ? { webhooks } : {}),
      },
    };
  }

  async ensureInstance(
    command: EnsureInstanceCommand,
  ): Promise<EnsureInstanceResult> {
    const session = command.providerInstanceKey.trim();
    if (!isSafeWahaSessionName(session)) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    const deadlineAtMs =
      command.timeoutMs === undefined
        ? undefined
        : Date.now() + command.timeoutMs;

    const existing = await this.callWithin(deadlineAtMs, {
      method: 'GET',
      path: `/api/sessions/${encodeURIComponent(session)}`,
    });

    if (existing.kind === 'network_error') {
      return { kind: 'failed', failure: existing.failure };
    }

    // Credential resolution can block on storage. Only race the read-only
    // config builder: a late result must never start a session write.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const config = this.buildSessionConfig(command, session);
    const builtConfig =
      deadlineAtMs === undefined
        ? await config
        : await Promise.race([
            config,
            new Promise<null>((resolve) => {
              timer = setTimeout(
                resolve,
                Math.max(0, deadlineAtMs - Date.now()),
                null,
              );
            }),
          ]).finally(() => clearTimeout(timer));
    if (!builtConfig) return { kind: 'failed', failure: { code: 'timeout' } };
    if (builtConfig.kind === 'failed') {
      return { kind: 'failed', failure: builtConfig.failure };
    }

    if (existing.status >= 200 && existing.status < 300) {
      // Only call `PUT /api/sessions/:session` when the config actually drifted
      // (webhook secret rotation or URL change, or contacts storage still
      // disabled): in WAHA/GOWS, `PUT` stops and restarts the session, which
      // would drop an active `SCAN_QR_CODE` or `WORKING` session back into
      // `STARTING`. A restart keeps authentication; this path never logs out
      // and never requests a QR. After the single sync the stored config
      // matches, so later calls do not restart it again.
      const desiredWebhooks = Array.isArray(builtConfig.config.webhooks)
        ? (builtConfig.config.webhooks as Array<{
            url?: string;
            hmac?: { key?: string };
          }>)
        : [];
      const expectedWebhook = desiredWebhooks[0];
      const webhookDrifted =
        Boolean(this.config.webhookCallbackUrl) &&
        (!expectedWebhook?.url ||
          !expectedWebhook.hmac?.key ||
          !hasMatchingWebhookConfig(
            existing.body,
            expectedWebhook.url,
            expectedWebhook.hmac.key,
          ));
      const needsConfigSync =
        webhookDrifted || hasContactsStorageDisabled(existing.body);

      let currentStatus = extractSessionStatus(existing.body);

      if (needsConfigSync) {
        const synced = await this.callWithin(deadlineAtMs, {
          method: 'PUT',
          path: `/api/sessions/${encodeURIComponent(session)}`,
          body: {
            name: session,
            config: builtConfig.config,
          },
        });
        if (synced.kind === 'network_error') {
          return { kind: 'failed', failure: synced.failure };
        }
        if (synced.status < 200 || synced.status >= 300) {
          return {
            kind: 'failed',
            failure: mapWahaHttpStatusToFailure(
              synced.status,
              synced.retryAfterMs,
            ),
          };
        }
        currentStatus = extractSessionStatus(synced.body) ?? currentStatus;
      }

      if (currentStatus === 'STOPPED' || currentStatus === 'FAILED') {
        // WAHA keeps a FAILED session registered as running, so `/start` is a
        // no-op for it: only `/restart` rebuilds it. Neither logs out.
        const operation = currentStatus === 'FAILED' ? 'restart' : 'start';
        const started = await this.callWithin(deadlineAtMs, {
          method: 'POST',
          path: `/api/sessions/${encodeURIComponent(session)}/${operation}`,
        });
        if (started.kind === 'network_error') {
          return { kind: 'failed', failure: started.failure };
        }
        if (started.status < 200 || started.status >= 300) {
          return {
            kind: 'failed',
            failure: mapWahaHttpStatusToFailure(
              started.status,
              started.retryAfterMs,
            ),
          };
        }
      }
      return {
        kind: 'ready',
        providerInstanceKey: session,
        alreadyExisted: true,
      };
    }

    if (existing.status !== 404) {
      return {
        kind: 'failed',
        failure: mapWahaHttpStatusToFailure(
          existing.status,
          existing.retryAfterMs,
        ),
      };
    }

    const created = await this.callWithin(deadlineAtMs, {
      method: 'POST',
      path: '/api/sessions',
      body: {
        name: session,
        start: true,
        config: builtConfig.config,
      },
    });

    if (created.kind === 'network_error') {
      return { kind: 'failed', failure: created.failure };
    }

    if (created.status >= 200 && created.status < 300) {
      return {
        kind: 'ready',
        providerInstanceKey: session,
        alreadyExisted: false,
      };
    }

    // Concurrent session creation race: treat 409 Conflict as already existing.
    if (created.status === 409) {
      return {
        kind: 'ready',
        providerInstanceKey: session,
        alreadyExisted: true,
      };
    }

    return {
      kind: 'failed',
      failure: mapWahaHttpStatusToFailure(created.status, created.retryAfterMs),
    };
  }

  async readConnection(
    command: ReadConnectionCommand,
  ): Promise<ReadConnectionResult> {
    const session = command.providerInstanceKey.trim();
    if (!isSafeWahaSessionName(session)) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    // The fact is valid for the instant the read started: a slow read must not
    // look newer than a webhook that arrived while it was in flight.
    const observedAt = this.now();
    const response = await this.httpClient.requestJson({
      method: 'GET',
      path: `/api/sessions/${encodeURIComponent(session)}`,
    });

    if (response.kind === 'network_error') {
      return { kind: 'failed', failure: response.failure };
    }

    if (response.status === 404) {
      return {
        kind: 'observed',
        observation: {
          tenantId: command.tenantId,
          connectionId: command.connectionId,
          providerInstanceKey: session,
          state: 'DISCONNECTED',
          observedAt,
        },
      };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        kind: 'failed',
        failure: mapWahaHttpStatusToFailure(
          response.status,
          response.retryAfterMs,
        ),
      };
    }

    const status = extractSessionStatus(response.body);
    const state = mapSessionStatusToConnectionState(status);
    let signals: ConnectionSignals = parseWahaSessionSignals(
      isPlainRecord(response.body) ? response.body : {},
      status,
    );

    // `me` only carries WAHA's cached state. The dedicated reads query WhatsApp
    // and win over it; they need a working session. A failed read adds nothing.
    if (status === 'WORKING') {
      const none: ConnectionSignals = {};
      const [timelock, capping] = await Promise.all([
        command.verifyRestriction
          ? this.readFresh(session, 'timelock', parseWahaTimelockResponse)
          : none,
        command.verifyCap
          ? this.readFresh(session, 'capping', parseWahaCappingResponse)
          : none,
      ]);
      if (timelock.restriction !== undefined) {
        const { restrictionEndsAt: _cachedEnd, ...rest } = signals;
        signals = { ...rest, ...timelock };
      }
      signals = { ...signals, ...capping };
    }

    return {
      kind: 'observed',
      observation: {
        tenantId: command.tenantId,
        connectionId: command.connectionId,
        providerInstanceKey: session,
        state: state ?? 'DISCONNECTED',
        ...(state === undefined ? { stateUnknown: true } : {}),
        observedAt,
        ...signals,
      },
    };
  }

  /** A dedicated live read; any failure is "unknown", never an end. */
  private async readFresh(
    session: string,
    resource: 'timelock' | 'capping',
    parse: (body: unknown) => ConnectionSignals,
  ): Promise<ConnectionSignals> {
    const response = await this.httpClient.requestJson({
      method: 'GET',
      path: `/api/sessions/${encodeURIComponent(session)}/${resource}`,
    });
    return response.kind === 'http' &&
      response.status >= 200 &&
      response.status < 300
      ? parse(response.body)
      : {};
  }

  async readQr(command: ReadQrCommand): Promise<ReadQrResult> {
    const session = command.providerInstanceKey.trim();
    if (!isSafeWahaSessionName(session)) {
      return {
        kind: 'failed',
        failure: { code: 'invalid_response' },
      };
    }

    const deadlineAtMs =
      command.timeoutMs === undefined
        ? undefined
        : Date.now() + command.timeoutMs;

    const sessionResp = await this.callWithin(deadlineAtMs, {
      method: 'GET',
      path: `/api/sessions/${encodeURIComponent(session)}`,
    });

    if (sessionResp.kind === 'network_error') {
      return { kind: 'failed', failure: sessionResp.failure };
    }

    // The session may not be visible yet right after creation: transient.
    if (sessionResp.status === 404) {
      return { kind: 'unavailable', reason: 'starting' };
    }

    if (sessionResp.status < 200 || sessionResp.status >= 300) {
      return {
        kind: 'failed',
        failure: mapWahaHttpStatusToFailure(
          sessionResp.status,
          sessionResp.retryAfterMs,
        ),
      };
    }

    const status = extractSessionStatus(sessionResp.body);
    if (status === 'WORKING') {
      return {
        kind: 'already_connected',
        observation: {
          tenantId: command.tenantId,
          connectionId: command.connectionId,
          providerInstanceKey: session,
          state: 'CONNECTED',
          observedAt: this.now(),
          ...parseWahaSessionSignals(
            isPlainRecord(sessionResp.body) ? sessionResp.body : {},
            status,
          ),
        },
      };
    }

    if (status === 'STARTING') {
      return { kind: 'unavailable', reason: 'starting' };
    }

    // STOPPED, FAILED or unknown statuses are terminal for this read: the
    // caller must not restart the session to retry.
    if (status !== 'SCAN_QR_CODE') {
      return { kind: 'unavailable', reason: 'not_ready' };
    }

    const qrResp = await this.callWithin(deadlineAtMs, {
      method: 'GET',
      path: `/api/${encodeURIComponent(session)}/auth/qr?format=raw`,
    });

    if (qrResp.kind === 'network_error') {
      return { kind: 'failed', failure: qrResp.failure };
    }

    if (qrResp.status === 404 || qrResp.status === 422) {
      return { kind: 'unavailable', reason: 'starting' };
    }

    if (qrResp.status < 200 || qrResp.status >= 300) {
      return {
        kind: 'failed',
        failure: mapWahaHttpStatusToFailure(qrResp.status, qrResp.retryAfterMs),
      };
    }

    const qrData = isPlainRecord(qrResp.body)
      ? nonEmptyString(qrResp.body.value)
      : undefined;
    if (!qrData) {
      return { kind: 'unavailable', reason: 'starting' };
    }

    return {
      kind: 'challenge',
      challenge: {
        tenantId: command.tenantId,
        connectionId: command.connectionId,
        providerInstanceKey: session,
        qrData,
        observedAt: this.now(),
      },
    };
  }
}
