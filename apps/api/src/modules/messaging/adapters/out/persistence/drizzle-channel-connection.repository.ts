// PostgreSQL 18 / Drizzle implementation of `ChannelConnectionRepository`
// (MSG-04, ADR-0002, ADR-0003, TEN-DM-02/05/07).

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  channelConnectionCredentials,
  channelConnectionResources,
  channelConnections,
  channelExternalIdentities,
  customers,
  resources,
  type DatabaseConnection,
  type DatabaseTransaction,
} from '@agendoxa/database';
import type {
  ChannelConnectionStatus,
  ChannelLifecycle,
  ChannelProvider,
  ChannelScope,
  HandoffPresetMinutes,
  PublicWhatsappLink,
} from '@agendoxa/shared';
import { tenantTransactionOf } from '../../../../../platform/transactions/drizzle-transaction-runner.js';
import type { TransactionScope } from '../../../../../platform/transactions/transaction-runner.js';
import type {
  ChannelConnectionRecord,
  ChannelConnectionRepository,
  ConnectionErrorCode,
  ConnectionRestrictionState,
  CreateChannelConnectionData,
  ExternalIdentityNameLookupTarget,
  ExternalIdentityNameRefreshCandidate,
  ExternalIdentityRecord,
  TrustedConnectionLookupResult,
  UpdateChannelConnectionControlsData,
  UpdateChannelConnectionData,
} from '../../../application/ports/channel-connection.repository.js';
import {
  ChannelConnectionNotFoundError,
  ChannelInstanceInUseError,
  ChannelNumberInUseError,
} from '../../../domain/messaging-errors.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractConstraintName(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    const candidate = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (
      candidate.code === '23505' &&
      typeof candidate.constraint === 'string'
    ) {
      return candidate.constraint;
    }
    current = candidate.cause;
  }
  return undefined;
}

function toPreset(value: number): HandoffPresetMinutes {
  if (value === 15 || value === 30 || value === 60) {
    return value;
  }
  return 30;
}

function toConnectionError(value: string | null): ConnectionErrorCode | null {
  return value === 'PROVIDER_UNAVAILABLE' || value === 'PROVIDER_RESTRICTED'
    ? value
    : null;
}

function toRestrictionState(row: {
  readonly restrictedAt: Date | null;
  readonly restrictedUntil: Date | null;
  readonly bannedUntil: Date | null;
  readonly requiresRelink: boolean;
  readonly loggedOutAt: Date | null;
  readonly restrictionRevision: number;
  readonly pairingGeneration: number;
  readonly newContactsCapped: boolean;
  readonly warningCode: string | null;
  readonly restrictionEndedAt: Date | null;
  readonly slowStartUntil: Date | null;
}): ConnectionRestrictionState {
  return {
    restrictedAt: row.restrictedAt,
    restrictedUntil: row.restrictedUntil,
    bannedUntil: row.bannedUntil,
    requiresRelink: row.requiresRelink,
    loggedOutAt: row.loggedOutAt,
    restrictionRevision: row.restrictionRevision,
    pairingGeneration: row.pairingGeneration,
    newContactsCapped: row.newContactsCapped,
    warningCode:
      row.warningCode === 'FIRST' || row.warningCode === 'SECOND'
        ? row.warningCode
        : null,
    restrictionEndedAt: row.restrictionEndedAt,
    slowStartUntil: row.slowStartUntil,
  };
}

function mapExternalIdentity(
  row: typeof channelExternalIdentities.$inferSelect,
): ExternalIdentityRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    connectionId: row.connectionId,
    provider: row.provider,
    externalSenderId: row.externalSenderId,
    verifiedPhoneE164: row.verifiedPhoneE164,
    customerId: row.customerId,
    displayName: row.displayName,
    displayNameSource: row.displayNameSource,
    displayNameUpdatedAt: row.displayNameUpdatedAt,
    savedNameCheckedAt: row.savedNameCheckedAt,
  };
}

type ConnectionRow = typeof channelConnections.$inferSelect;

function mapRow(
  row: ConnectionRow,
  resourceIds: readonly string[],
): ChannelConnectionRecord {
  const scope: ChannelScope =
    row.scopeKind === 'RESOURCES'
      ? { kind: 'RESOURCES', resourceIds: [...resourceIds] }
      : { kind: 'GENERAL' };

  return {
    id: row.id,
    tenantId: row.tenantId,
    label: row.label,
    provider: row.provider,
    providerInstanceKey: row.providerInstanceKey,
    number: row.phoneNumber,
    scope,
    lifecycle: row.lifecycle,
    status: row.connectionStatus,
    error: toConnectionError(row.lastErrorCode),
    restriction: toRestrictionState(row),
    isPublic: row.isPublic,
    aiEnabled: row.aiEnabled,
    handoffPresetMinutes: toPreset(row.handoffPresetMinutes),
    ambiguitySuspensionEnabled: row.ambiguitySuspensionEnabled,
    webhookCredentialRef: row.webhookCredentialRef,
    pausedAt: row.pausedAt ? row.pausedAt.toISOString() : null,
    retiredAt: row.retiredAt ? row.retiredAt.toISOString() : null,
    lastConnectedAt: row.lastConnectedAt
      ? row.lastConnectedAt.toISOString()
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class DrizzleChannelConnectionRepository implements ChannelConnectionRepository {
  constructor(private readonly db: DatabaseConnection['db']) {}

  async listByTenant(
    scope: TransactionScope,
    tenantId: string,
  ): Promise<ChannelConnectionRecord[]> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(channelConnections)
      .where(eq(channelConnections.tenantId, tenantId))
      .orderBy(asc(channelConnections.createdAt), asc(channelConnections.id));

    const pending = await tx.execute<{ connection_id: string }>(sql`
      SELECT connection_id FROM conversation_reply_waits
      WHERE tenant_id = ${tenantId}
      UNION
      SELECT connection_id FROM outbound_dispatches
      WHERE tenant_id = ${tenantId}
        AND source_kind = 'AI_REPLY'
        AND dispatch_status = 'PENDING_SEND'
    `);
    const waiting = new Set(pending.rows.map((row) => row.connection_id));
    const records = await this.hydrateMany(tx, tenantId, rows);
    return records.map((record) => ({
      ...record,
      hasPendingReplies: waiting.has(record.id),
    }));
  }

  async findById(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
  ): Promise<ChannelConnectionRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, row.id);
    return mapRow(row, resourceIds);
  }

  async findByIdForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
  ): Promise<ChannelConnectionRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const rows = await tx
      .select()
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .for('update')
      .limit(1);

    const row = rows[0];
    if (!row) {
      return null;
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, row.id);
    return mapRow(row, resourceIds);
  }

  async verifyActiveTenantResources(
    scope: TransactionScope,
    tenantId: string,
    resourceIds: readonly string[],
  ): Promise<boolean> {
    if (resourceIds.length === 0) {
      return true;
    }
    const tx = tenantTransactionOf(scope, tenantId);
    const uniqueIds = Array.from(new Set(resourceIds));
    const found = await tx
      .select({ id: resources.id })
      .from(resources)
      .where(
        and(
          eq(resources.tenantId, tenantId),
          eq(resources.isActive, true),
          inArray(resources.id, uniqueIds),
        ),
      );
    return found.length === uniqueIds.length;
  }

  async create(
    scope: TransactionScope,
    data: CreateChannelConnectionData,
  ): Promise<ChannelConnectionRecord> {
    const tx = tenantTransactionOf(scope, data.tenantId);
    try {
      const inserted = await tx
        .insert(channelConnections)
        .values({
          id: data.id,
          tenantId: data.tenantId,
          label: data.label,
          provider: data.provider,
          providerInstanceKey: data.providerInstanceKey,
          phoneNumber: data.phoneNumber,
          scopeKind: data.scope.kind,
          lifecycle: 'ACTIVE',
          connectionStatus: 'AWAITING_QR',
          lastErrorCode: null,
          isPublic: data.isPublic,
          aiEnabled: data.aiEnabled,
          handoffPresetMinutes: data.handoffPresetMinutes,
          ambiguitySuspensionEnabled: true,
          webhookCredentialRef: data.webhookCredentialRef,
          createdAt: data.now,
          updatedAt: data.now,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new Error('Failed to insert channel connection');
      }

      if (data.scope.kind === 'RESOURCES') {
        await tx.insert(channelConnectionResources).values(
          data.scope.resourceIds.map((resourceId) => ({
            tenantId: data.tenantId,
            connectionId: row.id,
            resourceId,
            createdAt: data.now,
          })),
        );
      }

      await tx.insert(channelConnectionCredentials).values({
        connectionId: row.id,
        tenantId: data.tenantId,
        credentialRef: data.webhookCredentialRef,
        activeSecretEncrypted: data.activeSecretEncrypted,
        rotatedAt: data.now,
        createdAt: data.now,
      });

      const resourceIds =
        data.scope.kind === 'RESOURCES' ? data.scope.resourceIds : [];
      return mapRow(row, resourceIds);
    } catch (error) {
      const constraint = extractConstraintName(error);
      if (constraint === 'channel_connections_active_paused_phone_key') {
        throw new ChannelNumberInUseError();
      }
      if (constraint === 'channel_connections_active_paused_instance_key') {
        throw new ChannelInstanceInUseError();
      }
      throw error;
    }
  }

  async updateConfig(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    data: UpdateChannelConnectionData,
  ): Promise<ChannelConnectionRecord> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updates: Partial<typeof channelConnections.$inferInsert> = {
      updatedAt: data.now,
    };
    if (data.label !== undefined) {
      updates.label = data.label;
    }
    if (data.isPublic !== undefined) {
      updates.isPublic = data.isPublic;
    }
    if (data.scope !== undefined) {
      updates.scopeKind = data.scope.kind;
    }

    const updated = await tx
      .update(channelConnections)
      .set(updates)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      throw new ChannelConnectionNotFoundError();
    }

    if (data.scope !== undefined) {
      await tx
        .delete(channelConnectionResources)
        .where(
          and(
            eq(channelConnectionResources.tenantId, tenantId),
            eq(channelConnectionResources.connectionId, connectionId),
          ),
        );
      if (data.scope.kind === 'RESOURCES') {
        await tx.insert(channelConnectionResources).values(
          data.scope.resourceIds.map((resourceId) => ({
            tenantId,
            connectionId,
            resourceId,
            createdAt: data.now,
          })),
        );
      }
    }

    const resourceIds = await this.loadResourceIds(tx, tenantId, connectionId);
    return mapRow(row, resourceIds);
  }

  async updateControls(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    data: UpdateChannelConnectionControlsData,
  ): Promise<ChannelConnectionRecord> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updates: Partial<typeof channelConnections.$inferInsert> = {
      updatedAt: data.now,
    };
    if (data.aiEnabled !== undefined) {
      updates.aiEnabled = data.aiEnabled;
    }
    if (data.handoffPresetMinutes !== undefined) {
      updates.handoffPresetMinutes = data.handoffPresetMinutes;
    }
    if (data.ambiguitySuspensionEnabled !== undefined) {
      updates.ambiguitySuspensionEnabled = data.ambiguitySuspensionEnabled;
    }

    const updated = await tx
      .update(channelConnections)
      .set(updates)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      throw new ChannelConnectionNotFoundError();
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, connectionId);
    return mapRow(row, resourceIds);
  }

  async updateLifecycle(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly lifecycle: ChannelLifecycle;
      readonly pausedAt: Date | null;
      readonly retiredAt: Date | null;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updated = await tx
      .update(channelConnections)
      .set({
        lifecycle: next.lifecycle,
        pausedAt: next.pausedAt,
        retiredAt: next.retiredAt,
        updatedAt: next.now,
      })
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      throw new ChannelConnectionNotFoundError();
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, connectionId);
    return mapRow(row, resourceIds);
  }

  async updateConnectionStatus(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly status: ChannelConnectionStatus;
      readonly error: 'PROVIDER_UNAVAILABLE' | null;
      readonly lastConnectedAt?: Date;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const updates: Partial<typeof channelConnections.$inferInsert> = {
      connectionStatus: next.status,
      updatedAt: next.now,
    };
    if (next.lastConnectedAt !== undefined) {
      updates.lastConnectedAt = next.lastConnectedAt;
    }

    const updated = await tx
      .update(channelConnections)
      .set({
        ...updates,
        // A restriction episode owns the error: an unconditional write must not
        // erase it (the `channel_connections_restriction_consistent` check).
        lastErrorCode: sql`CASE WHEN ${channelConnections.restrictedAt} IS NOT NULL THEN 'PROVIDER_RESTRICTED' ELSE ${next.error}::text END`,
      })
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .returning();

    const row = updated[0];
    if (!row) {
      return null;
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, connectionId);
    return mapRow(row, resourceIds);
  }

  async applyConnectionState(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly status: ChannelConnectionStatus;
      readonly error: ConnectionErrorCode | null;
      readonly restriction: ConnectionRestrictionState;
      readonly lastConnectedAt?: Date;
      readonly now: Date;
    },
  ): Promise<ChannelConnectionRecord | null> {
    const tx = tenantTransactionOf(scope, tenantId);
    const r = next.restriction;
    const updates: Partial<typeof channelConnections.$inferInsert> = {
      connectionStatus: next.status,
      lastErrorCode: next.error,
      restrictedAt: r.restrictedAt,
      restrictedUntil: r.restrictedUntil,
      bannedUntil: r.bannedUntil,
      requiresRelink: r.requiresRelink,
      loggedOutAt: r.loggedOutAt,
      restrictionRevision: r.restrictionRevision,
      pairingGeneration: r.pairingGeneration,
      newContactsCapped: r.newContactsCapped,
      warningCode: r.warningCode,
      restrictionEndedAt: r.restrictionEndedAt,
      slowStartUntil: r.slowStartUntil,
      updatedAt: next.now,
    };
    if (next.lastConnectedAt !== undefined) {
      updates.lastConnectedAt = next.lastConnectedAt;
    }
    const updated = await tx
      .update(channelConnections)
      .set(updates)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      )
      .returning();
    const row = updated[0];
    if (!row) {
      return null;
    }
    const resourceIds = await this.loadResourceIds(tx, tenantId, connectionId);
    return mapRow(row, resourceIds);
  }

  async listConnectionsForObservation(limit: number): Promise<
    Array<{
      readonly tenantId: string;
      readonly connectionId: string;
      readonly providerInstanceKey: string;
      readonly restrictionRevision: number;
      readonly restricted: boolean;
      readonly newContactsCapped: boolean;
    }>
  > {
    const rows = await this.db
      .select({
        tenantId: channelConnections.tenantId,
        connectionId: channelConnections.id,
        providerInstanceKey: channelConnections.providerInstanceKey,
        restrictionRevision: channelConnections.restrictionRevision,
        restrictedAt: channelConnections.restrictedAt,
        newContactsCapped: channelConnections.newContactsCapped,
      })
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.provider, 'WAHA'),
          inArray(channelConnections.lifecycle, ['ACTIVE', 'PAUSED']),
          sql`(${channelConnections.connectionStatus} = 'CONNECTED'
            OR ${channelConnections.restrictedAt} IS NOT NULL
            OR ${channelConnections.newContactsCapped} = true)`,
        ),
      )
      .orderBy(asc(channelConnections.updatedAt), asc(channelConnections.id))
      .limit(limit);
    return rows.map(({ restrictedAt, ...row }) => ({
      ...row,
      restricted: restrictedAt !== null,
    }));
  }

  async rotateWebhookCredential(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    next: {
      readonly newCredentialRef: string;
      readonly newActiveSecretEncrypted: string;
      readonly previousSecretExpiresAt: Date;
      readonly now: Date;
    },
  ): Promise<{
    readonly credentialRef: string;
    readonly rotatedAt: string;
    readonly previousKeyExpiresAt: string;
  }> {
    const tx = tenantTransactionOf(scope, tenantId);
    const existing = await tx
      .select()
      .from(channelConnectionCredentials)
      .where(
        and(
          eq(channelConnectionCredentials.tenantId, tenantId),
          eq(channelConnectionCredentials.connectionId, connectionId),
        ),
      )
      .for('update')
      .limit(1);

    const current = existing[0];
    if (!current) {
      throw new ChannelConnectionNotFoundError();
    }

    await tx
      .update(channelConnectionCredentials)
      .set({
        credentialRef: next.newCredentialRef,
        previousSecretEncrypted: current.activeSecretEncrypted,
        previousSecretExpiresAt: next.previousSecretExpiresAt,
        activeSecretEncrypted: next.newActiveSecretEncrypted,
        rotatedAt: next.now,
      })
      .where(eq(channelConnectionCredentials.connectionId, connectionId));

    await tx
      .update(channelConnections)
      .set({
        webhookCredentialRef: next.newCredentialRef,
        updatedAt: next.now,
      })
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.id, connectionId),
        ),
      );

    return {
      credentialRef: next.newCredentialRef,
      rotatedAt: next.now.toISOString(),
      previousKeyExpiresAt: next.previousSecretExpiresAt.toISOString(),
    };
  }

  async resolveForWebhookByConnectionId(
    connectionId: string,
  ): Promise<TrustedConnectionLookupResult> {
    if (!UUID_PATTERN.test(connectionId)) {
      return { kind: 'not_found' };
    }
    const rows = await this.db
      .select({
        id: channelConnections.id,
        tenantId: channelConnections.tenantId,
        providerInstanceKey: channelConnections.providerInstanceKey,
        lifecycle: channelConnections.lifecycle,
        webhookCredentialRef: channelConnections.webhookCredentialRef,
      })
      .from(channelConnections)
      .where(eq(channelConnections.id, connectionId))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return { kind: 'not_found' };
    }

    const credential = { credentialRef: row.webhookCredentialRef };
    if (row.lifecycle === 'RETIRED') {
      return {
        kind: 'found',
        assignment: {
          status: 'retired',
          connectionId: row.id,
          providerInstanceKey: row.providerInstanceKey,
        },
        credential,
      };
    }

    return {
      kind: 'found',
      assignment: {
        status: row.lifecycle === 'PAUSED' ? 'paused' : 'active',
        tenantId: row.tenantId,
        connectionId: row.id,
        providerInstanceKey: row.providerInstanceKey,
      },
      credential,
    };
  }

  async resolveForWebhookByInstanceKey(
    provider: ChannelProvider,
    providerInstanceKey: string,
  ): Promise<TrustedConnectionLookupResult> {
    const rows = await this.db
      .select({
        id: channelConnections.id,
        tenantId: channelConnections.tenantId,
        providerInstanceKey: channelConnections.providerInstanceKey,
        lifecycle: channelConnections.lifecycle,
        webhookCredentialRef: channelConnections.webhookCredentialRef,
      })
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.provider, provider),
          eq(channelConnections.providerInstanceKey, providerInstanceKey),
        ),
      );

    if (rows.length === 0) {
      return { kind: 'not_found' };
    }

    const currentRows = rows.filter((r) => r.lifecycle !== 'RETIRED');
    if (currentRows.length > 1) {
      const first = currentRows[0]!;
      return {
        kind: 'found',
        assignment: { status: 'ambiguous', providerInstanceKey },
        credential: { credentialRef: first.webhookCredentialRef },
      };
    }

    const activeOrPaused = currentRows[0];
    if (activeOrPaused) {
      return {
        kind: 'found',
        assignment: {
          status: activeOrPaused.lifecycle === 'PAUSED' ? 'paused' : 'active',
          tenantId: activeOrPaused.tenantId,
          connectionId: activeOrPaused.id,
          providerInstanceKey: activeOrPaused.providerInstanceKey,
        },
        credential: { credentialRef: activeOrPaused.webhookCredentialRef },
      };
    }

    // Only retired records match this instance key.
    const latestRetired = rows[rows.length - 1]!;
    return {
      kind: 'found',
      assignment: {
        status: 'retired',
        connectionId: latestRetired.id,
        providerInstanceKey,
      },
      credential: { credentialRef: latestRetired.webhookCredentialRef },
    };
  }

  async listPublicWhatsappLinks(
    tenantId: string,
    resourceId?: string,
  ): Promise<PublicWhatsappLink[]> {
    const activeConns = await this.db
      .select({
        id: channelConnections.id,
        phoneNumber: channelConnections.phoneNumber,
        scopeKind: channelConnections.scopeKind,
      })
      .from(channelConnections)
      .where(
        and(
          eq(channelConnections.tenantId, tenantId),
          eq(channelConnections.lifecycle, 'ACTIVE'),
          eq(channelConnections.isPublic, true),
          eq(channelConnections.connectionStatus, 'CONNECTED'),
        ),
      )
      .orderBy(asc(channelConnections.createdAt), asc(channelConnections.id));

    if (activeConns.length === 0) {
      return [];
    }

    const restrictedIds = activeConns
      .filter((c) => c.scopeKind === 'RESOURCES')
      .map((c) => c.id);

    const resourcesByConn = new Map<
      string,
      Array<{ id: string; name: string }>
    >();

    if (restrictedIds.length > 0) {
      const rows = await this.db
        .select({
          connectionId: channelConnectionResources.connectionId,
          resourceId: resources.id,
          resourceName: resources.name,
        })
        .from(channelConnectionResources)
        .innerJoin(
          resources,
          and(
            eq(resources.tenantId, channelConnectionResources.tenantId),
            eq(resources.id, channelConnectionResources.resourceId),
          ),
        )
        .where(
          and(
            eq(channelConnectionResources.tenantId, tenantId),
            inArray(channelConnectionResources.connectionId, restrictedIds),
            eq(resources.isActive, true),
          ),
        )
        .orderBy(asc(resources.name), asc(resources.id));

      for (const row of rows) {
        const list = resourcesByConn.get(row.connectionId) ?? [];
        list.push({ id: row.resourceId, name: row.resourceName });
        resourcesByConn.set(row.connectionId, list);
      }
    }

    const links: PublicWhatsappLink[] = [];
    for (const conn of activeConns) {
      const digits = conn.phoneNumber.replace(/^\+/, '');
      const url = `https://wa.me/${digits}`;
      if (conn.scopeKind === 'GENERAL') {
        links.push({ url, scope: 'GENERAL', resources: [] });
        continue;
      }

      const boundResources = resourcesByConn.get(conn.id) ?? [];
      if (boundResources.length === 0) {
        // Restricted connection with no active resources is not operational publicly.
        continue;
      }
      if (
        resourceId !== undefined &&
        !boundResources.some(
          (r) => r.id.toLowerCase() === resourceId.toLowerCase(),
        )
      ) {
        continue;
      }
      links.push({
        url,
        scope: 'RESOURCE',
        resources: boundResources,
      });
    }

    return links;
  }

  async findExternalIdentityForUpdate(
    scope: TransactionScope,
    tenantId: string,
    connectionId: string,
    externalSenderId: string,
  ): Promise<ExternalIdentityRecord | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select()
      .from(channelExternalIdentities)
      .where(
        and(
          eq(channelExternalIdentities.tenantId, tenantId),
          eq(channelExternalIdentities.connectionId, connectionId),
          eq(channelExternalIdentities.externalSenderId, externalSenderId),
        ),
      )
      .for('update');
    return row ? mapExternalIdentity(row) : null;
  }

  async upsertExternalIdentity(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly connectionId: string;
      readonly provider: ChannelProvider;
      readonly externalSenderId: string;
      readonly verifiedPhoneE164?: string;
      readonly customerId?: string;
      readonly pushName?: string;
      readonly now: Date;
    },
  ): Promise<ExternalIdentityRecord> {
    const tx = tenantTransactionOf(scope, input.tenantId);

    const existing = await this.findExternalIdentityForUpdate(
      scope,
      input.tenantId,
      input.connectionId,
      input.externalSenderId,
    );
    if (existing) {
      const nextPhone =
        input.verifiedPhoneE164 ?? existing.verifiedPhoneE164 ?? null;
      const nextCustomerId = input.customerId ?? existing.customerId ?? null;
      // The push name never replaces the business phone's saved name.
      const pushNameChanges =
        input.pushName !== undefined &&
        existing.displayNameSource !== 'ADDRESS_BOOK' &&
        existing.displayName !== input.pushName;
      if (
        nextPhone !== existing.verifiedPhoneE164 ||
        nextCustomerId !== existing.customerId ||
        pushNameChanges
      ) {
        const updated = await tx
          .update(channelExternalIdentities)
          .set({
            verifiedPhoneE164: nextPhone,
            customerId: nextCustomerId,
            ...(pushNameChanges
              ? {
                  displayName: input.pushName!,
                  displayNameSource: 'PUSH_NAME' as const,
                  displayNameUpdatedAt: input.now,
                }
              : {}),
            updatedAt: input.now,
          })
          .where(eq(channelExternalIdentities.id, existing.id))
          .returning();
        return mapExternalIdentity(updated[0]!);
      }
      return existing;
    }

    const inserted = await tx
      .insert(channelExternalIdentities)
      .values({
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        provider: input.provider,
        externalSenderId: input.externalSenderId,
        verifiedPhoneE164: input.verifiedPhoneE164 ?? null,
        customerId: input.customerId ?? null,
        ...(input.pushName !== undefined
          ? {
              displayName: input.pushName,
              displayNameSource: 'PUSH_NAME' as const,
              displayNameUpdatedAt: input.now,
            }
          : {}),
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [
          channelExternalIdentities.connectionId,
          channelExternalIdentities.externalSenderId,
        ],
        set: {
          verifiedPhoneE164: sql`COALESCE(${channelExternalIdentities.verifiedPhoneE164}, EXCLUDED.verified_phone_e164)`,
          customerId: sql`COALESCE(${channelExternalIdentities.customerId}, EXCLUDED.customer_id)`,
          // A concurrent insert keeps a saved name; otherwise the push name wins.
          displayName: sql`CASE WHEN ${channelExternalIdentities.displayNameSource} = 'ADDRESS_BOOK' OR EXCLUDED.display_name IS NULL THEN ${channelExternalIdentities.displayName} ELSE EXCLUDED.display_name END`,
          displayNameSource: sql`CASE WHEN ${channelExternalIdentities.displayNameSource} = 'ADDRESS_BOOK' OR EXCLUDED.display_name IS NULL THEN ${channelExternalIdentities.displayNameSource} ELSE EXCLUDED.display_name_source END`,
          displayNameUpdatedAt: sql`CASE WHEN ${channelExternalIdentities.displayNameSource} = 'ADDRESS_BOOK' OR EXCLUDED.display_name IS NULL THEN ${channelExternalIdentities.displayNameUpdatedAt} ELSE EXCLUDED.display_name_updated_at END`,
          updatedAt: input.now,
        },
      })
      .returning();

    return mapExternalIdentity(inserted[0]!);
  }

  async findExternalIdentityForNameLookup(
    scope: TransactionScope,
    tenantId: string,
    identityId: string,
  ): Promise<ExternalIdentityNameLookupTarget | null> {
    const [row] = await tenantTransactionOf(scope, tenantId)
      .select({
        identityId: channelExternalIdentities.id,
        tenantId: channelExternalIdentities.tenantId,
        connectionId: channelExternalIdentities.connectionId,
        providerInstanceKey: channelConnections.providerInstanceKey,
        externalSenderId: channelExternalIdentities.externalSenderId,
        lifecycle: channelConnections.lifecycle,
        deletionStatus: customers.deletionStatus,
      })
      .from(channelExternalIdentities)
      .innerJoin(
        channelConnections,
        and(
          eq(channelConnections.tenantId, channelExternalIdentities.tenantId),
          eq(channelConnections.id, channelExternalIdentities.connectionId),
        ),
      )
      .leftJoin(
        customers,
        and(
          eq(customers.tenantId, channelExternalIdentities.tenantId),
          eq(customers.id, channelExternalIdentities.customerId),
        ),
      )
      .where(
        and(
          eq(channelExternalIdentities.tenantId, tenantId),
          eq(channelExternalIdentities.id, identityId),
        ),
      );
    if (!row) {
      return null;
    }
    return {
      identityId: row.identityId,
      tenantId: row.tenantId,
      connectionId: row.connectionId,
      providerInstanceKey: row.providerInstanceKey,
      externalSenderId: row.externalSenderId,
      eligible:
        row.lifecycle !== 'RETIRED' && row.deletionStatus !== 'EXECUTED',
    };
  }

  async recordSavedNameLookup(
    scope: TransactionScope,
    input: {
      readonly tenantId: string;
      readonly identityId: string;
      readonly name?: string;
      readonly now: Date;
    },
  ): Promise<boolean> {
    const updated = await tenantTransactionOf(scope, input.tenantId)
      .update(channelExternalIdentities)
      .set({
        // The lookup clock always moves; the name fields only when one was found.
        savedNameCheckedAt: input.now,
        ...(input.name !== undefined
          ? {
              // Bump the name clock only when the name or its source changes.
              displayNameUpdatedAt: sql`CASE WHEN ${channelExternalIdentities.displayName} IS DISTINCT FROM ${input.name} OR ${channelExternalIdentities.displayNameSource} IS DISTINCT FROM 'ADDRESS_BOOK' THEN ${input.now}::timestamptz ELSE ${channelExternalIdentities.displayNameUpdatedAt} END`,
              displayName: input.name,
              displayNameSource: 'ADDRESS_BOOK' as const,
            }
          : {}),
      })
      .where(
        and(
          eq(channelExternalIdentities.tenantId, input.tenantId),
          eq(channelExternalIdentities.id, input.identityId),
          sql`NOT EXISTS (
            SELECT 1 FROM customers c
            WHERE c.tenant_id = ${channelExternalIdentities.tenantId}
              AND c.id = ${channelExternalIdentities.customerId}
              AND c.deletion_status = 'EXECUTED'
          )`,
        ),
      )
      .returning({ id: channelExternalIdentities.id });
    return updated.length > 0;
  }

  async listIdentitiesDueForNameRefresh(
    staleBefore: Date,
    limit: number,
  ): Promise<ExternalIdentityNameRefreshCandidate[]> {
    const result = await this.db.execute<{
      identityId: string;
      tenantId: string;
    }>(sql`
      SELECT i.id AS "identityId", i.tenant_id AS "tenantId"
      FROM channel_external_identities i
      JOIN channel_connections cc
        ON cc.tenant_id = i.tenant_id AND cc.id = i.connection_id
      WHERE cc.lifecycle = 'ACTIVE' AND cc.connection_status = 'CONNECTED'
        AND (i.saved_name_checked_at IS NULL
          OR i.saved_name_checked_at < ${staleBefore})
        AND EXISTS (
          SELECT 1
          FROM conversations cv
          JOIN messages m
            ON m.tenant_id = cv.tenant_id AND m.conversation_id = cv.id
          WHERE cv.tenant_id = i.tenant_id AND cv.external_identity_id = i.id
            AND m.direction = 'INBOUND' AND m.author_kind = 'CUSTOMER'
        )
        AND NOT EXISTS (
          SELECT 1 FROM customers c
          WHERE c.tenant_id = i.tenant_id AND c.id = i.customer_id
            AND c.deletion_status = 'EXECUTED'
        )
      ORDER BY i.saved_name_checked_at ASC NULLS FIRST, i.id ASC
      LIMIT ${limit}
    `);
    return result.rows.map((row) => ({
      identityId: row.identityId,
      tenantId: row.tenantId,
    }));
  }

  private async loadResourceIds(
    tx: DatabaseTransaction,
    tenantId: string,
    connectionId: string,
  ): Promise<string[]> {
    const rows = await tx
      .select({ resourceId: channelConnectionResources.resourceId })
      .from(channelConnectionResources)
      .where(
        and(
          eq(channelConnectionResources.tenantId, tenantId),
          eq(channelConnectionResources.connectionId, connectionId),
        ),
      )
      .orderBy(asc(channelConnectionResources.resourceId));
    return rows.map((r) => r.resourceId);
  }

  private async hydrateMany(
    tx: DatabaseTransaction,
    tenantId: string,
    rows: readonly ConnectionRow[],
  ): Promise<ChannelConnectionRecord[]> {
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((r) => r.id);
    const resourceRows = await tx
      .select({
        connectionId: channelConnectionResources.connectionId,
        resourceId: channelConnectionResources.resourceId,
      })
      .from(channelConnectionResources)
      .where(
        and(
          eq(channelConnectionResources.tenantId, tenantId),
          inArray(channelConnectionResources.connectionId, ids),
        ),
      )
      .orderBy(asc(channelConnectionResources.resourceId));

    const map = new Map<string, string[]>();
    for (const row of resourceRows) {
      const list = map.get(row.connectionId) ?? [];
      list.push(row.resourceId);
      map.set(row.connectionId, list);
    }

    return rows.map((row) => mapRow(row, map.get(row.id) ?? []));
  }
}
