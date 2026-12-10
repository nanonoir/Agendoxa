import { describe, expect, it, vi } from 'vitest';
import { verifiedOperator } from '../../../platform/audit/audit-event.js';
import { OperatorCommands } from './operator-commands.js';
import type { PasswordVerifier } from './password-verifier.js';
import type { DisableResult, OperatorSessionStore } from './ports.js';

const operator = verifiedOperator('ops-primary-01');
const userId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const at = new Date('2030-01-01T00:00:00Z');

function build(
  over: {
    disable?: DisableResult | Error;
    commit?: 'committed' | 'rejected' | Error;
    hash?: Awaited<ReturnType<PasswordVerifier['hash']>> | Error;
  } = {},
) {
  const settle = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  const store = {
    resetCredential: vi.fn(() => settle(over.commit ?? 'committed')),
    revokeSessions: vi.fn(() => settle(over.commit ?? 'committed')),
    disable: vi.fn(() => settle(over.disable ?? 'committed')),
  } satisfies OperatorSessionStore;
  const hash = vi.fn(() =>
    settle(over.hash ?? { ok: true as const, verifier: '$2b$12$verifier' }),
  );
  const commands = new OperatorCommands(
    store,
    { hash } as unknown as PasswordVerifier,
    { now: () => at },
  );
  return { commands, store, hash };
}

describe('OperatorCommands', () => {
  it('always sends the verified operator with a fixed audit action', async () => {
    const { commands, store } = build();
    await commands.resetCredential(
      operator,
      userId.toUpperCase(),
      'new-secret',
    );
    await commands.revokeSessions(operator, userId);
    await commands.disableUser(operator, userId);
    expect(store.resetCredential).toHaveBeenCalledWith({
      userId,
      credentialRef: '$2b$12$verifier',
      at,
      audit: { action: 'user.credential_reset', operator },
    });
    expect(store.revokeSessions).toHaveBeenCalledWith({
      userId,
      at,
      audit: { action: 'user.sessions_revoked', operator },
    });
    expect(store.disable).toHaveBeenCalledWith({
      userId,
      at,
      audit: { action: 'user.disabled', operator },
    });
  });

  it('maps every outcome without exposing a store error', async () => {
    const failure = new Error('connection string postgres://secret');
    const unavailable = { kind: 'unavailable' };
    expect(
      await build({ commit: 'rejected' }).commands.revokeSessions(
        operator,
        userId,
      ),
    ).toEqual({ kind: 'user_not_found' });
    expect(
      await build({ commit: failure }).commands.revokeSessions(
        operator,
        userId,
      ),
    ).toEqual(unavailable);
    expect(
      await build({ commit: failure }).commands.resetCredential(
        operator,
        userId,
        'x',
      ),
    ).toEqual(unavailable);
    for (const reason of [
      'user_not_found',
      'last_admin',
      'membership_changed',
    ] as const) {
      expect(
        await build({ disable: reason }).commands.disableUser(operator, userId),
      ).toEqual({ kind: reason });
    }
    expect(
      await build({ disable: failure }).commands.disableUser(operator, userId),
    ).toEqual(unavailable);
  });

  it('rejects input before hashing or writing anything', async () => {
    const { commands, store, hash } = build({
      hash: { ok: false, reason: 'rejected' },
    });
    expect(await commands.revokeSessions(operator, 'not-a-uuid')).toEqual({
      kind: 'invalid',
      field: 'userId',
    });
    expect(await commands.disableUser(operator, '')).toEqual({
      kind: 'invalid',
      field: 'userId',
    });
    expect(await commands.resetCredential(operator, 'x', 'p')).toEqual({
      kind: 'invalid',
      field: 'userId',
    });
    expect(hash).not.toHaveBeenCalled();
    expect(
      await commands.resetCredential(operator, userId, 'x'.repeat(100)),
    ).toEqual({
      kind: 'invalid',
      field: 'password',
    });
    expect(store.resetCredential).not.toHaveBeenCalled();
  });

  it('reports an unavailable hasher or one that fails as unavailable', async () => {
    for (const hash of [
      { ok: false, reason: 'saturated' } as const,
      new Error('boom'),
    ]) {
      const { commands, store } = build({ hash });
      expect(await commands.resetCredential(operator, userId, 'p')).toEqual({
        kind: 'unavailable',
      });
      expect(store.resetCredential).not.toHaveBeenCalled();
    }
  });
});
