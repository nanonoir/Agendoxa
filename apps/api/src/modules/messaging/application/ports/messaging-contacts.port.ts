// Optional contact-name port of `messaging` (BR-CLI-01, ND-5A).
// Looks up the name the business phone saved for a sender ("agendado"). Plain
// TypeScript only; best-effort and non-throwing: a failure never blocks intake
// and the sender's push name stays as the fallback.

import type { IntegrationFailure } from './messaging-transport.port.js';

export interface SavedContactNameQuery {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly providerInstanceKey: string;
  /** Sender identifier scoped to `connectionId` (`@lid` or phone JID). */
  readonly externalSenderId: string;
}

export type SavedContactNameResult =
  /** Sanitized, non-empty saved name. */
  | { readonly kind: 'found'; readonly name: string }
  /** The provider answered but holds no saved name for this sender. */
  | { readonly kind: 'not_saved' }
  /** Contacts storage is off or the provider failed; keep the current name. */
  | {
      readonly kind: 'unavailable';
      readonly reason: 'storage_disabled' | 'failed';
      readonly failure?: IntegrationFailure;
    };

export interface MessagingContactDirectoryPort {
  readSavedContactName(
    query: SavedContactNameQuery,
  ): Promise<SavedContactNameResult>;
}

export const MESSAGING_CONTACT_DIRECTORY_PORT = Symbol(
  'MESSAGING_CONTACT_DIRECTORY_PORT',
);
