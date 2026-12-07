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
