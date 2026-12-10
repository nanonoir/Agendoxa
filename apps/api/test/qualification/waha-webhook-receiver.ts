// Qualification-only HTTP webhook receiver for WAHA/GOWS (MSG-03 #112, D4-A).
// Lives under `apps/api/test/qualification/` so it is strictly excluded from
// the production NestJS build (`apps/api/dist/`).
//
// Security & privacy invariants:
// - Verifies every inbound POST using real `WahaMessagingTransportAdapter`
//   (HMAC-SHA512 in constant time over exact raw bytes + size cap before parse).
// - Records sanitized qualification telemetry ONLY: never persists raw secrets,
//   HMAC headers, raw phone numbers, raw JIDs, or message text.

import { createHash } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_WEBHOOK_MAX_BODY_BYTES,
  type MessagingTransportPort,
  type NormalizeEventResult,
  type TrustedConnectionAssignment,
  type UtcInstant,
  type WebhookCredentialRef,
  type WebhookHeaders,
} from '../../src/modules/messaging/application/ports/index.js';

export interface SanitizedQualificationEvent {
  readonly index: number;
  readonly receivedAt: UtcInstant;
  readonly resultKind: NormalizeEventResult['kind'];
  readonly eventKind?: 'message' | 'delivery' | 'connection' | 'qr';
  readonly ignoredReason?: string;
  readonly providerEventName?: string;
  readonly message?: {
    readonly direction: string;
    readonly author: string;
    readonly technicalOrigin: string;
    readonly authorshipEvidence: string;
    readonly senderJidKind: 'lid' | 'c_us' | 's_whatsapp_net' | 'other';
    readonly senderHash: string;
    readonly hasVerifiedPhoneE164: boolean;
    readonly providerSentAt?: UtcInstant;
    readonly clockSkewMs?: number;
    readonly contentKind: string;
    readonly declaredMimeType?: string;
    readonly textLength?: number;
    readonly duplicateProviderMessageId: boolean;
  };
  readonly delivery?: {
    readonly state: string;
    readonly failureEvidence?: string;
    readonly occurredAt: UtcInstant;
    readonly messageIdHash: string;
    readonly outOfOrderDetected: boolean;
  };
  readonly connection?: {
    readonly state: string;
    readonly observedAt: UtcInstant;
  };
}

export interface SanitizedRejectedWebhook {
  readonly receivedAt: UtcInstant;
  readonly statusCode: number;
  readonly reason: string;
  readonly byteLength: number;
}

export interface WahaQualificationReceiverOptions {
  readonly transport: MessagingTransportPort;
  readonly assignment: TrustedConnectionAssignment;
  readonly credential: WebhookCredentialRef;
  readonly path?: string;
  readonly maxBodyBytes?: number;
  readonly host?: string;
  readonly port?: number;
  readonly now?: () => UtcInstant;
}

const DELIVERY_RANK: Readonly<Record<string, number>> = {
  UNKNOWN: 0,
  ACCEPTED: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 4,
};

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function classifyJidKind(
  externalSenderId: string,
): 'lid' | 'c_us' | 's_whatsapp_net' | 'other' {
  const lower = externalSenderId.toLowerCase();
  if (lower.endsWith('@lid')) {
    return 'lid';
  }
  if (lower.endsWith('@c.us')) {
    return 'c_us';
  }
  if (lower.endsWith('@s.whatsapp.net')) {
    return 's_whatsapp_net';
  }
  return 'other';
}

function normalizeNodeHeaders(
  headers: IncomingMessage['headers'],
): WebhookHeaders {
  const result: Record<string, string | readonly string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    result[key] = value;
  }
  return result;
}

async function readBoundedRawBody(
  req: IncomingMessage,
  maxBodyBytes: number,
): Promise<{ readonly bytes: Uint8Array; readonly exceeded: boolean }> {
  const chunks: Buffer[] = [];
  let total = 0;
  let exceeded = false;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBodyBytes) {
      exceeded = true;
      // Stop buffering additional bytes; return a synthetic byteLength indicator
      // above maxBodyBytes so `verifyWebhookIngress` handles rejection cleanly.
      break;
    }
    chunks.push(buf);
  }

  if (exceeded) {
    return { bytes: new Uint8Array(maxBodyBytes + 1), exceeded: true };
  }

  const combined = Buffer.concat(chunks, total);
  return {
    bytes: new Uint8Array(
      combined.buffer,
      combined.byteOffset,
      combined.byteLength,
    ),
    exceeded: false,
  };
}

export class WahaQualificationWebhookReceiver {
  readonly acceptedEvents: SanitizedQualificationEvent[] = [];
  readonly rejectedRequests: SanitizedRejectedWebhook[] = [];

  private readonly transport: MessagingTransportPort;
  private readonly assignment: TrustedConnectionAssignment;
  private readonly credential: WebhookCredentialRef;
  private readonly path: string;
  private readonly maxBodyBytes: number;
  private readonly host: string;
  private readonly port: number;
  private readonly now: () => UtcInstant;

  private readonly seenMessageIds = new Set<string>();
  private readonly highestDeliveryRank = new Map<string, number>();
  private server: Server | undefined;

  constructor(options: WahaQualificationReceiverOptions) {
    this.transport = options.transport;
    this.assignment = options.assignment;
    this.credential = options.credential;
    this.path = options.path ?? '/webhooks/waha';
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_WEBHOOK_MAX_BODY_BYTES;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 0;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async start(): Promise<{ readonly url: string; readonly port: number }> {
    if (this.server) {
      throw new Error('Qualification webhook receiver is already running');
    }

    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch(() => {
        if (!res.headersSent && !res.writableEnded) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({ accepted: false, reason: 'internal_error' }),
          );
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    return {
      url: `http://${this.host}:${address.port}${this.path}`,
      port: address.port,
    };
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) {
      return;
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  getSummary(): Record<string, unknown> {
    const authorCounts: Record<string, number> = {};
    let totalMessages = 0;
    let lidMessages = 0;
    let verifiedPhoneMessages = 0;
    let duplicateMessages = 0;
    let outOfOrderDeliveries = 0;

    for (const entry of this.acceptedEvents) {
      if (entry.message) {
        totalMessages += 1;
        authorCounts[entry.message.author] =
          (authorCounts[entry.message.author] ?? 0) + 1;
        if (entry.message.senderJidKind === 'lid') {
          lidMessages += 1;
        }
        if (entry.message.hasVerifiedPhoneE164) {
          verifiedPhoneMessages += 1;
        }
        if (entry.message.duplicateProviderMessageId) {
          duplicateMessages += 1;
        }
      }
      if (entry.delivery?.outOfOrderDetected) {
        outOfOrderDeliveries += 1;
      }
    }

    return {
      acceptedCount: this.acceptedEvents.length,
      rejectedCount: this.rejectedRequests.length,
      totalMessages,
      lidMessages,
      verifiedPhoneMessages,
      duplicateMessages,
      outOfOrderDeliveries,
      authorCounts,
    };
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    if (req.method !== 'POST' || req.url !== this.path) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const receivedAt = this.now();
    const { bytes } = await readBoundedRawBody(req, this.maxBodyBytes);
    const verified = await this.transport.verifyWebhookIngress({
      rawBody: bytes,
      headers: normalizeNodeHeaders(req.headers),
      credential: this.credential,
      assignment: this.assignment,
      receivedAt,
      maxBodyBytes: this.maxBodyBytes,
    });

    if (verified.kind === 'rejected') {
      const statusCode =
        verified.reason === 'payload_too_large'
          ? 413
          : verified.reason === 'malformed_payload'
            ? 400
            : 401;
      this.rejectedRequests.push({
        receivedAt,
        statusCode,
        reason: verified.reason,
        byteLength: bytes.byteLength,
      });
      res.writeHead(statusCode, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: false, reason: verified.reason }));
      return;
    }

    const normalized = this.transport.normalizeEvent(verified.ingress);
    this.recordSanitized(normalized, receivedAt);

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ accepted: true, kind: normalized.kind }));
  }

  private recordSanitized(
    result: NormalizeEventResult,
    receivedAt: UtcInstant,
  ): void {
    const index = this.acceptedEvents.length;

    if (result.kind === 'ignored') {
      this.acceptedEvents.push({
        index,
        receivedAt,
        resultKind: 'ignored',
        ignoredReason: result.reason,
        ...(result.providerEventName !== undefined
          ? { providerEventName: result.providerEventName }
          : {}),
      });
      return;
    }

    if (result.event.kind === 'message') {
      const msg = result.event.message;
      const duplicate = this.seenMessageIds.has(msg.providerMessageId);
      this.seenMessageIds.add(msg.providerMessageId);

      const clockSkewMs =
        msg.providerSentAt !== undefined
          ? Date.parse(receivedAt) - Date.parse(msg.providerSentAt)
          : undefined;

      this.acceptedEvents.push({
        index,
        receivedAt,
        resultKind: 'normalized',
        eventKind: 'message',
        message: {
          direction: msg.direction,
          author: msg.author,
          technicalOrigin: msg.technicalOrigin,
          authorshipEvidence: msg.authorshipEvidence,
          senderJidKind: classifyJidKind(msg.sender.externalSenderId),
          senderHash: shortHash(msg.sender.externalSenderId),
          hasVerifiedPhoneE164: msg.sender.verifiedPhoneE164 !== undefined,
          ...(msg.providerSentAt !== undefined
            ? { providerSentAt: msg.providerSentAt }
            : {}),
          ...(clockSkewMs !== undefined ? { clockSkewMs } : {}),
          contentKind: msg.content.kind,
          ...(msg.content.kind === 'image' || msg.content.kind === 'pdf'
            ? { declaredMimeType: msg.content.declaredMimeType }
            : {}),
          ...(msg.content.kind === 'text'
            ? { textLength: msg.content.text.length }
            : {}),
          duplicateProviderMessageId: duplicate,
        },
      });
      return;
    }

    if (result.event.kind === 'delivery') {
      const update = result.event.update;
      const rank = DELIVERY_RANK[update.state] ?? 0;
      const prevRank = this.highestDeliveryRank.get(update.providerMessageId);
      const outOfOrderDetected = prevRank !== undefined && rank < prevRank;
      this.highestDeliveryRank.set(
        update.providerMessageId,
        prevRank !== undefined ? Math.max(prevRank, rank) : rank,
      );

      this.acceptedEvents.push({
        index,
        receivedAt,
        resultKind: 'normalized',
        eventKind: 'delivery',
        delivery: {
          state: update.state,
          ...(update.state === 'FAILED'
            ? { failureEvidence: update.failureEvidence }
            : {}),
          occurredAt: update.occurredAt,
          messageIdHash: shortHash(update.providerMessageId),
          outOfOrderDetected,
        },
      });
      return;
    }

    if (result.event.kind === 'connection') {
      this.acceptedEvents.push({
        index,
        receivedAt,
        resultKind: 'normalized',
        eventKind: 'connection',
        connection: {
          state: result.event.observation.state,
          observedAt: result.event.observation.observedAt,
        },
      });
      return;
    }

    this.acceptedEvents.push({
      index,
      receivedAt,
      resultKind: 'normalized',
      eventKind: 'qr',
    });
  }
}
