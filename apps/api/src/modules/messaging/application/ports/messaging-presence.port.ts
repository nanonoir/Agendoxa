// Optional presence port of `messaging` (MSG-03 #112, ND-2A).
// Segregated from `MessagingTransportPort` so adapters without read-receipt or
// typing-indicator capabilities do not implement fictional presence operations.
// Plain TypeScript only: zero framework, persistence or provider SDK imports.
//
// Important operational guarantees:
// - Best-effort only: failures never block authorized outbound replies or
//   business workflows.
// - No automatic retries and no artificial delays/sleeps inside transport.
// - Never presented as guaranteed protection against WhatsApp account actions.
// - Authorization, handoff checks, typing cleanup, and connection-availability
//   orchestration belong to `messaging` (`MSG-05/07`), never to this port.

import type {
  IntegrationFailure,
  MessagingProviderId,
} from './messaging-transport.port.js';

export interface MessagingPresenceCapabilities {
  readonly provider: MessagingProviderId;
  readonly readReceipts: boolean;
  readonly typingIndicators: boolean;
}

export interface MarkReadCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  /** External chat or sender identifier scoped to `connectionId` (e.g. `@lid` or JID). */
  readonly chatExternalId: string;
  /** Provider message IDs to acknowledge as read within `chatExternalId`. */
  readonly providerMessageIds: readonly string[];
}

export interface TypingSignalCommand {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  /** External chat or sender identifier scoped to `connectionId` (e.g. `@lid` or JID). */
  readonly chatExternalId: string;
}

export type PresenceSignalResult =
  | { readonly kind: 'applied' }
  | {
      readonly kind: 'unsupported';
      readonly reason: 'capability_unavailable';
    }
  | {
      readonly kind: 'failed';
      readonly failure: IntegrationFailure;
    };

/**
 * Optional server-only presence port for read receipts (`sendSeen`) and typing
 * indicators (`startTyping` / `stopTyping`). Best-effort and non-blocking.
 */
export interface MessagingPresencePort {
  readonly capabilities: MessagingPresenceCapabilities;

  markRead(command: MarkReadCommand): Promise<PresenceSignalResult>;
  startTyping(command: TypingSignalCommand): Promise<PresenceSignalResult>;
  stopTyping(command: TypingSignalCommand): Promise<PresenceSignalResult>;
}

export const MESSAGING_PRESENCE_PORT = Symbol('MESSAGING_PRESENCE_PORT');
