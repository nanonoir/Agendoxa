// BEF-05 (#44): each backend lane can start against the BEF-04 contracts and
// doubles without the other lane's implementation. The consumers below are
// shaped like the first use cases of #31 and #30; they are not product code.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PermissionDeniedError,
  type PermissionChecker,
  type TenantContext,
} from '../../src/platform/context/tenant-context.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../src/platform/transactions/transaction-runner.js';
import {
  FakePermissionChecker,
  memberContext,
} from './tenant-context.double.js';
import { RecordingTransactionRunner } from './transaction-runner.double.js';

/** A participant's persistence port, as #31 or #30 would declare one. */
interface ScopedWrites {
  write(scope: TransactionScope, tenantId: string, record: string): void;
}

function recordingWrites(runner: RecordingTransactionRunner, label: string) {
  const written: { tenantId: string; record: string }[] = [];
  const port: ScopedWrites = {
    write: (scope, tenantId, record) => {
      runner.use(scope, label);
      written.push({ tenantId, record });
    },
  };
  return { port, written };
}

// Operational lane (#31): checks a permission, then writes through two
// participants in one tenant-guarded transaction, attributing the member.
async function operationalCommand(
  deps: {
    permissions: PermissionChecker;
    runner: TransactionRunner;
    catalog: ScopedWrites;
    bookings: ScopedWrites;
  },
  context: TenantContext,
): Promise<void> {
  await deps.permissions.require(context, 'bookings.create');
  await deps.runner.runInTenant(context.tenantId, (scope) => {
    deps.catalog.write(scope, context.tenantId, 'compatibility rechecked');
    deps.bookings.write(
      scope,
      context.tenantId,
      `booking by ${context.actor.membershipId}`,
    );
    return Promise.resolve();
  });
}

// Platform lane (#30): changes memberships under the tenant guard. It needs
// only the runner; it never loads catalog or bookings code.
async function platformCommand(
  deps: { runner: TransactionRunner; memberships: ScopedWrites },
  tenantId: string,
): Promise<void> {
  await deps.runner.runInTenant(tenantId, (scope) => {
    deps.memberships.write(scope, tenantId, 'membership deactivated');
    deps.memberships.write(scope, tenantId, 'replacement Admin kept');
    return Promise.resolve();
  });
}

describe('operational lane (#31) without the identity implementation', () => {
  const context = memberContext({
    tenantId: 'tenant-a',
    membershipId: 'membership-a',
  });

  it('uses the context, the permission check and the runner double', async () => {
    const runner = new RecordingTransactionRunner();
    const permissions = new FakePermissionChecker(['bookings.create']);
    const catalog = recordingWrites(runner, 'catalog');
    const bookings = recordingWrites(runner, 'bookings');

    await operationalCommand(
      { permissions, runner, catalog: catalog.port, bookings: bookings.port },
      context,
    );

    expect(permissions.checks).toEqual([
      expect.objectContaining({ tenantId: 'tenant-a', allowed: true }),
    ]);
    expect(
      runner.events.map((event) =>
        event.type === 'use' ? event.label : event.type,
      ),
    ).toEqual(['lockTenant', 'catalog', 'bookings', 'commit']);
    expect(runner.events[0]).toMatchObject({ tenantId: 'tenant-a' });
    expect(bookings.written).toEqual([
      { tenantId: 'tenant-a', record: 'booking by membership-a' },
    ]);
  });

  it('opens no transaction when the permission is denied', async () => {
    const runner = new RecordingTransactionRunner();
    const permissions = new FakePermissionChecker([]);
    const catalog = recordingWrites(runner, 'catalog');
    const bookings = recordingWrites(runner, 'bookings');

    await expect(
      operationalCommand(
        { permissions, runner, catalog: catalog.port, bookings: bookings.port },
        context,
      ),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(runner.events).toEqual([]);
  });
});

describe('platform lane (#30) without catalog or bookings', () => {
  it('uses the runner double with its own participant', async () => {
    const runner = new RecordingTransactionRunner();
    const memberships = recordingWrites(runner, 'memberships');

    await platformCommand(
      { runner, memberships: memberships.port },
      'tenant-b',
    );

    expect(runner.events.map((event) => event.type)).toEqual([
      'lockTenant',
      'use',
      'use',
      'commit',
    ]);
    expect(runner.events[0]).toMatchObject({ tenantId: 'tenant-b' });
    expect(memberships.written.map((write) => write.tenantId)).toEqual([
      'tenant-b',
      'tenant-b',
    ]);
  });
});

describe('what each lane loads', () => {
  // Both lanes import only these files. None reaches a business module, Nest,
  // Drizzle or the database package, so neither lane loads the other one.
  const files = [
    '../../src/platform/context/tenant-context.ts',
    '../../src/platform/transactions/transaction-runner.ts',
    './tenant-context.double.ts',
    './transaction-runner.double.ts',
  ];

  it.each(files)('%s imports only platform contracts or Node', (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(
      ([, specifier]) => specifier,
    );

    for (const specifier of specifiers) {
      expect(specifier).toMatch(
        /^(node:|\.\/[\w.-]+\.js$|\.\.\/transactions\/[\w.-]+\.js$|\.\.\/\.\.\/src\/platform\/(context|transactions)\/)/,
      );
    }
  });
});
