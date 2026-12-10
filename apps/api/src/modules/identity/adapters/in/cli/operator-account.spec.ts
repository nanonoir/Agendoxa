import { describe, expect, it, vi } from 'vitest';
import {
  OperatorDeniedError,
  resolveOperator,
  type SystemProbe,
} from './operator-account.js';

const path = '/etc/agendoxa/operators.json';
const mapping = (operators: unknown[]) => JSON.stringify({ operators });
const alice = { account: 'alice', uid: 1001, operatorId: 'op-alice-0001' };
const bob = { account: 'bob', uid: 1002, operatorId: 'op-bob-000002' };
const good = { uid: 0, mode: 0o644 };
const directory = { uid: 0, mode: 0o755, isDirectory: () => true };
const fd = 17;

function probe(
  over: Partial<{
    platform: NodeJS.Platform;
    account: { username: string; uid: number } | null | Error;
    file: ReturnType<SystemProbe['fstat']>;
    ancestor: ReturnType<SystemProbe['lstat']>;
    text: string | Error;
  }> = {},
) {
  const account =
    over.account === undefined
      ? { username: 'alice', uid: 1001 }
      : over.account;
  return {
    platform: over.platform ?? 'linux',
    account() {
      if (account instanceof Error) throw account;
      return account;
    },
    lstat: vi.fn(
      (target: string) => (target === '/etc' && over.ancestor) || directory,
    ),
    open: vi.fn(() => fd),
    fstat(descriptor: number) {
      expect(descriptor).toBe(fd);
      return over.file ?? { ...good, isFile: () => true };
    },
    read: vi.fn((descriptor: number) => {
      expect(descriptor).toBe(fd);
      if (over.text instanceof Error) throw over.text;
      return over.text ?? mapping([alice, bob]);
    }),
    close: vi.fn(),
  };
}

const denial = (system: SystemProbe, file = path) => {
  try {
    resolveOperator(file, system);
  } catch (error) {
    if (error instanceof OperatorDeniedError) return error.denial;
    throw error;
  }
  return null;
};

describe('operator account resolution', () => {
  it('maps the system account to its stable operator ID', () => {
    const system = probe();
    expect(resolveOperator(path, system).operatorId).toBe('op-alice-0001');
    expect(system.lstat.mock.calls).toEqual([
      ['/'],
      ['/etc'],
      ['/etc/agendoxa'],
    ]);
    expect(system.open).toHaveBeenCalledWith(path);
    expect(system.close).toHaveBeenCalledWith(fd);
    expect(
      resolveOperator(path, probe({ account: { username: 'bob', uid: 1002 } }))
        .operatorId,
    ).toBe('op-bob-000002');
  });

  it('ignores the environment and the arguments', () => {
    const original = { env: { ...process.env }, argv: [...process.argv] };
    process.env.USER = 'bob';
    process.env.LOGNAME = 'bob';
    process.env.SUDO_USER = 'bob';
    process.argv.push('--operator=bob', 'bob');
    try {
      expect(resolveOperator(path, probe()).operatorId).toBe('op-alice-0001');
    } finally {
      process.env = original.env;
      process.argv = original.argv;
    }
  });

  it('denies unsupported, unverifiable, root and unmapped accounts', () => {
    expect(denial(probe({ platform: 'win32' }))).toBe('unsupported_platform');
    expect(denial(probe({ account: null }))).toBe('account_unverified');
    expect(denial(probe({ account: new Error('no passwd') }))).toBe(
      'account_unverified',
    );
    expect(
      denial(
        probe({
          account: { username: 'root', uid: 0 },
          text: mapping([
            { account: 'root', uid: 0, operatorId: 'op-root-0001' },
          ]),
        }),
      ),
    ).toBe('account_unverified');
    expect(denial(probe({ account: { username: 'mallory', uid: 1003 } }))).toBe(
      'not_mapped',
    );
    // The name and the numeric ID must both match.
    expect(denial(probe({ account: { username: 'alice', uid: 1002 } }))).toBe(
      'not_mapped',
    );
    expect(denial(probe({ account: { username: 'carol', uid: 1001 } }))).toBe(
      'not_mapped',
    );
  });

  it('denies a mapping that others could have written', () => {
    for (const changes of [
      { uid: 1001 },
      { mode: 0o664 },
      { mode: 0o646 },
      { isFile: () => false },
    ]) {
      const system = probe({
        file: { ...good, isFile: () => true, ...changes },
      });
      expect(denial(system)).toBe('config_untrusted');
      expect(system.read).not.toHaveBeenCalled();
      expect(system.close).toHaveBeenCalledWith(fd);
    }
    expect(denial(probe({ text: new Error('EACCES') }))).toBe(
      'config_untrusted',
    );
  });

  it('denies hostile ancestors before opening even a trusted-looking mapping', () => {
    for (const changes of [
      { uid: 1001 },
      { mode: 0o777 },
      { isDirectory: () => false },
    ]) {
      const system = probe({
        ancestor: { ...directory, ...changes },
      });
      expect(denial(system)).toBe('config_untrusted');
      expect(system.lstat.mock.calls).toEqual([['/'], ['/etc']]);
      expect(system.open).not.toHaveBeenCalled();
    }
    for (const file of [
      path.slice(1),
      `/etc/../${path.slice(1)}`,
      `${path}/`,
    ]) {
      expect(denial(probe(), file)).toBe('config_untrusted');
    }
  });

  it('denies an invalid or ambiguous mapping', () => {
    const invalid: string[] = [
      'not json',
      '{}',
      mapping([]),
      mapping([{ ...alice, extra: true }]),
      mapping([{ ...alice, operatorId: 'short' }]),
      mapping([{ ...alice, uid: 0 }]),
      mapping([alice, { ...bob, uid: alice.uid }]),
      mapping([alice, { ...bob, account: alice.account }]),
      mapping([alice, { ...bob, operatorId: alice.operatorId }]),
    ];
    for (const text of invalid) {
      expect(denial(probe({ text }))).toBe('config_invalid');
    }
  });

  it('never puts the account or the path in the denial', () => {
    try {
      resolveOperator(
        path,
        probe({ account: { username: 'mallory', uid: 1003 } }),
      );
    } catch (error) {
      expect(String(error)).not.toMatch(/mallory|1003|etc/);
    }
  });
});
