import { signInPasswordSchema } from '@agendoxa/shared';
import type { AdmissionLimiter } from './admission-limiter.js';
import {
  usableBcryptVerifier,
  type PasswordVerifier,
} from './password-verifier.js';
import type {
  Account,
  EmailCanonicalizer,
  LoginIncidentSink,
  TechnicalLog,
  UserDirectory,
} from './ports.js';

type Failure =
  | { kind: 'invalid_credentials' }
  | { kind: 'validation' }
  | { kind: 'unavailable' };

type Denied = Failure | { kind: 'throttled'; retryAfterSeconds: number };

export type LoginResult =
  | { kind: 'authenticated'; userId: string; credentialSnapshot: string }
  | Denied;

export type ReauthenticationResult =
  { kind: 'verified'; credentialSnapshot: string } | Denied;

export interface AuthenticationDeps {
  users: UserDirectory;
  passwords: PasswordVerifier;
  admission: AdmissionLimiter;
  incidents: LoginIncidentSink;
  log: TechnicalLog;
  canonicalEmail: EmailCanonicalizer;
  /** Limits queued and running writes. A stuck write keeps its slot. */
  maxIncidents: number;
}

type Counted<T> = {
  outcome: 'success' | 'failure' | 'neutral';
  value: T | Failure;
};

/** Login and reauthentication admission. No session, HTTP or database. */
export class AuthenticationCore {
  private pendingIncidents = 0;

  constructor(private readonly deps: AuthenticationDeps) {}

  signIn(email: string, password: string): Promise<LoginResult> {
    const key = this.deps.canonicalEmail(email);
    return this.attempt(
      'login',
      key,
      () => this.deps.users.findByCanonicalEmail(key),
      password,
      (account) => ({
        kind: 'authenticated' as const,
        userId: account.userId,
        credentialSnapshot: account.credentialRef,
      }),
      true,
    );
  }

  reauthenticate(
    userId: string,
    password: string,
  ): Promise<ReauthenticationResult> {
    return this.attempt(
      'reauth',
      userId,
      () => this.deps.users.findById(userId),
      password,
      (account) => ({
        kind: 'verified' as const,
        credentialSnapshot: account.credentialRef,
      }),
      false,
    );
  }

  private async attempt<T>(
    policy: 'login' | 'reauth',
    key: string,
    read: () => Promise<Account | null>,
    password: string,
    accept: (account: Account & { credentialRef: string }) => T,
    countDecoy: boolean,
  ): Promise<T | Denied> {
    if (!signInPasswordSchema.safeParse(password).success)
      return { kind: 'validation' };
    const admitted = await this.deps.admission.run(policy, key, () =>
      this.decide(read, password, accept, countDecoy),
    );
    if (admitted.kind !== 'ok') return admitted;
    if (policy === 'login') this.emit(admitted.incident);
    return admitted.value;
  }

  private async decide<T>(
    read: () => Promise<Account | null>,
    password: string,
    accept: (account: Account & { credentialRef: string }) => T,
    countDecoy: boolean,
  ): Promise<Counted<T>> {
    const account = await this.load(read);
    if (account === 'unavailable') return neutral({ kind: 'unavailable' });
    const verdict = await this.verdict(account, password);
    if (verdict === 'rejected') return neutral({ kind: 'validation' });
    if (verdict === 'unavailable' || verdict === 'saturated') {
      return neutral({ kind: 'unavailable' });
    }
    if (verdict === 'match' && this.usable(account)) {
      return { outcome: 'success', value: accept(account) };
    }
    const counted =
      verdict === 'mismatch' && (countDecoy || this.usable(account));
    return {
      outcome: counted ? 'failure' : 'neutral',
      value: { kind: 'invalid_credentials' },
    };
  }

  private usable(
    account: Account | null,
  ): account is Account & { credentialRef: string } {
    return (
      account?.active === true &&
      usableBcryptVerifier(account.credentialRef, this.deps.passwords.cost)
    );
  }

  private async verdict(account: Account | null, password: string) {
    const usable = this.usable(account);
    try {
      return await this.deps.passwords.verify(
        password,
        usable ? account.credentialRef : null,
        usable,
      );
    } catch {
      return 'unavailable' as const;
    }
  }

  private async load(
    read: () => Promise<Account | null>,
  ): Promise<Account | null | 'unavailable'> {
    try {
      return await read();
    } catch {
      return 'unavailable';
    }
  }

  /** Schedules one write. The returned login result does not wait for it. */
  private emit(incident: { episodeId: string; key: string } | null): void {
    if (incident === null) return;
    if (this.pendingIncidents >= this.deps.maxIncidents) {
      this.noteFailure();
      return;
    }
    this.pendingIncidents += 1;
    const signal = {
      episodeId: incident.episodeId,
      canonicalEmail: incident.key,
    };
    // Let the caller receive the login result before invoking the sink.
    const pending = new Promise<void>((resolve) => setImmediate(resolve)).then(
      () => this.deps.incidents.record(signal),
    );
    void pending.then(
      () => {
        this.pendingIncidents -= 1;
      },
      () => {
        this.pendingIncidents -= 1;
        this.noteFailure();
      },
    );
  }

  private noteFailure(): void {
    try {
      this.deps.log.securityIncidentFailed();
    } catch {
      return undefined;
    }
  }
}

function neutral(value: Failure): {
  outcome: 'neutral';
  value: Failure;
} {
  return { outcome: 'neutral', value };
}
