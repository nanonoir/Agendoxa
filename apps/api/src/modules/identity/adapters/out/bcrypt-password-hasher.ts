import { compare, hash } from 'bcrypt';
import type { PasswordHasher } from '../../application/ports.js';

/** Async bcrypt. Cost is chosen by the caller; the pilot starts at 12. */
export class BcryptPasswordHasher implements PasswordHasher {
  hash(password: string, cost: number): Promise<string> {
    return hash(password, cost);
  }

  compare(password: string, passwordHash: string): Promise<boolean> {
    return compare(password, passwordHash);
  }
}
