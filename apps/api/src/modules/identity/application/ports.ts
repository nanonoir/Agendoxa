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
