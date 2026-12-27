// Pure, synchronous, deterministic WAHA/GOWS webhook event normalizer
// (MSG-03 #112, ADR-0002, ADR-0003, CON-03 §4.1, MSG-02 PR #147 corrections).
//
// Invariants:
// - Zero DB queries, zero network I/O, zero clocks, zero hidden deduplication.
// - Tenant and connection come exclusively from `ingress.assignment`.
// - Non-individual chats (`@g.us`, `@broadcast`, `@newsletter`, `status@broadcast`)
//   are ignored as `unsupported_event` (BR-CH-01 / BR-CH-07).
// - `@lid` identities never fabricate `verifiedPhoneE164`; display/push names
//   are never used for identity or merging (T-2). The sanitized push name
//   (`_data.Info.PushName`) of customer inbound messages only travels as
//   `sender.displayName`, untrusted text for addressing and CRM display
//   (BR-CLI-01); it is never read from outbound or non-customer events.
// - Contradictory inbound/non-customer signals (e.g. `fromMe: false` + `source: 'api'`)
//   remain indeterminate (`OUTBOUND` / `UNRESOLVED` / `unknown` / `insufficient_provider_signal`)
//   and never become customer commands.
// - `providerSentAt` strictly validates calendar dates and epoch ranges; invalid
//   or absent timestamps are omitted so intake applies trusted `receivedAt`.
// - `session.status: SCAN_QR_CODE` normalizes to `connection: DISCONNECTED` and
//   NEVER fabricates a `qr` webhook event (WAHA delivers QR via `readQr()`).
// - `message.ack` `-1` (`ERROR`) normalizes conservatively to `FAILED` with
//   `failureEvidence: 'uncertain'` because WAHA documents no terminal proof.

import type {
  AuthenticatedWebhookIngress,
  AuthorshipEvidence,
  ConnectionState,
  DeliveryUpdate,
  MessageDirection,
  NativeHumanDetectionStatus,
  NonFailedDeliveryState,
  NormalizeEventResult,
  NormalizedMessageContent,
  ObservableMessageAuthor,
  ProviderTechnicalOrigin,
  RequiredMediaKind,
  UtcInstant,
} from '../../../application/ports/index.js';
import { sanitizeContactDisplayName } from '../../../domain/contact-display-name.js';
import { isSafeWahaMediaFilename } from '../../out/waha/waha-config.js';
import { parseWahaSessionSignals } from '../../out/waha/waha-connection-signals.js';
import { WAHA_PROVIDER_ID } from '../../out/waha/waha-pinning.js';

const DIRECT_PHONE_JID_PATTERN =
  /^([1-9]\d{6,14})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/i;
const RFC3339_UTC_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const MIN_VALID_EPOCH_SECONDS = 946_684_800; // 2000-01-01T00:00:00.000Z
const MAX_VALID_EPOCH_SECONDS = 4_102_444_800; // 2100-01-01T00:00:00.000Z

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const SUPPORTED_PDF_MIME = 'application/pdf';

const UNSUPPORTED_NON_MEDIA_MESSAGE_TYPES = new Set([
  'ptt',
  'audio',
  'voice',
  'video',
  'sticker',
  'location',
  'vcard',
  'multi_vcard',
  'poll',
  'call_log',
  'revoked',
  'protocol',
]);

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

function extractWahaMessageId(rawId: unknown): string | undefined {
  const direct = nonEmptyString(rawId);
  if (direct) {
    return direct;
  }
  if (isPlainRecord(rawId)) {
    return nonEmptyString(rawId._serialized) ?? nonEmptyString(rawId.id);
  }
  return undefined;
}

function isNonIndividualChatJid(jid: string): boolean {
  const lower = jid.toLowerCase();
  return (
    lower === 'status@broadcast' ||
    lower.endsWith('@g.us') ||
    lower.endsWith('@broadcast') ||
    lower.endsWith('@newsletter')
  );
}

function extractVerifiedPhoneE164(
  externalSenderId: string,
): string | undefined {
  const match = DIRECT_PHONE_JID_PATTERN.exec(externalSenderId);
  if (!match?.[1]) {
    return undefined;
  }
  return `+${match[1]}`;
}

/** `Date.parse` silently rolls over dates such as February 30. */
function isRealCalendarDate(instant: string): boolean {
  const datePart = instant.slice(0, 10);
  const parsed = new Date(`${datePart}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(datePart)
  );
}

/**
 * Strictly parses WAHA Unix epoch seconds (or RFC 3339 string with real
 * calendar-date validation) into UTC RFC 3339, omitting invalid/out-of-range
 * timestamps rather than fabricating or silently rolling over dates.
 */
export function parseWahaProviderTimestamp(
  value: unknown,
): UtcInstant | undefined {
  if (typeof value === 'number') {
    if (
      !Number.isFinite(value) ||
      value < MIN_VALID_EPOCH_SECONDS ||
      value > MAX_VALID_EPOCH_SECONDS
    ) {
      return undefined;
    }
    const date = new Date(Math.trunc(value * 1000));
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }

  const candidate = nonEmptyString(value);
  if (!candidate || !RFC3339_UTC_PATTERN.test(candidate)) {
    return undefined;
  }
  const hour = Number(candidate.slice(11, 13));
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return undefined;
  }
  if (!isRealCalendarDate(candidate)) {
    return undefined;
  }
  const parsedMs = Date.parse(candidate);
  if (Number.isNaN(parsedMs)) {
    return undefined;
  }
  return new Date(parsedMs).toISOString();
}

/** Parses WAHA envelope/header timestamps that may be epoch milliseconds or seconds. */
function parseWahaEnvelopeTimestamp(value: unknown): UtcInstant | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (
      value >= MIN_VALID_EPOCH_SECONDS * 1000 &&
      value <= MAX_VALID_EPOCH_SECONDS * 1000
    ) {
      const date = new Date(Math.trunc(value));
      return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
    }
    return parseWahaProviderTimestamp(value);
  }
  return parseWahaProviderTimestamp(value);
}

/**
 * Extracts a safe session-bound media filename from WAHA's `media.url`.
 * Accepts ONLY `/api/files/{session}/{filename}` where `{session}` matches
 * `expectedSession` and `{filename}` is a single safe path segment.
 */
export function extractSafeWahaMediaRef(
  rawUrl: unknown,
  expectedSession: string,
): string | undefined {
  const urlText = nonEmptyString(rawUrl);
  if (!urlText) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined;
  }

  const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
  if (segments.length !== 4) {
    return undefined;
  }
  const [apiSeg, filesSeg, rawSessionSeg, rawFileSeg] = segments;
  if (
    apiSeg !== 'api' ||
    filesSeg !== 'files' ||
    !rawSessionSeg ||
    !rawFileSeg
  ) {
    return undefined;
  }

  let decodedSession: string;
  let decodedFile: string;
  try {
    decodedSession = decodeURIComponent(rawSessionSeg);
    decodedFile = decodeURIComponent(rawFileSeg);
  } catch {
    return undefined;
  }

  if (decodedSession !== expectedSession) {
    return undefined;
  }
  if (!isSafeWahaMediaFilename(decodedFile)) {
    return undefined;
  }
  return decodedFile;
}

function stripJidDeviceSuffix(jid: string): string {
  const atIndex = jid.indexOf('@');
  if (atIndex <= 0) {
    return jid.toLowerCase();
  }
  const local = jid.slice(0, atIndex);
  const domain = jid.slice(atIndex).toLowerCase();
  const colonIndex = local.indexOf(':');
  const bareLocal = colonIndex >= 0 ? local.slice(0, colonIndex) : local;
  return `${bareLocal.toLowerCase()}${domain}`;
}

function extractGowsInfo(
  payload: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const rawData = isPlainRecord(payload._data) ? payload._data : undefined;
  return rawData && isPlainRecord(rawData.Info) ? rawData.Info : undefined;
}

function extractOwnSessionBaseJids(
  envelope: Record<string, unknown>,
): ReadonlySet<string> {
  const own = new Set<string>();
  const me = isPlainRecord(envelope.me) ? envelope.me : undefined;
  if (!me) {
    return own;
  }
  const meId = nonEmptyString(me.id);
  const meLid = nonEmptyString(me.lid);
  if (meId) {
    own.add(stripJidDeviceSuffix(meId));
  }
  if (meLid) {
    own.add(stripJidDeviceSuffix(meLid));
  }
  return own;
}

function resolveWahaCounterpartyJid(
  envelope: Record<string, unknown>,
  payload: Record<string, unknown>,
  fromJid: string | undefined,
  toJid: string | undefined,
  gowsChatJid: string | undefined,
): string | undefined {
  if (payload.fromMe === true) {
    if (toJid !== undefined) {
      return toJid;
    }
    const ownJids = extractOwnSessionBaseJids(envelope);
    if (
      gowsChatJid !== undefined &&
      !ownJids.has(stripJidDeviceSuffix(gowsChatJid))
    ) {
      return gowsChatJid;
    }
    // WAHA 2026.11.1 / GOWS sends outbound `message.any` with `payload.to: null`
    // and places the conversation counterparty JID in `payload.from` (while own
    // account identity lives in `envelope.me` and `_data.Info.Sender`).
    if (fromJid !== undefined && !ownJids.has(stripJidDeviceSuffix(fromJid))) {
      return fromJid;
    }
    return undefined;
  }
  return fromJid ?? gowsChatJid ?? toJid;
}

function resolveWahaAuthorship(
  data: Record<string, unknown>,
  nativeHumanDetection: NativeHumanDetectionStatus,
): {
  readonly direction: MessageDirection;
  readonly author: ObservableMessageAuthor;
  readonly technicalOrigin: ProviderTechnicalOrigin;
  readonly authorshipEvidence: AuthorshipEvidence;
} {
  const fromMe = data.fromMe;
  const rawSource = nonEmptyString(data.source)?.toLowerCase();
  const gowsInfo = extractGowsInfo(data);
  const gowsIsFromMe =
    typeof gowsInfo?.IsFromMe === 'boolean' ? gowsInfo.IsFromMe : undefined;

  if (fromMe === false) {
    // Only a non-contradictory inbound event becomes a CUSTOMER command.
    // WAHA 2026.11.1 / GOWS sets `source: 'app'` on customer inbound messages
    // because it only distinguishes `'api'` vs `'app'`. However, `fromMe: false`
    // with `source: 'api'` (or `_data.Info.IsFromMe: true`) is contradictory and
    // must remain indeterminate (MSG-02 PR #147 correction #1).
    if (
      gowsIsFromMe !== true &&
      (rawSource === undefined ||
        rawSource === 'customer_inbound' ||
        rawSource === 'app')
    ) {
      return {
        direction: 'INBOUND',
        author: 'CUSTOMER',
        technicalOrigin: 'customer_inbound',
        authorshipEvidence: 'customer_inbound_signal',
      };
    }

    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'insufficient_provider_signal',
    };
  }

  if (fromMe !== true || gowsIsFromMe === false) {
    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'insufficient_provider_signal',
    };
  }

  if (rawSource === 'api') {
    // Self-echo from WAHA API may originate from AI or a CRM operator.
    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'api_echo',
      authorshipEvidence: 'provider_confirmed_self_echo',
    };
  }

  if (rawSource === 'app') {
    if (nativeHumanDetection !== 'unsupported') {
      return {
        direction: 'OUTBOUND',
        author: 'HUMAN',
        technicalOrigin: 'native_client',
        authorshipEvidence: 'provider_confirmed_native_human',
      };
    }
    return {
      direction: 'OUTBOUND',
      author: 'UNRESOLVED',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'insufficient_provider_signal',
    };
  }

  if (rawSource !== undefined) {
    return {
      direction: 'OUTBOUND',
      author: 'AMBIGUOUS',
      technicalOrigin: 'unknown',
      authorshipEvidence: 'provider_ambiguous_outbound',
    };
  }

  return {
    direction: 'OUTBOUND',
    author: 'UNRESOLVED',
    technicalOrigin: 'unknown',
    authorshipEvidence: 'insufficient_provider_signal',
  };
}

function normalizeWahaContent(
  data: Record<string, unknown>,
  providerInstanceKey: string,
): NormalizedMessageContent {
  const hasMedia = data.hasMedia === true;
  const media = isPlainRecord(data.media) ? data.media : undefined;

  if (hasMedia || media !== undefined) {
    const rawMime = nonEmptyString(media?.mimetype);
    const declaredMimeType = rawMime?.split(';')[0]?.trim().toLowerCase();

    let mediaKind: RequiredMediaKind | undefined;
    if (declaredMimeType && SUPPORTED_IMAGE_MIMES.has(declaredMimeType)) {
      mediaKind = 'image';
    } else if (declaredMimeType === SUPPORTED_PDF_MIME) {
      mediaKind = 'pdf';
    }

    const mediaHasError =
      media !== undefined &&
      media.error !== undefined &&
      media.error !== null &&
      media.error !== false &&
      media.error !== '';

    if (mediaKind && declaredMimeType && !mediaHasError) {
      const mediaRef = extractSafeWahaMediaRef(media?.url, providerInstanceKey);
      if (mediaRef) {
        const caption =
          typeof data.body === 'string' && data.body.length > 0
            ? data.body
            : undefined;
        return caption !== undefined
          ? { kind: mediaKind, mediaRef, declaredMimeType, caption }
          : { kind: mediaKind, mediaRef, declaredMimeType };
      }
    }

    return {
      kind: 'unsupported',
      providerContentType:
        declaredMimeType ?? nonEmptyString(data.type) ?? 'unsupported_media',
    };
  }

  const rawType = nonEmptyString(data.type)?.toLowerCase();
  if (rawType && UNSUPPORTED_NON_MEDIA_MESSAGE_TYPES.has(rawType)) {
    return {
      kind: 'unsupported',
      providerContentType: rawType,
    };
  }

  if (typeof data.body === 'string') {
    return { kind: 'text', text: data.body };
  }

  return {
    kind: 'unsupported',
    providerContentType: rawType ?? 'unknown',
  };
}

export function mapWahaAckToDeliveryState(
  rawAck: unknown,
  rawAckName?: unknown,
):
  | { readonly state: NonFailedDeliveryState }
  | { readonly state: 'FAILED'; readonly failureEvidence: 'uncertain' } {
  if (typeof rawAck === 'number' && Number.isInteger(rawAck)) {
    switch (rawAck) {
      case -1:
        // WAHA ack -1 (`ERROR`) provides no verifiable terminal proof.
        return { state: 'FAILED', failureEvidence: 'uncertain' };
      case 0:
        return { state: 'UNKNOWN' };
      case 1:
        return { state: 'ACCEPTED' };
      case 2:
        return { state: 'DELIVERED' };
      case 3:
      case 4:
        return { state: 'READ' };
      default:
        return { state: 'UNKNOWN' };
    }
  }

  const ackName = nonEmptyString(rawAckName)?.toUpperCase();
  switch (ackName) {
    case 'ERROR':
      return { state: 'FAILED', failureEvidence: 'uncertain' };
    case 'PENDING':
      return { state: 'UNKNOWN' };
    case 'SERVER':
    case 'SERVER_ACK':
      return { state: 'ACCEPTED' };
    case 'DEVICE':
    case 'DEVICE_ACK':
      return { state: 'DELIVERED' };
    case 'READ':
    case 'PLAYED':
      return { state: 'READ' };
    default:
      return { state: 'UNKNOWN' };
  }
}

function mapWahaSessionStatus(rawStatus: unknown): ConnectionState | undefined {
  const status = nonEmptyString(rawStatus)?.toUpperCase();
  switch (status) {
    case 'WORKING':
      return 'CONNECTED';
    case 'SCAN_QR_CODE':
    case 'STOPPED':
    case 'FAILED':
    case 'STARTING':
      return 'DISCONNECTED';
    default:
      return undefined;
  }
}

export interface NormalizeWahaEventOptions {
  readonly nativeHumanDetection?: NativeHumanDetectionStatus;
}

export function normalizeWahaEvent(
  ingress: AuthenticatedWebhookIngress,
  options: NormalizeWahaEventOptions = {},
): NormalizeEventResult {
  const envelope = isPlainRecord(ingress.parsedPayload)
    ? ingress.parsedPayload
    : {};
  const providerEventName = nonEmptyString(envelope.event) ?? 'unknown';

  if (ingress.assignment.status === 'retired') {
    return {
      kind: 'ignored',
      reason: 'retired_connection',
      providerEventName,
    };
  }
  if (ingress.assignment.status === 'stale_binding') {
    return {
      kind: 'ignored',
      reason: 'stale_binding',
      providerEventName,
    };
  }
  if (ingress.assignment.status === 'ambiguous') {
    return {
      kind: 'ignored',
      reason: 'ambiguous_assignment',
      providerEventName,
    };
  }

  const { tenantId, connectionId, providerInstanceKey } = ingress.assignment;

  // Reject payloads claiming a different WAHA session than the trusted binding.
  const claimedSession = nonEmptyString(envelope.session);
  if (claimedSession !== undefined && claimedSession !== providerInstanceKey) {
    return {
      kind: 'ignored',
      reason: 'stale_binding',
      providerEventName,
    };
  }

  const payload = isPlainRecord(envelope.payload)
    ? envelope.payload
    : undefined;

  if (providerEventName === 'message' || providerEventName === 'message.any') {
    if (!payload) {
      return {
        kind: 'ignored',
        reason: 'missing_stable_identity',
        providerEventName,
      };
    }

    const fromJid = nonEmptyString(payload.from);
    const toJid = nonEmptyString(payload.to);
    const gowsInfo = extractGowsInfo(payload);
    const gowsChatJid = nonEmptyString(gowsInfo?.Chat);

    // Filter out group, broadcast, status, and newsletter chats (BR-CH-01 / BR-CH-07).
    if (
      (fromJid !== undefined && isNonIndividualChatJid(fromJid)) ||
      (toJid !== undefined && isNonIndividualChatJid(toJid)) ||
      (gowsChatJid !== undefined && isNonIndividualChatJid(gowsChatJid))
    ) {
      return {
        kind: 'ignored',
        reason: 'unsupported_event',
        providerEventName,
      };
    }

    const providerMessageId = extractWahaMessageId(payload.id);
    const externalSenderId = resolveWahaCounterpartyJid(
      envelope,
      payload,
      fromJid,
      toJid,
      gowsChatJid,
    );

    if (!providerMessageId || !externalSenderId) {
      return {
        kind: 'ignored',
        reason: 'missing_stable_identity',
        providerEventName,
      };
    }

    const verifiedPhoneE164 = extractVerifiedPhoneE164(externalSenderId);
    const providerSentAt = parseWahaProviderTimestamp(payload.timestamp);
    const quotedProviderMessageId = isPlainRecord(payload.replyTo)
      ? extractWahaMessageId(payload.replyTo.id)
      : undefined;
    const authorship = resolveWahaAuthorship(
      payload,
      options.nativeHumanDetection ?? 'unqualified',
    );
    const content = normalizeWahaContent(payload, providerInstanceKey);
    const displayName =
      authorship.direction === 'INBOUND' && authorship.author === 'CUSTOMER'
        ? sanitizeContactDisplayName(gowsInfo?.PushName)
        : undefined;

    return {
      kind: 'normalized',
      event: {
        kind: 'message',
        message: {
          version: 'v1',
          tenantId,
          connectionId,
          provider: WAHA_PROVIDER_ID,
          providerInstanceKey,
          providerMessageId,
          sender: {
            provider: WAHA_PROVIDER_ID,
            providerInstanceKey,
            connectionId,
            externalSenderId,
            ...(verifiedPhoneE164 !== undefined ? { verifiedPhoneE164 } : {}),
            ...(displayName !== undefined ? { displayName } : {}),
          },
          direction: authorship.direction,
          author: authorship.author,
          technicalOrigin: authorship.technicalOrigin,
          authorshipEvidence: authorship.authorshipEvidence,
          ...(providerSentAt !== undefined ? { providerSentAt } : {}),
          receivedAt: ingress.receivedAt,
          ...(quotedProviderMessageId !== undefined
            ? { quotedProviderMessageId }
            : {}),
          content,
        },
      },
    };
  }

  if (providerEventName === 'message.ack') {
    if (!payload) {
      return {
        kind: 'ignored',
        reason: 'missing_stable_identity',
        providerEventName,
      };
    }

    const providerMessageId = extractWahaMessageId(payload.id);
    if (!providerMessageId) {
      return {
        kind: 'ignored',
        reason: 'missing_stable_identity',
        providerEventName,
      };
    }

    const occurredAt =
      parseWahaProviderTimestamp(payload.timestamp) ??
      parseWahaEnvelopeTimestamp(envelope.timestamp) ??
      ingress.receivedAt;
    const providerEventId = nonEmptyString(envelope.id);
    const mappedAck = mapWahaAckToDeliveryState(payload.ack, payload.ackName);

    const base = {
      tenantId,
      connectionId,
      providerInstanceKey,
      providerMessageId,
      ...(providerEventId !== undefined ? { providerEventId } : {}),
      occurredAt,
      receivedAt: ingress.receivedAt,
    };

    const update: DeliveryUpdate =
      mappedAck.state === 'FAILED'
        ? {
            ...base,
            state: 'FAILED',
            failureEvidence: mappedAck.failureEvidence,
          }
        : {
            ...base,
            state: mappedAck.state,
          };

    return {
      kind: 'normalized',
      event: { kind: 'delivery', update },
    };
  }

  if (providerEventName === 'session.status') {
    if (!payload) {
      return {
        kind: 'ignored',
        reason: 'unsupported_event',
        providerEventName,
      };
    }

    const rawStatus = nonEmptyString(payload.status)?.toUpperCase();
    const mappedState = mapWahaSessionStatus(rawStatus);
    const observedAt =
      parseWahaEnvelopeTimestamp(envelope.timestamp) ?? ingress.receivedAt;
    const signals = parseWahaSessionSignals(payload, rawStatus, observedAt);
    const hasSignals = Object.keys(signals).length > 0;
    // An unmapped status without any restriction/cap/logout evidence stays
    // unsupported; with evidence it is still observed, but cannot move status.
    if (!mappedState && !hasSignals) {
      return {
        kind: 'ignored',
        reason: 'unsupported_event',
        providerEventName,
      };
    }

    return {
      kind: 'normalized',
      event: {
        kind: 'connection',
        observation: {
          tenantId,
          connectionId,
          providerInstanceKey,
          state: mappedState ?? 'DISCONNECTED',
          ...(mappedState === undefined ? { stateUnknown: true } : {}),
          observedAt,
          ...signals,
        },
      },
    };
  }

  return {
    kind: 'ignored',
    reason: 'unsupported_event',
    providerEventName,
  };
}
