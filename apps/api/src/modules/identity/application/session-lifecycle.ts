import { createHash, randomBytes } from 'node:crypto';
import { SESSION_ABSOLUTE_LIFETIME_SECONDS } from '@agendoxa/shared';
import { AuthenticationCore, type LoginResult } from './authentication-core.js';
import type {
  Account,
  Clock,
  CommitResult,
  SessionInsert,
  SessionLifecycleStore,
  UserDirectory,
} from './ports.js';

const LIFETIME_MS = SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;

export interface SessionLifecycleDeps {
  auth: AuthenticationCore;
  users: UserDirectory;
  sessions: SessionLifecycleStore;
  clock: Clock;
  /** Test seam. Production draws 32 bytes from the CSPRNG. */
  bytes?: (size: number) => Buffer;
}

type Denied = Exclude<LoginResult, { kind: 'authenticated' }>;

export type IssuedSession = {
  token: string;
  csrfToken: string;
  expiresAt: Date;
};

export type SignInSessionResult =
  | ({ kind: 'authenticated'; userId: string } & IssuedSession)
  | Denied
  | { kind: 'rejected' };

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

/**
 * Issues, resolves and revokes the presented session.
 * Admission and bcrypt stay outside the store.
 * No HTTP, Nest wiring, or database adapter in this delivery.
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

  private async gate(
    run: () => Promise<CommitResult>,
  ): Promise<CommitResult | 'unavailable'> {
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
