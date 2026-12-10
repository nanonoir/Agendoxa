import type { OperatorIdentity } from '../../../platform/audit/audit-event.js';
import type { PasswordVerifier } from './password-verifier.js';
import type { Clock, OperatorSessionStore } from './ports.js';

export type OperatorCommandResult<Done extends string> =
  | { kind: Done }
  | { kind: 'invalid'; field: 'userId' | 'password' }
  | { kind: 'user_not_found' | 'unavailable' };

/** `last_admin` is TEN-Q1: a business would lose its last eligible Admin. */
export type DisableOutcome =
  | OperatorCommandResult<'disabled'>
  | { kind: 'last_admin' | 'membership_changed' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Operator-only credential and session commands (G-5). The caller has verified
 * the operator identity: the brand is the proof, and every method needs it, so
 * there is no unaudited path. Each is one store transaction that appends its
 * instance audit record; an append failure rolls the change back and is
 * reported as `unavailable`. None issues a session, and reset never touches the
 * user's status. A failed write is not retried here.
 */
export class OperatorCommands {
  constructor(
    private readonly store: OperatorSessionStore,
    private readonly passwords: PasswordVerifier,
    private readonly clock: Clock,
  ) {}

  /** The password is hashed as given (bcrypt, outside any transaction). */
  async resetCredential(
    operator: OperatorIdentity,
    userId: string,
    password: string,
  ): Promise<OperatorCommandResult<'reset'>> {
    const id = userIdOf(userId);
    if (!id) return { kind: 'invalid', field: 'userId' };
    const hashed = await this.passwords.hash(password).catch(() => null);
    if (!hashed) return { kind: 'unavailable' };
    if (!hashed.ok) {
      return hashed.reason === 'rejected'
        ? { kind: 'invalid', field: 'password' }
        : { kind: 'unavailable' };
    }
    return this.commit('reset', () =>
      this.store.resetCredential({
        userId: id,
        credentialRef: hashed.verifier,
        at: this.clock.now(),
        audit: { action: 'user.credential_reset', operator },
      }),
    );
  }

  /** Closes every live session; the password and the status stay. */
  async revokeSessions(
    operator: OperatorIdentity,
    userId: string,
  ): Promise<OperatorCommandResult<'revoked'>> {
    const id = userIdOf(userId);
    if (!id) return { kind: 'invalid', field: 'userId' };
    return this.commit('revoked', () =>
      this.store.revokeSessions({
        userId: id,
        at: this.clock.now(),
        audit: { action: 'user.sessions_revoked', operator },
      }),
    );
  }

  async disableUser(
    operator: OperatorIdentity,
    userId: string,
  ): Promise<DisableOutcome> {
    const id = userIdOf(userId);
    if (!id) return { kind: 'invalid', field: 'userId' };
    try {
      const result = await this.store.disable({
        userId: id,
        at: this.clock.now(),
        audit: { action: 'user.disabled', operator },
      });
      return result === 'committed' ? { kind: 'disabled' } : { kind: result };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  private async commit<Done extends string>(
    done: Done,
    run: () => Promise<'committed' | 'rejected'>,
  ): Promise<OperatorCommandResult<Done>> {
    try {
      return (await run()) === 'committed'
        ? { kind: done }
        : { kind: 'user_not_found' };
    } catch {
      return { kind: 'unavailable' };
    }
  }
}

function userIdOf(value: string): string | null {
  return UUID.test(value) ? value.toLowerCase() : null;
}
