import type {
  AuthorityDenialReason,
  AuthorityOperationKind,
  AuthorityResolution,
  ConnectionResourceScope,
  CustomerAuthorityResolver,
  CustomerContext,
  EnabledToolName,
  Uuid,
} from '../../src/modules/agent/tools/index.js';

export interface ConnectionAuthorityRecord {
  readonly tenantId: Uuid;
  readonly connectionId: Uuid;
  readonly scope: ConnectionResourceScope;
  readonly activeRequesters?: readonly Uuid[];
  readonly currentControlRevision?: string;
  readonly paused?: boolean;
  readonly retired?: boolean;
  readonly globalAiEnabled?: boolean;
  readonly connectionAiEnabled?: boolean;
  readonly takeoverActive?: boolean;
  readonly ambiguitySuspended?: boolean;
}

export interface AuthorityCallRecord {
  readonly customer: CustomerContext;
  readonly tool: EnabledToolName;
  readonly kind: AuthorityOperationKind;
}

/**
 * Deterministic in-memory authority resolver double (C2A/C3A/D5A).
 * Re-evaluates current state on every invocation with no caching.
 */
export class FakeCustomerAuthorityResolver implements CustomerAuthorityResolver {
  private readonly connections = new Map<string, ConnectionAuthorityRecord>();
  private technicalFailure: 'unavailable' | Error | null = null;
  readonly calls: AuthorityCallRecord[] = [];

  constructor(records: readonly ConnectionAuthorityRecord[] = []) {
    for (const record of records) {
      this.setConnection(record);
    }
  }

  private key(tenantId: Uuid, connectionId: Uuid): string {
    return `${tenantId.toLowerCase()}:${connectionId.toLowerCase()}`;
  }

  setConnection(record: ConnectionAuthorityRecord): void {
    this.connections.set(this.key(record.tenantId, record.connectionId), {
      ...record,
    });
  }

  patchConnection(
    tenantId: Uuid,
    connectionId: Uuid,
    patch: Partial<
      Omit<ConnectionAuthorityRecord, 'tenantId' | 'connectionId'>
    >,
  ): void {
    const k = this.key(tenantId, connectionId);
    const existing = this.connections.get(k);
    if (!existing) {
      throw new Error(`Unknown connection fixture ${k}`);
    }
    this.connections.set(k, { ...existing, ...patch });
  }

  setTechnicalFailure(failure: 'unavailable' | Error | null): void {
    this.technicalFailure = failure;
  }

  resolve(
    customer: CustomerContext,
    operation: {
      readonly tool: EnabledToolName;
      readonly kind: AuthorityOperationKind;
    },
  ): Promise<AuthorityResolution> {
    this.calls.push({
      customer,
      tool: operation.tool,
      kind: operation.kind,
    });

    if (this.technicalFailure instanceof Error) {
      return Promise.reject(this.technicalFailure);
    }
    if (this.technicalFailure === 'unavailable') {
      return Promise.resolve({ kind: 'unavailable' });
    }

    const record = this.connections.get(
      this.key(customer.tenantId, customer.connectionId),
    );
    if (!record) {
      return Promise.resolve(deny('unauthorized_connection'));
    }
    if (record.retired) {
      return Promise.resolve(deny('connection_retired'));
    }
    if (record.paused) {
      return Promise.resolve(deny('connection_paused'));
    }
    if (
      record.globalAiEnabled === false ||
      record.connectionAiEnabled === false
    ) {
      return Promise.resolve(deny('ai_disabled'));
    }
    if (
      record.activeRequesters !== undefined &&
      !record.activeRequesters.some(
        (id) => id.toLowerCase() === customer.requesterId.toLowerCase(),
      )
    ) {
      return Promise.resolve(deny('requester_not_found'));
    }
    if (
      record.currentControlRevision !== undefined &&
      record.currentControlRevision !== customer.controlRevision
    ) {
      return Promise.resolve(deny('control_superseded'));
    }

    const takeoverActive = record.takeoverActive === true;
    if (takeoverActive && operation.kind === 'read') {
      return Promise.resolve(deny('takeover_active'));
    }

    // Ambiguity-only suspension governs automatic reply dispatch, not mutation
    // admission (CON-03 INT-Q-03 / ADR-0003).
    const controlState = record.ambiguitySuspended
      ? 'AMBIGUITY_SUSPENDED'
      : 'ACTIVE';
    return Promise.resolve({
      kind: 'authorized',
      scope: record.scope,
      controlState,
      canAdmitNewMutations: !takeoverActive,
    });
  }
}

function deny(reason: AuthorityDenialReason): AuthorityResolution {
  return { kind: 'denied', reason };
}
