// Application use case for WhatsApp channel connections & channel identity
// (MSG-04 #113, ADR-0002, ADR-0003, CU-18, BR-CH-02, BR-NOT-05).

import { randomUUID } from 'node:crypto';
import type {
  ChannelConnection,
  ChannelConnectionList,
  ChannelQrChallenge,
  CreateChannelConnectionRequest,
  PublicWhatsappLinkList,
  RotateWebhookSecretResponse,
  UpdateChannelConnectionRequest,
} from '@agendoxa/shared';
import type {
  PermissionChecker,
  TenantContext,
} from '../../../../platform/context/tenant-context.js';
import type { TransactionRunner } from '../../../../platform/transactions/transaction-runner.js';
import {
  generateWebhookSecret,
  type CredentialCipher,
} from '../../adapters/out/security/credential-cipher.js';
import type {
  ChannelConnectionRecord,
  ChannelConnectionRepository,
  TrustedConnectionLookupResult,
} from '../ports/channel-connection.repository.js';
import type { MessagingAuditWriter } from '../ports/messaging-audit.port.js';
import type { MessagingIntakeRepository } from '../ports/messaging-intake.repository.js';
import type {
  MessagingSessionLifecyclePort,
  ReadQrResult,
} from '../ports/messaging-session-lifecycle.port.js';
import {
  ChannelConnectionNotFoundError,
  ChannelConnectionStateError,
  InvalidConnectionResourcesError,
  ProviderUnavailableError,
} from '../../domain/messaging-errors.js';
import {
  ConnectionObservationService,
  signalsOf,
} from './connection-observation.service.js';
import { isReconnectBlocked } from './connection-restriction.reducer.js';

export const MESSAGING_PERMISSIONS = {
  CONNECTIONS_READ: 'messaging.connections.read',
  CONNECTIONS_MANAGE: 'messaging.connections.manage',
  CONVERSATIONS_READ: 'messaging.conversations.read',
  CONVERSATIONS_REPLY: 'messaging.conversations.reply',
  CONVERSATIONS_HANDOFF: 'messaging.conversations.handoff',
  AI_MANAGE: 'messaging.ai.manage',
} as const;

const DEFAULT_SECRET_ROTATION_OVERLAP_MINUTES = 15;

/** Smallest remaining budget worth starting a QR read with. */
const MIN_QR_READ_MS = 250;

const QR_BUDGET_MS = 8_000;
const QR_INTERVAL_MS = 1_000;

export function toChannelConnectionDto(
  record: ChannelConnectionRecord,
): ChannelConnection {
  return {
    id: record.id,
    label: record.label,
    number: record.number,
    provider: record.provider,
    scope: record.scope,
    lifecycle: record.lifecycle,
    status: record.status,
    error: record.error,
    isPublic: record.isPublic,
    aiEnabled: record.aiEnabled,
    handoffPresetMinutes: record.handoffPresetMinutes,
    ambiguitySuspensionEnabled: record.ambiguitySuspensionEnabled,
    restrictedAt: record.restriction.restrictedAt?.toISOString() ?? null,
    restrictedUntil: record.restriction.restrictedUntil?.toISOString() ?? null,
    bannedUntil: record.restriction.bannedUntil?.toISOString() ?? null,
    requiresRelink: record.restriction.requiresRelink,
    restrictionEndedAt:
      record.restriction.restrictionEndedAt?.toISOString() ?? null,
    newContactsCapped: record.restriction.newContactsCapped,
    ...(record.hasPendingReplies === undefined
      ? {}
      : { hasPendingReplies: record.hasPendingReplies }),
    warning: record.restriction.warningCode,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class ChannelConnectionsService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly permissions: PermissionChecker,
    private readonly repository: ChannelConnectionRepository,
    private readonly cipher: CredentialCipher,
    private readonly audit: MessagingAuditWriter,
    private readonly sessionLifecycle: MessagingSessionLifecyclePort | null,
    private readonly intake: MessagingIntakeRepository | null = null,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
    observations?: ConnectionObservationService,
  ) {
    // The QR flow writes through the restriction reducer like every other writer.
    this.observations =
      observations ??
      new ConnectionObservationService(
        transactions,
        repository,
        intake,
        audit,
        now,
      );
  }

  private readonly observations: ConnectionObservationService;

  async listConnections(
    context: TenantContext,
  ): Promise<ChannelConnectionList> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_READ,
    );
    const items = await this.transactions.runInTenant(
      context.tenantId,
      (scope) => this.repository.listByTenant(scope, context.tenantId),
    );
    return { items: items.map(toChannelConnectionDto) };
  }

  async getConnection(
    context: TenantContext,
    connectionId: string,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_READ,
    );
    const found = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.repository.findById(scope, context.tenantId, connectionId),
    );
    if (!found) {
      throw new ChannelConnectionNotFoundError();
    }
    return toChannelConnectionDto(found);
  }

  async createConnection(
    context: TenantContext,
    input: CreateChannelConnectionRequest,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );

    const connectionId = randomUUID();
    const providerInstanceKey = `agx-${connectionId.replaceAll('-', '').slice(0, 16)}`;
    const webhookCredentialRef = `whsec-${connectionId.slice(0, 8)}-v1`;
    const activeSecretEncrypted = this.cipher.encrypt(generateWebhookSecret());
    const timestamp = this.now();

    const created = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        if (input.scope.kind === 'RESOURCES') {
          const valid = await this.repository.verifyActiveTenantResources(
            scope,
            context.tenantId,
            input.scope.resourceIds,
          );
          if (!valid) {
            throw new InvalidConnectionResourcesError();
          }
        }

        const record = await this.repository.create(scope, {
          id: connectionId,
          tenantId: context.tenantId,
          label: input.label,
          provider: 'WAHA',
          providerInstanceKey,
          phoneNumber: input.number,
          scope: input.scope,
          isPublic: input.isPublic ?? true,
          aiEnabled: input.aiEnabled ?? true,
          handoffPresetMinutes: input.handoffPresetMinutes ?? 30,
          webhookCredentialRef,
          activeSecretEncrypted,
          now: timestamp,
        });

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.created',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: {
            scopeKind: record.scope.kind,
            isPublic: record.isPublic,
            handoffPresetMinutes: record.handoffPresetMinutes,
          },
          occurredAt: timestamp,
        });

        return record;
      },
    );

    return toChannelConnectionDto(created);
  }

  async updateConnection(
    context: TenantContext,
    connectionId: string,
    input: UpdateChannelConnectionRequest,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const timestamp = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.repository.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }
        if (input.scope?.kind === 'RESOURCES') {
          const valid = await this.repository.verifyActiveTenantResources(
            scope,
            context.tenantId,
            input.scope.resourceIds,
          );
          if (!valid) {
            throw new InvalidConnectionResourcesError();
          }
        }

        const record = await this.repository.updateConfig(
          scope,
          context.tenantId,
          connectionId,
          {
            ...(input.label !== undefined ? { label: input.label } : {}),
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            ...(input.isPublic !== undefined
              ? { isPublic: input.isPublic }
              : {}),
            now: timestamp,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.updated',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: {
            scopeKind: record.scope.kind,
            isPublic: record.isPublic,
          },
          occurredAt: timestamp,
        });

        return record;
      },
    );

    return toChannelConnectionDto(updated);
  }

  async pauseConnection(
    context: TenantContext,
    connectionId: string,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const timestamp = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.repository.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }
        if (existing.lifecycle === 'PAUSED') {
          return existing;
        }

        const record = await this.repository.updateLifecycle(
          scope,
          context.tenantId,
          connectionId,
          {
            lifecycle: 'PAUSED',
            pausedAt: timestamp,
            retiredAt: null,
            now: timestamp,
          },
        );

        if (this.intake) {
          // Permanently suppress unbatched inbound messages queued prior to pause (ADR-0003).
          await this.intake.suppressUnbatchedEligibleMessages(scope, {
            tenantId: context.tenantId,
            connectionId,
          });
        }

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.paused',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          occurredAt: timestamp,
        });

        return record;
      },
    );

    return toChannelConnectionDto(updated);
  }

  async resumeConnection(
    context: TenantContext,
    connectionId: string,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const timestamp = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.repository.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }
        if (existing.lifecycle === 'ACTIVE') {
          return existing;
        }

        const record = await this.repository.updateLifecycle(
          scope,
          context.tenantId,
          connectionId,
          {
            lifecycle: 'ACTIVE',
            pausedAt: null,
            retiredAt: null,
            now: timestamp,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.resumed',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          occurredAt: timestamp,
        });

        return record;
      },
    );

    return toChannelConnectionDto(updated);
  }

  async retireConnection(
    context: TenantContext,
    connectionId: string,
  ): Promise<ChannelConnection> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const timestamp = this.now();

    const updated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.repository.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          return existing;
        }

        const record = await this.repository.updateLifecycle(
          scope,
          context.tenantId,
          connectionId,
          {
            lifecycle: 'RETIRED',
            pausedAt: existing.pausedAt ? new Date(existing.pausedAt) : null,
            retiredAt: timestamp,
            now: timestamp,
          },
        );

        if (this.intake) {
          await this.intake.suppressUnbatchedEligibleMessages(scope, {
            tenantId: context.tenantId,
            connectionId,
          });
        }

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.retired',
          targetType: 'channel_connection',
          targetId: record.id,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          occurredAt: timestamp,
        });

        return record;
      },
    );

    return toChannelConnectionDto(updated);
  }

  async rotateWebhookSecret(
    context: TenantContext,
    connectionId: string,
    overlapMinutes = DEFAULT_SECRET_ROTATION_OVERLAP_MINUTES,
  ): Promise<RotateWebhookSecretResponse> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );
    const timestamp = this.now();
    const expiresAt = new Date(timestamp.getTime() + overlapMinutes * 60_000);
    const newCredentialRef = `whsec-${connectionId.slice(0, 8)}-${randomUUID().slice(0, 8)}`;
    const newActiveSecretEncrypted = this.cipher.encrypt(
      generateWebhookSecret(),
    );

    const rotated = await this.transactions.runInTenant(
      context.tenantId,
      async (scope) => {
        const existing = await this.repository.findByIdForUpdate(
          scope,
          context.tenantId,
          connectionId,
        );
        if (!existing) {
          throw new ChannelConnectionNotFoundError();
        }
        if (existing.lifecycle === 'RETIRED') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }

        // Syncing the new secret restarts the WhatsApp session.
        if (existing.lifecycle === 'ACTIVE') this.assertNotBanned(existing);

        const result = await this.repository.rotateWebhookCredential(
          scope,
          context.tenantId,
          connectionId,
          {
            newCredentialRef,
            newActiveSecretEncrypted,
            previousSecretExpiresAt: expiresAt,
            now: timestamp,
          },
        );

        await this.audit.record(scope, {
          tenantId: context.tenantId,
          action: 'channel_connection.webhook_secret_rotated',
          targetType: 'channel_connection',
          targetId: connectionId,
          actorKind: 'MEMBER',
          actorMembershipId: context.actor.membershipId,
          metadata: { overlapMinutes },
          occurredAt: timestamp,
        });

        return {
          rotated: result,
          providerInstanceKey: existing.providerInstanceKey,
          lifecycle: existing.lifecycle,
        };
      },
    );

    // Synchronize the rotated active HMAC secret to WAHA strictly outside the DB transaction
    // when the connection is ACTIVE (paused connections sync on resume/QR without restarting).
    if (this.sessionLifecycle && rotated.lifecycle === 'ACTIVE') {
      await this.sessionLifecycle.ensureInstance({
        tenantId: context.tenantId,
        connectionId,
        providerInstanceKey: rotated.providerInstanceKey,
        webhookCredentialRef: { credentialRef: rotated.rotated.credentialRef },
      });
    }

    return {
      connectionId,
      credentialRef: rotated.rotated.credentialRef,
      rotatedAt: rotated.rotated.rotatedAt,
      previousKeyExpiresAt: rotated.rotated.previousKeyExpiresAt,
    };
  }

  /**
   * Provisions the WAHA instance if needed and pulls a fresh QR challenge.
   * All provider HTTP I/O executes strictly outside database transactions.
   */
  async requestQrChallenge(
    context: TenantContext,
    connectionId: string,
  ): Promise<ChannelQrChallenge> {
    await this.permissions.require(
      context,
      MESSAGING_PERMISSIONS.CONNECTIONS_MANAGE,
    );

    const connection = await this.transactions.runInTenant(
      context.tenantId,
      (scope) =>
        this.repository.findById(scope, context.tenantId, connectionId),
    );
    if (!connection) {
      throw new ChannelConnectionNotFoundError();
    }
    if (connection.lifecycle !== 'ACTIVE') {
      throw new ChannelConnectionStateError('connection_state_changed');
    }
    if (connection.status === 'CONNECTED') {
      throw new ChannelConnectionStateError('connection_already_connected');
    }
    // Before any provider call: this flow starts or restarts the session.
    this.assertNotBanned(connection);
    if (!this.sessionLifecycle) {
      throw new ProviderUnavailableError('provider_unavailable');
    }

    // External I/O outside transaction (CON-03 �3, INT-DM-04). The whole wait
    // (ensure once + transient QR reads) shares one bounded budget.
    const deadline = this.now().getTime() + QR_BUDGET_MS;
    const remainingMs = () => deadline - this.now().getTime();

    const ensured = await this.sessionLifecycle.ensureInstance({
      tenantId: connection.tenantId,
      connectionId: connection.id,
      providerInstanceKey: connection.providerInstanceKey,
      webhookCredentialRef: { credentialRef: connection.webhookCredentialRef },
      timeoutMs: QR_BUDGET_MS,
    });

    let outcome: ReadQrResult =
      ensured.kind === 'failed'
        ? ensured
        : { kind: 'unavailable', reason: 'starting' };
    if (ensured.kind === 'ready') {
      // Never start a read without a meaningful slice of budget left: a tiny
      // timeout would turn a merely pending QR into a provider failure.
      for (;;) {
        const timeoutMs = remainingMs();
        if (timeoutMs < MIN_QR_READ_MS) break;
        outcome = await this.sessionLifecycle.readQr({
          tenantId: connection.tenantId,
          connectionId: connection.id,
          providerInstanceKey: connection.providerInstanceKey,
          timeoutMs,
        });
        if (outcome.kind !== 'unavailable' || outcome.reason !== 'starting') {
          break;
        }
        if (remainingMs() - QR_INTERVAL_MS < MIN_QR_READ_MS) {
          break;
        }
        await this.sleep(QR_INTERVAL_MS);
      }
    }

    // Single short locked transaction: re-validate the connection and apply
    // the outcome atomically, so a concurrent retire/pause/connect is never
    // overwritten. Domain errors are thrown after the transaction commits.
    const budgetExpired = remainingMs() <= 0;
    const verdict = await this.transactions.runInTenant(
      connection.tenantId,
      async (scope) => {
        const current = await this.repository.findByIdForUpdate(
          scope,
          connection.tenantId,
          connection.id,
        );
        if (!current || current.lifecycle !== 'ACTIVE') {
          throw new ChannelConnectionStateError('connection_state_changed');
        }
        if (current.status === 'CONNECTED') {
          throw new ChannelConnectionStateError('connection_already_connected');
        }
        // A ban reported while the QR was being read hides it.
        this.assertNotBanned(current);
        const timestamp = this.now();
        const key = {
          tenantId: connection.tenantId,
          connectionId: connection.id,
        };
        // A QR request is never evidence of recovery: `already_connected` and
        // a challenge go through the reducer as `qr_flow`, which cannot clear a
        // restriction nor mark a restricted connection connected.
        switch (outcome.kind) {
          case 'already_connected':
            await this.observations.applyInScope(scope, key, {
              source: 'qr_flow',
              status: 'CONNECTED',
              signals: signalsOf(outcome.observation),
              observedAt: new Date(outcome.observation.observedAt),
            });
            return new ChannelConnectionStateError(
              'connection_already_connected',
            );
          case 'unavailable':
            return new ChannelConnectionStateError('qr_expired');
          case 'failed':
            if (outcome.failure.code === 'timeout' && budgetExpired)
              return new ChannelConnectionStateError('qr_expired');
            await this.observations.applyInScope(scope, key, {
              source: 'qr_flow',
              status: 'FAILED',
              providerError: 'PROVIDER_UNAVAILABLE',
              signals: {},
              observedAt: timestamp,
            });
            return new ProviderUnavailableError('provider_unavailable');
          case 'challenge':
            await this.observations.applyInScope(scope, key, {
              source: 'qr_flow',
              status: 'AWAITING_QR',
              // The provider only issues a challenge for an unlinked device.
              // This keeps the proof when the status webhook is lost.
              signals: { pairing: 'unlinked' },
              observedAt: timestamp,
            });
            return outcome;
        }
      },
    );

    if (verdict instanceof Error) throw verdict;
    const { qrData, observedAt, expiresAt } = verdict.challenge;
    return { qrData, observedAt, expiresAt: expiresAt ?? null };
  }

  /** Nothing may restart or reconnect a session during a temporary ban. */
  private assertNotBanned(connection: ChannelConnectionRecord): void {
    if (isReconnectBlocked(connection.restriction, this.now())) {
      throw new ChannelConnectionStateError(
        'connection_temporarily_banned',
        'WhatsApp temporarily restricted this number; reconnect it after the reported end',
      );
    }
  }

  /** Public landing links projection (WEB-01, BR-CH-02). */
  async listPublicWhatsappLinks(
    tenantId: string,
    resourceId?: string,
  ): Promise<PublicWhatsappLinkList> {
    const items = await this.repository.listPublicWhatsappLinks(
      tenantId,
      resourceId,
    );
    return { items };
  }

  /** Safe backend-only assignment resolution for inbound webhooks (TEN-DM-07). */
  resolveForWebhookByConnectionId(
    connectionId: string,
  ): Promise<TrustedConnectionLookupResult> {
    return this.repository.resolveForWebhookByConnectionId(connectionId);
  }
}
