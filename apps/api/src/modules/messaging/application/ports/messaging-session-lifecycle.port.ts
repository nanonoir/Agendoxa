// Optional session/QR lifecycle port of `messaging` (MSG-02 #111, D1).
// Segregated from `MessagingTransportPort` so provider-managed adapters
// (e.g. YCloud, Meta Cloud API) do not implement fictional QR operations.
// Plain TypeScript only: zero framework, persistence or provider SDK imports.

import type {
  ConnectionObservation,
  IntegrationFailure,
  QrChallenge,
  WebhookCredentialRef,
} from './messaging-transport.port.js';

export interface EnsureInstanceCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  readonly webhookCredentialRef: WebhookCredentialRef;
}

export type EnsureInstanceResult =
  | {
      readonly kind: 'ready';
      readonly providerInstanceKey: string;
      readonly alreadyExisted: boolean;
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

export interface ReadConnectionCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
}

export type ReadConnectionResult =
  | {
      readonly kind: 'observed';
      readonly observation: ConnectionObservation;
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

export interface ReadQrCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
}

export type ReadQrResult =
  | {
      readonly kind: 'challenge';
      readonly challenge: QrChallenge;
    }
  | {
      readonly kind: 'already_connected';
      readonly observation: ConnectionObservation;
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: 'not_ready' | 'expired';
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

/**
 * Optional server-only channel setup port for providers whose connections are
 * managed through provider instances and QR pairing (`capabilities.sessionLifecycle === 'qr_managed'`).
 * Never exposed to customer-facing tools or LLM context.
 */
export interface MessagingSessionLifecyclePort {
  ensureInstance(command: EnsureInstanceCommand): Promise<EnsureInstanceResult>;
  readConnection(command: ReadConnectionCommand): Promise<ReadConnectionResult>;
  readQr(command: ReadQrCommand): Promise<ReadQrResult>;
}

export const MESSAGING_SESSION_LIFECYCLE_PORT = Symbol(
  'MESSAGING_SESSION_LIFECYCLE_PORT',
);
