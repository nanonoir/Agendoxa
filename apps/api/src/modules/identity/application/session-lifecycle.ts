import { createHash, randomBytes } from 'node:crypto';
import {
  SESSION_ABSOLUTE_LIFETIME_SECONDS,
  signInPasswordSchema,
} from '@agendoxa/shared';
import {
  AuthenticationCore,
  type LoginResult,
  type ReauthenticationResult,
} from './authentication-core.js';
import type {
  PasswordHashResult,
  PasswordVerifier,
} from './password-verifier.js';
import type {
  Account,
  Clock,
  CommitResult,
  SessionInsert,
  SelfServiceRejection,
  SessionLifecycleStore,
  StoredSession,
  UserDirectory,
} from './ports.js';

const LIFETIME_MS = SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;

export interface AuthenticatedActor {
  userId: string;
  sessionToken: string;
}

export interface SessionLifecycleDeps {
  auth: AuthenticationCore;
  users: UserDirectory;
  passwords: PasswordVerifier;
  sessions: SessionLifecycleStore;
  clock: Clock;
  /** Test seam. Production draws 32 bytes from the CSPRNG. */
  bytes?: (size: number) => Buffer;
}

type Denied = Exclude<LoginResult, { kind: 'authenticated' }>;
type ProofDenied = Exclude<ReauthenticationResult, { kind: 'verified' }>;

export type IssuedSession = {
  token: string;
  csrfToken: string;
  expiresAt: Date;
};

export type SignInSessionResult =
  | ({ kind: 'authenticated'; userId: string } & IssuedSession)
  | Denied
  | { kind: 'rejected' };

export type CloseOthersResult =
  | { kind: 'closed' }
  | ProofDenied
  | { kind: 'rejected'; cause: SelfServiceRejection }
  | { kind: 'unavailable' };

export type PasswordChangeResult =
  | ({ kind: 'replaced' } & IssuedSession)
  | ProofDenied
  | { kind: 'rejected' }
  | { kind: 'unavailable' };

type OperatorMutationFailure = { kind: 'rejected' | 'unavailable' };

export type ResolveResult =
  | { kind: 'active'; userId: string; csrfToken: string; expiresAt: Date }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

export type SignOutResult =
  { kind: 'revoked' } | { kind: 'invalid' } | { kind: 'unavailable' };

type Mint = IssuedSession & { session: SessionInsert; issuedAt: Date };

/** Adapters call this inside the locked transaction, not before it. */
export function commitAllowsIssue(
  user: Account | null,
  verifiedSnapshot: string,
): boolean {
  return (
    user !== null && user.active && user.credentialRef === verifiedSnapshot
  );
}

/** Adapters call this inside the locked transaction, not before it. */
export function commitAllowsInitiator(
  session: StoredSession | null,
  userId: string,
  at: number,
): boolean {
  return (
    session !== null &&
    session.userId === userId &&
    session.revokedAt === null &&
    session.expiresAt.getTime() > at
  );
}

/** Both self-service writes call this inside the locked transaction. */
export function selfServiceRejection(
  user: Account | null,
  initiator: StoredSession | null,
  verifiedSnapshot: string,
  at: number,
): SelfServiceRejection | null {
  if (!user?.active || !commitAllowsInitiator(initiator, user.userId, at)) {
    return 'initiator_invalid';
  }
  return commitAllowsIssue(user, verifiedSnapshot) ? null : 'proof_stale';
}

/**
 * Issues, resolves, revokes and rotates sessions.
 * Admission and bcrypt stay outside the store.
 * No HTTP, Nest or database here: `IdentityModule` composes it.
 */
export class SessionLifecycle {
  private readonly bytes: (size: number) => Buffer;

  constructor(private readonly deps: SessionLifecycleDeps) {
    this.bytes = deps.bytes ?? randomBytes;
  }

  async signIn(email: string, password: string): Promise<SignInSessionResult> {
    const admitted = await this.deps.auth.signIn(email, password);
    if (admitted.kind !== 'authenticated') return admitted;
    const minted = this.mint(this.deps.clock.now());
    if (!minted) return { kind: 'unavailable' };
    const decision = await this.gate(() =>
      this.deps.sessions.issue({
        userId: admitted.userId,
        verifiedSnapshot: admitted.credentialSnapshot,
        session: minted.session,
      }),
    );
    if (decision !== 'committed') return { kind: decision };
    return {
      kind: 'authenticated',
      userId: admitted.userId,
      token: minted.token,
      csrfToken: minted.csrfToken,
      expiresAt: minted.expiresAt,
    };
  }

  async resolve(token: string): Promise<ResolveResult> {
    const digest = digestPresented(token);
    if (!digest) return { kind: 'invalid' };
    try {
      const session = await this.deps.sessions.findByDigest(digest);
      const now = this.deps.clock.now().getTime();
      if (!session || session.revokedAt || session.expiresAt.getTime() <= now) {
        return { kind: 'invalid' };
      }
      const user = await this.deps.users.findById(session.userId);
      if (!user?.active || session.expiresAt <= this.deps.clock.now())
        return { kind: 'invalid' };
      return {
        kind: 'active',
        userId: session.userId,
        csrfToken: session.csrfToken,
        expiresAt: session.expiresAt,
      };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async signOut(token: string): Promise<SignOutResult> {
    const digest = digestPresented(token);
    if (!digest) return { kind: 'invalid' };
    try {
      const revoked = await this.deps.sessions.revokePresented(
        digest,
        this.deps.clock,
      );
      return { kind: revoked ? 'revoked' : 'invalid' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  async closeOthers(
    actor: AuthenticatedActor,
    password: string,
  ): Promise<CloseOthersResult> {
    const ready = await this.proof(actor, password);
    // A token that cannot be digested is no initiator.
    if (ready.kind === 'rejected') {
      return { kind: 'rejected', cause: 'initiator_invalid' };
    }
    if (ready.kind !== 'ready') return ready;
    const decision = await this.gate(() =>
      this.deps.sessions.closeOthers({
        userId: actor.userId,
        verifiedSnapshot: ready.snapshot,
        initiatingDigest: ready.digest,
        clock: this.deps.clock,
      }),
    );
    if (decision === 'committed') return { kind: 'closed' };
    if (decision === 'unavailable') return { kind: 'unavailable' };
    return { kind: 'rejected', cause: decision };
  }

  async changeOwnPassword(
    actor: AuthenticatedActor,
    currentPassword: string,
    nextPassword: string,
  ): Promise<PasswordChangeResult> {
    if (!signInPasswordSchema.safeParse(nextPassword).success)
      return { kind: 'validation' };
    const ready = await this.proof(actor, currentPassword);
    if (ready.kind !== 'ready') return ready;
    let hashed: PasswordHashResult;
    try {
      hashed = await this.deps.passwords.hash(nextPassword);
    } catch {
      return { kind: 'unavailable' };
    }
    if (!hashed.ok) {
      return hashed.reason === 'rejected'
        ? { kind: 'validation' }
        : { kind: 'unavailable' };
    }
    const minted = this.mint(this.deps.clock.now());
    if (!minted) return { kind: 'unavailable' };
    const decision = await this.gate(() =>
      this.deps.sessions.changePassword({
        userId: actor.userId,
        verifiedSnapshot: ready.snapshot,
        initiatingDigest: ready.digest,
        replacementCredential: hashed.verifier,
        replacement: minted.session,
        clock: this.deps.clock,
      }),
    );
    if (decision !== 'committed') return { kind: decision };
    return {
      kind: 'replaced',
      token: minted.token,
      csrfToken: minted.csrfToken,
      expiresAt: minted.expiresAt,
    };
  }

  /** IAM-01 must authorize and authenticate the operator before calling. */
  async resetCredential(
    userId: string,
    nextPassword: string,
  ): Promise<OperatorMutationFailure | { kind: 'reset' | 'validation' }> {
    const hashed = await this.deps.passwords
      .hash(nextPassword)
      .catch(() => null);
    if (!hashed) return { kind: 'unavailable' };
    if (!hashed.ok) {
      return {
        kind: hashed.reason === 'rejected' ? 'validation' : 'unavailable',
      };
    }
    const decision = await this.gate(() =>
      this.deps.sessions.resetCredential({
        userId,
        credentialRef: hashed.verifier,
        at: this.deps.clock.now(),
      }),
    );
    return { kind: decision === 'committed' ? 'reset' : decision };
  }

  /** IAM-01 authorizes the operator; its store enforces the last-Admin rule. */
  async deactivate(
    userId: string,
  ): Promise<OperatorMutationFailure | { kind: 'deactivated' }> {
    const decision = await this.gate(() =>
      this.deps.sessions.deactivate({ userId, at: this.deps.clock.now() }),
    );
    return { kind: decision === 'committed' ? 'deactivated' : decision };
  }

  private async proof(
    actor: AuthenticatedActor,
    password: string,
  ): Promise<
    | { kind: 'ready'; snapshot: string; digest: string }
    | ProofDenied
    | { kind: 'rejected' }
  > {
    const verified = await this.deps.auth.reauthenticate(
      actor.userId,
      password,
    );
    if (verified.kind !== 'verified') return verified;
    const digest = digestPresented(actor.sessionToken);
    if (!digest) return { kind: 'rejected' };
    return { kind: 'ready', snapshot: verified.credentialSnapshot, digest };
  }

  private mint(issuedAt: Date): Mint | null {
    const token = this.bytes(32);
    const csrf = this.bytes(32);
    if (token.length !== 32 || csrf.length !== 32) return null;
    const expiresAt = new Date(issuedAt.getTime() + LIFETIME_MS);
    const csrfToken = csrf.toString('base64url');
    return {
      token: token.toString('base64url'),
      csrfToken,
      expiresAt,
      issuedAt,
      session: {
        tokenDigest: createHash('sha256').update(token).digest('hex'),
        csrfToken,
        issuedAt,
        expiresAt,
      },
    };
  }

  private async gate<T extends string = CommitResult>(
    run: () => Promise<T>,
  ): Promise<T | 'unavailable'> {
    try {
      return await run();
    } catch {
      return 'unavailable';
    }
  }
}

function digestPresented(token: string): string | null {
  const raw = Buffer.from(token, 'base64url');
  if (raw.length !== 32 || raw.toString('base64url') !== token) return null;
  return createHash('sha256').update(raw).digest('hex');
}
