import { describe, expect, it, vi } from 'vitest';
import { verifiedOperator } from '../../../../../platform/audit/audit-event.js';
import type { MembershipCommands } from '../../../application/membership-commands.js';
import type { OperatorCommands } from '../../../application/operator-commands.js';
import type { OperatorOnboarding } from '../../../application/operator-onboarding.js';
import { type ConsoleDeps, runConsole } from './operator-console.js';

const operator = verifiedOperator('ops-primary-01');
const userId = '0f8fad5b-d9cb-469f-a165-70867728950e';

/** `null` answers model a cancelled read. */
function script(visible: (string | null)[], hidden: (string | null)[] = []) {
  const said: string[] = [];
  const prompts: string[] = [];
  const secrets: string[] = [];
  return {
    said: () => said.join('\n'),
    prompts,
    secrets,
    port: {
      say: (text: string) => said.push(text),
      ask: (prompt: string) => {
        prompts.push(prompt);
        return Promise.resolve(visible.length ? visible.shift()! : null);
      },
      secret: (prompt: string) => {
        secrets.push(prompt);
        return Promise.resolve(hidden.length ? hidden.shift()! : null);
      },
    },
  };
}

function deps(terminal: ConsoleDeps['terminal']) {
  const spies = {
    createUser: vi.fn(() => Promise.resolve({ kind: 'created', userId })),
    bootstrapBusiness: vi.fn(() => Promise.resolve({ kind: 'slug_taken' })),
    attach: vi.fn(() =>
      Promise.resolve({ kind: 'attached', membershipId: 'm-1' }),
    ),
    resetCredential: vi.fn(() => Promise.resolve({ kind: 'reset' })),
    revokeSessions: vi.fn(() => Promise.resolve({ kind: 'revoked' })),
    disableUser: vi.fn(() => Promise.resolve({ kind: 'last_admin' })),
  };
  const value = {
    terminal,
    operator,
    onboarding: spies as unknown as OperatorOnboarding,
    memberships: spies as unknown as MembershipCommands,
    commands: spies as unknown as OperatorCommands,
  } satisfies ConsoleDeps;
  return { value, spies };
}

describe('operator console', () => {
  it('runs a confirmed reset with a hidden, repeated password and no echo', async () => {
    const t = script(
      ['4', userId, 'RESET', '0'],
      ['s3cret-pass', 's3cret-pass'],
    );
    const { value, spies } = deps(t.port);
    await runConsole(value);
    expect(spies.resetCredential).toHaveBeenCalledWith(
      operator,
      userId,
      's3cret-pass',
    );
    expect(t.secrets).toHaveLength(2);
    expect(t.said()).toContain('every session was closed');
    expect(t.said() + t.prompts.join()).not.toContain('s3cret-pass');
  });

  it('writes nothing unless the exact phrase is typed', async () => {
    for (const answer of ['reset', 'yes', '', null]) {
      const t = script(['4', userId, answer], ['p', 'p']);
      const { value, spies } = deps(t.port);
      await runConsole(value);
      expect(spies.resetCredential).not.toHaveBeenCalled();
      expect(t.said()).toContain('Not confirmed');
    }
    const t = script(['6', userId, 'revoke', '5', userId, 'DISABLE', '0']);
    const { value, spies } = deps(t.port);
    await runConsole(value);
    expect(spies.disableUser).not.toHaveBeenCalled();
    expect(spies.revokeSessions).not.toHaveBeenCalled();
  });

  it('does not run a command when the passwords differ or hidden entry is cancelled', async () => {
    for (const hidden of [['a', 'b'], [null], ['a', null]]) {
      const t = script(['4', userId, 'RESET'], hidden);
      const { value, spies } = deps(t.port);
      await runConsole(value);
      expect(spies.resetCredential).not.toHaveBeenCalled();
      expect(t.said()).toContain('Cancelled');
    }
  });

  it('maps outcomes to fixed texts and never to error detail', async () => {
    const t = script(['6', userId, 'DISABLE', '0']);
    const { value, spies } = deps(t.port);
    await runConsole(value);
    expect(spies.disableUser).toHaveBeenCalledWith(operator, userId);
    expect(t.said()).toContain('without an active Admin');

    const failing = script(['5', userId, 'REVOKE', '0']);
    const second = deps(failing.port);
    second.spies.revokeSessions.mockRejectedValueOnce(
      new Error('postgres://user:pw@host/db'),
    );
    await runConsole(second.value);
    expect(failing.said()).toContain('nothing was kept');
    expect(failing.said()).not.toMatch(/postgres|pw@/);
  });

  it('shows only allowlisted fields of an invalid input', async () => {
    const t = script(['5', 'x', 'REVOKE', '5', 'y', 'REVOKE', '0']);
    const { value, spies } = deps(t.port);
    spies.revokeSessions
      .mockResolvedValueOnce({ kind: 'invalid', field: 'userId' } as never)
      .mockResolvedValueOnce({ kind: 'invalid', field: 'secret-x' } as never);
    await runConsole(value);
    expect(t.said()).toContain('Invalid userId.');
    expect(t.said()).toContain('Invalid input.');
    expect(t.said()).not.toContain('secret-x');
  });

  it('creates accounts, businesses and memberships only after confirmation', async () => {
    const t = script(
      [
        '1',
        'Ana@Example.test',
        'Ana',
        'CREATE',
        '2',
        'Biz',
        'biz',
        'America/Argentina/Buenos_Aires',
        'ARS',
        userId,
        'CREATE',
        '3',
        'tenant',
        userId,
        'role',
        'ATTACH',
        '0',
      ],
      ['pw-one-1', 'pw-one-1'],
    );
    const { value, spies } = deps(t.port);
    await runConsole(value);
    expect(spies.createUser).toHaveBeenCalledWith(operator, {
      email: 'Ana@Example.test',
      fullName: 'Ana',
      password: 'pw-one-1',
    });
    expect(spies.bootstrapBusiness).toHaveBeenCalledWith(operator, {
      business: {
        name: 'Biz',
        slug: 'biz',
        timezone: 'America/Argentina/Buenos_Aires',
        currency: 'ARS',
      },
      admin: { kind: 'existing', userId },
    });
    expect(spies.attach).toHaveBeenCalledWith(operator, {
      tenantId: 'tenant',
      userId,
      roleId: 'role',
    });
    expect(t.said()).toContain(`userId: ${userId}`);
    expect(t.said()).toContain('slug is taken');
  });

  it('offers no membership change that an Admin-only workflow owns', async () => {
    const t = script(['7', 'constructor', '__proto__', '0']);
    const { value, spies } = deps(t.port);
    await runConsole(value);
    expect(t.said().match(/Choose a listed option/g)).toHaveLength(3);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    expect(Object.keys(spies)).not.toContain('reassignRole');
  });

  it('ends when the terminal goes away', async () => {
    const t = script([]);
    await runConsole(deps(t.port).value);
    expect(t.prompts).toEqual(['> ']);
  });
});
