import type { SessionView, TenantContextView } from '@agendoxa/shared';
import type { OperatorCommandAudit } from '../../../platform/audit/audit-event.js';
import type { TenantContext } from '../../../platform/context/tenant-context.js';

/** Replaceable password hash. The pilot uses native bcrypt. */
export interface PasswordHasher {
  hash(password: string, cost: number): Promise<string>;
  compare(password: string, passwordHash: string): Promise<boolean>;
}

/**
 * Shared capacity for every hash and compare, including decoy work.
 * The numbers are operational configuration, not a product decision.
 */
export interface BcryptWorkloadLimits {
  concurrency: number;
  queueSize: number;
  waitMs: number;
}

/** Injected so admission deadlines do not depend on the wall clock. */
export interface Clock {
  now(): Date;
}

/** Injected. IAM-01 and IAM-03 still share one canonicalization rule. */
export type EmailCanonicalizer = (email: string) => string;

export interface Account {
  userId: string;
  canonicalEmail: string;
  active: boolean;
  /** Null means no usable credential. Unfamiliar values stay unused. */
  credentialRef: string | null;
}

export interface UserDirectory {
  findByCanonicalEmail(canonicalEmail: string): Promise<Account | null>;
  findById(userId: string): Promise<Account | null>;
}

export const SESSION_VIEW_READER = Symbol('SESSION_VIEW_READER');

/** Display only. Null for a missing or disabled user; failed reads throw. */
export interface SessionViewReader {
  findActive(userId: string): Promise<Omit<SessionView, 'csrfToken'> | null>;
}

/**
 * The tenant selected by the path is only a selector: this answers with a
 * context only for the user's active membership, active role and active user
 * of that tenant. Failed reads throw.
 */
export interface TenantMembershipReader {
  findActive(tenantId: string, userId: string): Promise<TenantContext | null>;
}

export const TENANT_CONTEXT_READER = Symbol('TENANT_CONTEXT_READER');

/**
 * The actor's role and effective permissions, read fresh in one statement
 * under the same rule as the permission checker (API-DM-07). Null when the
 * membership, role or user no longer counts; failed reads throw.
 */
export interface TenantContextReader {
  describe(context: TenantContext): Promise<TenantContextView | null>;
}

export interface LoginIncidentSignal {
  episodeId: string;
  canonicalEmail: string;
}

/** Best-effort. Callers must not await this on the response path. */
export interface LoginIncidentSink {
  record(signal: LoginIncidentSignal): void | Promise<void>;
}

/** Sanitized: no account, password, token or verifier. */
export interface TechnicalLog {
  securityIncidentFailed(): void;
}

/** Digest and CSRF only. The raw token and the credential stay out. */
export interface StoredSession {
  tokenDigest: string;
  csrfToken: string;
  userId: string;
  issuedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export type SessionInsert = Omit<StoredSession, 'userId' | 'revokedAt'>;

export type CommitResult = 'committed' | 'rejected';

/** Read under the user lock. The initiator is judged before the proof. */
export type SelfServiceRejection = 'initiator_invalid' | 'proof_stale';

/**
 * One method is one transaction under the global user-row lock.
 * Re-read and writes commit together or roll back. No bcrypt here.
 */
export interface SessionLifecycleStore {
  issue(input: {
    userId: string;
    verifiedSnapshot: string;
    session: SessionInsert;
  }): Promise<CommitResult>;
  /** Both self-service writes recheck the initiator after acquiring the user lock. */
  changePassword(input: {
    userId: string;
    verifiedSnapshot: string;
    initiatingDigest: string;
    replacementCredential: string;
    replacement: SessionInsert;
    clock: Clock;
  }): Promise<CommitResult>;
  closeOthers(input: {
    userId: string;
    verifiedSnapshot: string;
    initiatingDigest: string;
    clock: Clock;
  }): Promise<'committed' | SelfServiceRejection>;
  /** Change the credential and revoke every session without issuing one. */
  resetCredential(input: {
    userId: string;
    credentialRef: string;
    at: Date;
    /** Operator command: the instance record commits with the reset. */
    audit?: OperatorCommandAudit;
  }): Promise<CommitResult>;
  /**
   * In one transaction, acquire shared tenant guards in stable order for every
   * business where the user has a membership, then acquire the user lock.
   * Membership-set changes must share that user guard or equivalent predicate
   * protection. If the under-lock re-read finds an unguarded business, abort
   * without writing; any retry starts a new transaction.
   * Re-read eligible Admins under those guards and reject without changing the
   * user or sessions if any business would lose its last active Admin.
   */
  deactivate(input: {
    userId: string;
    at: Date;
    /** Operator command: the instance record commits with the change. */
    audit?: OperatorCommandAudit;
  }): Promise<CommitResult>;
  findByDigest(tokenDigest: string): Promise<StoredSession | null>;
  /** Check presence, revocation and expiry using the clock under the user lock. */
  revokePresented(tokenDigest: string, clock: Clock): Promise<boolean>;
}

/** Why a global disable wrote nothing. Retry needs a new transaction. */
export type DisableResult =
  'committed' | 'user_not_found' | 'last_admin' | 'membership_changed';

/**
 * Operator-only global writes (IAM-01). Same transactions as the lifecycle
 * store, but the instance audit record is mandatory: it commits with the change
 * or nothing does. `rejected` means the user does not exist. No session is
 * ever issued.
 */
export interface OperatorSessionStore {
  resetCredential(input: {
    userId: string;
    credentialRef: string;
    at: Date;
    audit: OperatorCommandAudit;
  }): Promise<CommitResult>;
  /** Revoke every live session; credential and status stay as they were. */
  revokeSessions(input: {
    userId: string;
    at: Date;
    audit: OperatorCommandAudit;
  }): Promise<CommitResult>;
  /** Same guards and last-Admin protection as `deactivate`, with the reason. */
  disable(input: {
    userId: string;
    at: Date;
    audit: OperatorCommandAudit;
  }): Promise<DisableResult>;
}
