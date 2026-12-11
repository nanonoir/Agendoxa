import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  type Stats,
} from 'node:fs';
import { userInfo } from 'node:os';
import { posix } from 'node:path';
import { z } from 'zod';
import {
  type OperatorIdentity,
  verifiedOperator,
} from '../../../../../platform/audit/audit-event.js';

/** Fixed reasons only: nothing about the account, the file or the host. */
export type OperatorDenial =
  | 'unsupported_platform'
  | 'account_unverified'
  | 'config_untrusted'
  | 'config_invalid'
  | 'not_mapped';

export class OperatorDeniedError extends Error {
  constructor(readonly denial: OperatorDenial) {
    super(`Operator access denied: ${denial}`);
    this.name = 'OperatorDeniedError';
  }
}

type FileOwnership = Pick<Stats, 'uid' | 'mode'>;

/** The system facts the decision rests on; injected so tests need no host. */
export interface SystemProbe {
  platform: NodeJS.Platform;
  /** The account the kernel runs this process as, or null if not coherent. */
  account(): { username: string; uid: number } | null;
  lstat(path: string): FileOwnership & Pick<Stats, 'isDirectory'>;
  open(path: string): number;
  fstat(fd: number): FileOwnership & Pick<Stats, 'isFile'>;
  read(fd: number): string;
  close(fd: number): void;
}

export const systemProbe: SystemProbe = {
  platform: process.platform,
  account() {
    // Effective account from the passwd database, never `USER` or an argument.
    const { username, uid } = userInfo({ encoding: 'utf8' });
    const real = process.getuid?.();
    return real === undefined || real !== uid || process.geteuid?.() !== uid
      ? null
      : { username, uid };
  },
  lstat: lstatSync,
  open(path) {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
    if (!O_NOFOLLOW || !O_NONBLOCK)
      throw new OperatorDeniedError('config_untrusted');
    return openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  },
  fstat: fstatSync,
  read: (fd) => readFileSync(fd, 'utf8'),
  close: closeSync,
};

const mapping = z.strictObject({
  operators: z
    .array(
      z.strictObject({
        account: z.string().min(1).max(64),
        uid: z.int().min(1),
        operatorId: z.string(),
      }),
    )
    .min(1)
    .max(64),
});

/** Root-owned and writable by nobody else: only an administrator edits it. */
function trusted({ uid, mode }: FileOwnership) {
  return uid === 0 && (mode & 0o022) === 0;
}

function trustedDirectory(probe: SystemProbe, path: string): boolean {
  // Check root first: each trusted parent protects the next name from renames.
  if (path !== '/' && !trustedDirectory(probe, posix.dirname(path)))
    return false;
  const stat = probe.lstat(path);
  return stat.isDirectory() && trusted(stat);
}

/**
 * Maps the real operating-system account to a stable, verified operator ID.
 * The principal is read from the kernel, never from arguments, the
 * environment or a prompt. Trust the complete directory chain, then validate
 * and read the same opened file. Root and unmapped accounts are denied.
 */
export function resolveOperator(
  configPath: string,
  probe: SystemProbe = systemProbe,
): OperatorIdentity {
  if (probe.platform === 'win32')
    throw new OperatorDeniedError('unsupported_platform');
  let account: ReturnType<SystemProbe['account']>;
  try {
    account = probe.account();
  } catch {
    account = null;
  }
  if (!account || account.uid === 0) {
    throw new OperatorDeniedError('account_unverified');
  }
  let text: string;
  try {
    if (
      !posix.isAbsolute(configPath) ||
      posix.normalize(configPath) !== configPath ||
      configPath.endsWith('/') ||
      !trustedDirectory(probe, posix.dirname(configPath))
    ) {
      throw new OperatorDeniedError('config_untrusted');
    }
    const fd = probe.open(configPath);
    try {
      const stat = probe.fstat(fd);
      if (!stat.isFile() || !trusted(stat))
        throw new OperatorDeniedError('config_untrusted');
      text = probe.read(fd);
    } finally {
      probe.close(fd);
    }
  } catch {
    throw new OperatorDeniedError('config_untrusted');
  }
  let operators: z.infer<typeof mapping>['operators'];
  try {
    operators = mapping.parse(JSON.parse(text)).operators;
    for (const key of ['account', 'uid', 'operatorId'] as const) {
      if (
        new Set(operators.map((entry) => entry[key])).size !== operators.length
      ) {
        throw new Error('duplicate');
      }
    }
    for (const { operatorId } of operators) verifiedOperator(operatorId);
  } catch {
    throw new OperatorDeniedError('config_invalid');
  }
  const entry = operators.find(
    ({ uid, account: name }) =>
      uid === account.uid && name === account.username,
  );
  if (!entry) throw new OperatorDeniedError('not_mapped');
  return verifiedOperator(entry.operatorId);
}
