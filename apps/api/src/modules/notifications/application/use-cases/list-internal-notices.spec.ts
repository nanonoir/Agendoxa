import { describe, expect, it } from 'vitest';
import { PermissionDeniedError } from '../../../../platform/context/tenant-context.js';
import {
  FakePermissionChecker,
  memberContext,
} from '../../../../../test/doubles/tenant-context.double.js';
import { InMemoryInternalNoticeStore } from '../../adapters/out/memory/in-memory-internal-notice-store.js';
import { InvalidNoticeCursorError } from '../ports/internal-notice-store.js';
import { ListInternalNotices } from './list-internal-notices.js';
import { ProjectInternalNotice } from './project-internal-notice.js';

const TENANT_A = '2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01';
const TENANT_B = '7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b';
const BOOKING_1 = '99999999-8888-4777-8666-555555555551';
const BOOKING_2 = '99999999-8888-4777-8666-555555555552';

describe('ListInternalNotices', () => {
  it('requires schedule.view permission before reading the store', async () => {
    const store = new InMemoryInternalNoticeStore();
    const checker = new FakePermissionChecker([]);
    const useCase = new ListInternalNotices(store, checker);

    await expect(
      useCase.execute(memberContext({ tenantId: TENANT_A })),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('paginates deterministically, filters by operation/bookingId, and rejects mismatched cursors', async () => {
    const store = new InMemoryInternalNoticeStore();
    const projector = new ProjectInternalNotice(store, {
      now: () => new Date('2026-12-09T17:00:00Z'),
    });

    await projector.project({
      version: '1.0',
      tenantId: TENANT_A,
      operationId: '11111111-2222-4333-8444-555555555511',
      bookingId: BOOKING_1,
      operation: 'CREATE',
      confirmedAt: '2026-12-09T12:00:00Z',
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_A,
      operationId: '11111111-2222-4333-8444-555555555512',
      bookingId: BOOKING_1,
      operation: 'RESCHEDULE',
      confirmedAt: '2026-12-09T13:00:00Z',
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_A,
      operationId: '11111111-2222-4333-8444-555555555513',
      bookingId: BOOKING_2,
      operation: 'CANCEL',
      confirmedAt: '2026-12-09T14:00:00Z',
    });
    await projector.project({
      version: '1.0',
      tenantId: TENANT_B,
      operationId: '11111111-2222-4333-8444-555555555514',
      bookingId: BOOKING_1,
      operation: 'CREATE',
      confirmedAt: '2026-12-09T15:00:00Z',
    });

    const useCase = new ListInternalNotices(
      store,
      new FakePermissionChecker(['schedule.view']),
    );
    const contextA = memberContext({ tenantId: TENANT_A });

    const page1 = await useCase.execute(contextA, { limit: 2 });
    expect(page1.items.map((item) => item.operation)).toEqual([
      'CANCEL',
      'RESCHEDULE',
    ]);
    expect(page1.nextCursor).not.toBeNull();
    // Never leaks tenantId or provider/phone fields.
    expect(Object.keys(page1.items[0]!).sort()).toEqual([
      'bookingId',
      'confirmedAt',
      'id',
      'operation',
      'operationId',
      'recordedAt',
    ]);

    const page2 = await useCase.execute(contextA, {
      limit: 2,
      cursor: page1.nextCursor!,
    });
    expect(page2.items.map((item) => item.operation)).toEqual(['CREATE']);
    expect(page2.nextCursor).toBeNull();

    // Filtering by bookingId and operation.
    const filtered = await useCase.execute(contextA, {
      bookingId: BOOKING_1,
      operation: 'RESCHEDULE',
    });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]?.operation).toBe('RESCHEDULE');

    // Reusing a cursor with different filters fails cleanly.
    await expect(
      useCase.execute(contextA, {
        operation: 'CREATE',
        cursor: page1.nextCursor!,
      }),
    ).rejects.toBeInstanceOf(InvalidNoticeCursorError);
  });
});
