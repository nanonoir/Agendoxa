// The source here is a double of the unmerged commercial result contract: this
// is not evidence of a commercial integration.

import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryInternalNoticeStore } from '../../modules/notifications/adapters/out/memory/in-memory-internal-notice-store.js';
import { ProjectInternalNotice } from '../../modules/notifications/application/use-cases/project-internal-notice.js';
import type { InternalOperationNotice } from '../../modules/notifications/contracts/internal-operation-notices.js';
import type {
  TransactionRunner,
  TransactionScope,
} from '../../platform/transactions/transaction-runner.js';
import {
  OPERATION_NOTICE_MAX_PAGES,
  OPERATION_NOTICE_PAGE_SIZE,
  OperationNoticeConnector,
} from './operation-notice-connector.js';
import type { PendingOperationNotices } from './pending-operation-notices.port.js';

const tenantId = randomUUID();

const runner: TransactionRunner = {
  runInTenant: (_tenantId, work) => work({} as TransactionScope),
};

const fact = (
  overrides: Partial<InternalOperationNotice> = {},
): InternalOperationNotice => ({
  version: '1.0',
  tenantId,
  operationId: randomUUID(),
  bookingId: randomUUID(),
  operation: 'CREATE',
  confirmedAt: '2026-12-09T13:00:00Z',
  ...overrides,
});

/** Ignores tenants on purpose so a foreign fact can reach the connector. */
class SourceDouble implements PendingOperationNotices {
  readonly limits: number[] = [];
  readonly marked: string[] = [];

  constructor(public pending: InternalOperationNotice[]) {}

  listPending(_scope: TransactionScope, input: { limit: number }) {
    this.limits.push(input.limit);
    return Promise.resolve(this.pending.slice(0, input.limit));
  }

  markProjected(
    _scope: TransactionScope,
    input: { operationIds: readonly string[] },
  ) {
    this.marked.push(...input.operationIds);
    this.pending = this.pending.filter(
      (item) => !input.operationIds.includes(item.operationId),
    );
    return Promise.resolve();
  }
}

const connectorFor = (
  source: PendingOperationNotices | null,
  projector = new ProjectInternalNotice(new InMemoryInternalNoticeStore()),
) => new OperationNoticeConnector(source, projector, runner);

describe('OperationNoticeConnector', () => {
  const warn = vi.fn();

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(warn);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    warn.mockReset();
  });

  it('is a no-op without a source and opens no transaction', async () => {
    const runInTenant = vi.fn();
    const connector = new OperationNoticeConnector(
      null,
      { project: vi.fn() },
      { runInTenant },
    );

    await expect(connector.projectPending(tenantId)).resolves.toEqual({
      projected: 0,
      failed: false,
    });
    expect(runInTenant).not.toHaveBeenCalled();
  });

  it('drains a bounded number of pages per pass', async () => {
    const total = OPERATION_NOTICE_PAGE_SIZE * OPERATION_NOTICE_MAX_PAGES + 1;
    const source = new SourceDouble(
      Array.from({ length: total }, () => fact()),
    );
    const connector = connectorFor(source);

    await expect(connector.projectPending(tenantId)).resolves.toEqual({
      projected: total - 1,
      failed: false,
    });
    expect(source.pending).toHaveLength(1);
  });

  it('neither projects nor acknowledges invalid or foreign facts, and reaches past them', async () => {
    const rejected = [
      fact({ tenantId: randomUUID() }),
      fact({ operation: 'HOLD' as never }),
      ...Array.from({ length: OPERATION_NOTICE_PAGE_SIZE }, () =>
        fact({ bookingId: 'not-a-uuid' }),
      ),
    ];
    const valid = fact();
    const source = new SourceDouble([...rejected, valid]);
    const store = new InMemoryInternalNoticeStore();
    const connector = connectorFor(source, new ProjectInternalNotice(store));

    await expect(connector.projectPending(tenantId)).resolves.toEqual({
      projected: 1,
      failed: true,
    });
    expect(source.marked).toEqual([valid.operationId]);
    expect(source.pending).toEqual(rejected);
    const page = await store.listByTenant({ tenantId, limit: 100 });
    expect(page.items.map((item) => item.operationId)).toEqual([
      valid.operationId,
    ]);
  });

  it('keeps facts pending when publication fails, logs ids only and stops paging', async () => {
    const source = new SourceDouble(
      Array.from({ length: OPERATION_NOTICE_PAGE_SIZE + 1 }, () => fact()),
    );
    const project = vi.fn().mockRejectedValue(new Error('SELECT secret'));
    const connector = new OperationNoticeConnector(source, { project }, runner);

    await expect(connector.projectPending(tenantId)).resolves.toEqual({
      projected: 0,
      failed: true,
    });
    expect(project).toHaveBeenCalledTimes(OPERATION_NOTICE_PAGE_SIZE);
    expect(source.marked).toEqual([]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('never rejects when the source or the transaction fails', async () => {
    const connector = new OperationNoticeConnector(
      new SourceDouble([fact()]),
      { project: vi.fn() },
      { runInTenant: () => Promise.reject(new Error('down')) },
    );

    await expect(connector.projectPending(tenantId)).resolves.toEqual({
      projected: 0,
      failed: true,
    });
  });
});
