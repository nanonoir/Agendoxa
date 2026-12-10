// PostgreSQL/Drizzle `WebhookSecretResolver` backed by encrypted
// `channel_connection_credentials` with bounded previous-key overlap (ND-6A).

import { and, eq } from 'drizzle-orm';
import {
  channelConnectionCredentials,
  channelConnections,
  type DatabaseConnection,
} from '@agendoxa/database';
import type {
  WebhookSecretLookup,
  WebhookSecretResolver,
} from '../waha/waha-config.js';
import type { CredentialCipher } from '../security/credential-cipher.js';

export class DrizzleWebhookSecretResolver implements WebhookSecretResolver {
  constructor(
    private readonly db: DatabaseConnection['db'],
    private readonly cipher: CredentialCipher,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async resolveVerificationKeys(
    lookup: WebhookSecretLookup,
  ): Promise<readonly string[] | undefined> {
    const row = await this.loadCredentialRow(lookup);
    if (!row) {
      return undefined;
    }

    const keys: string[] = [this.cipher.decrypt(row.activeSecretEncrypted)];
    const nowMs = lookup.nowMs ?? this.now();
    if (
      row.previousSecretEncrypted &&
      row.previousSecretExpiresAt &&
      row.previousSecretExpiresAt.getTime() > nowMs
    ) {
      keys.push(this.cipher.decrypt(row.previousSecretEncrypted));
    }

    return keys;
  }

  async resolveActiveKey(
    lookup: WebhookSecretLookup,
  ): Promise<string | undefined> {
    const row = await this.loadCredentialRow(lookup);
    if (!row) {
      return undefined;
    }
    return this.cipher.decrypt(row.activeSecretEncrypted);
  }

  private async loadCredentialRow(lookup: WebhookSecretLookup) {
    const rows = lookup.connectionId
      ? await this.db
          .select({
            credentialRef: channelConnectionCredentials.credentialRef,
            activeSecretEncrypted:
              channelConnectionCredentials.activeSecretEncrypted,
            previousSecretEncrypted:
              channelConnectionCredentials.previousSecretEncrypted,
            previousSecretExpiresAt:
              channelConnectionCredentials.previousSecretExpiresAt,
          })
          .from(channelConnectionCredentials)
          .where(
            and(
              eq(
                channelConnectionCredentials.connectionId,
                lookup.connectionId,
              ),
              eq(
                channelConnectionCredentials.credentialRef,
                lookup.credentialRef,
              ),
            ),
          )
          .limit(1)
      : await this.db
          .select({
            credentialRef: channelConnectionCredentials.credentialRef,
            activeSecretEncrypted:
              channelConnectionCredentials.activeSecretEncrypted,
            previousSecretEncrypted:
              channelConnectionCredentials.previousSecretEncrypted,
            previousSecretExpiresAt:
              channelConnectionCredentials.previousSecretExpiresAt,
          })
          .from(channelConnectionCredentials)
          .innerJoin(
            channelConnections,
            eq(channelConnections.id, channelConnectionCredentials.connectionId),
          )
          .where(
            and(
              eq(
                channelConnections.providerInstanceKey,
                lookup.providerInstanceKey,
              ),
              eq(
                channelConnectionCredentials.credentialRef,
                lookup.credentialRef,
              ),
            ),
          )
          .limit(1);

    return rows[0];
  }
}
