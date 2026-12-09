import type {
  ConnectionResourceScope,
  CustomerContext,
  EnabledToolName,
  Uuid,
} from './contracts.js';

export const CUSTOMER_AUTHORITY_RESOLVER = Symbol(
  'CUSTOMER_AUTHORITY_RESOLVER',
);

export type AuthorityOperationKind = 'read' | 'prepare' | 'mutation';

export type AuthorityDenialReason =
  | 'unauthorized_connection'
  | 'connection_paused'
  | 'connection_retired'
  | 'ai_disabled'
  | 'control_superseded'
  | 'takeover_active'
  | 'requester_not_found';

export type AuthorityResolution =
  | {
      readonly kind: 'authorized';
      readonly scope: ConnectionResourceScope;
      readonly controlState: 'ACTIVE' | 'AMBIGUITY_SUSPENDED';
      readonly canAdmitNewMutations: boolean;
    }
  | {
      readonly kind: 'denied';
      readonly reason: AuthorityDenialReason;
    }
  | {
      readonly kind: 'unavailable';
    };

/**
 * Injected outbound port for fresh per-tool authority and scope resolution
 * (C2A, C3A, C4A, D5A). Implementations must not cache permissions across runs.
 */
export interface CustomerAuthorityResolver {
  resolve(
    customer: CustomerContext,
    operation: {
      readonly tool: EnabledToolName;
      readonly kind: AuthorityOperationKind;
    },
    signal?: AbortSignal,
  ): Promise<AuthorityResolution>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeResourceScope(
  scope: unknown,
): ConnectionResourceScope | null {
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) {
    return null;
  }
  const candidate = scope as Record<string, unknown>;
  if (candidate.kind === 'GENERAL' && Object.keys(candidate).length === 1) {
    return Object.freeze({ kind: 'GENERAL' as const });
  }
  if (
    candidate.kind === 'RESTRICTED' &&
    Object.keys(candidate).length === 2 &&
    Array.isArray(candidate.resourceIds) &&
    candidate.resourceIds.every(
      (id): id is string => typeof id === 'string' && UUID_PATTERN.test(id),
    )
  ) {
    const normalized = Array.from(
      new Set(candidate.resourceIds.map((id) => id.toLowerCase())),
    );
    return Object.freeze({
      kind: 'RESTRICTED' as const,
      resourceIds: Object.freeze(normalized),
    });
  }
  return null;
}

export function isResourceWithinScope(
  scope: ConnectionResourceScope,
  resourceId: Uuid,
): boolean {
  if (scope.kind === 'GENERAL') {
    return true;
  }
  const target = resourceId.toLowerCase();
  return scope.resourceIds.some((id) => id.toLowerCase() === target);
}
