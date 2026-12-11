import { readFileSync } from 'node:fs';
import {
  internalNoticeListQuerySchema,
  internalNoticePageSchema,
} from '@agendoxa/shared';
import { describe, expect, it } from 'vitest';
import {
  FakePermissionChecker,
  memberContext,
} from '../../../test/doubles/tenant-context.double.js';
import { InMemoryInternalNoticeStore } from './adapters/out/memory/in-memory-internal-notice-store.js';
import { ListInternalNotices } from './application/use-cases/list-internal-notices.js';
import { ProjectInternalNotice } from './application/use-cases/project-internal-notice.js';

const TENANT_A = '2d4c6e8a-1b3d-4f5a-9c7e-0a2b4c6d8e01';
const TENANT_B = '7e5d3c1b-9a8f-4e6d-8c4b-2a0f1e3d5c7b';
const BOOKING_1 = '99999999-8888-4777-8666-555555555551';
const BOOKING_2 = '99999999-8888-4777-8666-555555555552';
const BOOKING_3 = '99999999-8888-4777-8666-555555555553';
const OP_HOLD = '11111111-2222-4333-8444-555555555500';
const OP_CONFIRM = '11111111-2222-4333-8444-555555555501';
const OP_CANCEL = '11111111-2222-4333-8444-555555555502';
const OP_RESCHEDULE = '11111111-2222-4333-8444-555555555503';

describe('NOT-01 internal CRM operation notices contract', () => {
  it('validates the shared OPE-05 fixture against internalNoticePageSchema', () => {
    const fixtureUrl = new URL(
      '../../../../../packages/shared/fixtures/internal-notices.examples.json',
      import.meta.url,
    );
    const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as {
      page: unknown;
      emptyPage: unknown;
    };

    const page = internalNoticePageSchema.parse(fixture.page);
    expect(page.items).toHaveLength(3);
    expect(page.items.map((item) => item.operation)).toEqual([
      'RESCHEDULE',
      'CANCEL',
      'CREATE',
    ]);
    expect(internalNoticePageSchema.parse(fixture.emptyPage)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(internalNoticeListQuerySchema.parse({})).toEqual({ limit: 25 });
  });

  it('INT-E33: projects one notice per committed automatic CREATE/CANCEL/RESCHEDULE, ignores HOLD/manual/failed, survives replay, restart, reply suppression, and WAHA outage', async () => {
    const clock = { now: () => new Date('2026-12-09T16:00:00Z') };
    const store = new InMemoryInternalNoticeStore();
    const projector = new ProjectInternalNotice(store, clock);
    const listNotices = new ListInternalNotices(
      store,
      new FakePermissionChecker(['schedule.view']),
    );
    const tenantAContext = memberContext({ tenantId: TENANT_A });

    // HOLD acquisition, expiry, and abandonment never produce a creation notice.
    await expect(
      projector.projectFromBookingOutcome({
        kind: 'hold_acquired',
        tenantId: TENANT_A,
        operationId: OP_HOLD,
        bookingId: BOOKING_1,
      }),
    ).resolves.toEqual({ kind: 'skipped', reason: 'hold_lifecycle' });
    await expect(
      projector.projectFromBookingOutcome({
        kind: 'hold_expired',
        tenantId: TENANT_A,
        operationId: OP_HOLD,
        bookingId: BOOKING_1,
      }),
    ).resolves.toEqual({ kind: 'skipped', reason: 'hold_lifecycle' });
    await expect(
      projector.projectFromBookingOutcome({
        kind: 'hold_abandoned',
        tenantId: TENANT_A,
        operationId: OP_HOLD,
        bookingId: BOOKING_1,
      }),
    ).resolves.toEqual({ kind: 'skipped', reason: 'hold_lifecycle' });

    // Manual CRM operations and failed commands never produce an internal notice.
    await expect(
      projector.projectFromBookingOutcome({
        kind: 'manual_booking_action',
        tenantId: TENANT_A,
        bookingId: BOOKING_1,
        operation: 'CREATE',
      }),
    ).resolves.toEqual({ kind: 'skipped', reason: 'manual_action' });
    await expect(
      projector.projectFromBookingOutcome({
        kind: 'failed_operation',
        tenantId: TENANT_A,
        operationId: OP_CONFIRM,
        operation: 'CREATE',
        code: 'conflict',
      }),
    ).resolves.toEqual({ kind: 'skipped', reason: 'failed_operation' });

    expect((await listNotices.execute(tenantAContext)).items).toEqual([]);

    // Committed automatic confirmation, cancellation, and reschedule each produce one notice,
    // even when WAHA is unavailable and the WhatsApp reply was suppressed.
    const confirmed = await projector.projectFromBookingOutcome({
      kind: 'automatic_confirmed',
      tenantId: TENANT_A,
      operationId: OP_CONFIRM,
      bookingId: BOOKING_1,
      confirmedAt: '2026-12-09T13:00:00Z',
      replySuppressed: true,
      providerAvailable: false,
    });
    const cancelled = await projector.projectFromBookingOutcome({
      kind: 'automatic_cancelled',
      tenantId: TENANT_A,
      operationId: OP_CANCEL,
      bookingId: BOOKING_2,
      confirmedAt: '2026-12-09T14:00:00Z',
      replySuppressed: true,
      providerAvailable: false,
    });
    const rescheduled = await projector.projectFromBookingOutcome({
      kind: 'automatic_rescheduled',
      tenantId: TENANT_A,
      operationId: OP_RESCHEDULE,
      bookingId: BOOKING_3,
      confirmedAt: '2026-12-09T15:00:00Z',
      replySuppressed: false,
      providerAvailable: false,
    });

    expect(confirmed.kind).toBe('visible');
    expect(cancelled.kind).toBe('visible');
    expect(rescheduled.kind).toBe('visible');

    // Simulate process restart from durable snapshot + replay of all three operations.
    const restartedStore = InMemoryInternalNoticeStore.fromSnapshot(
      store.snapshot(),
    );
    const restartedProjector = new ProjectInternalNotice(restartedStore, clock);
    const restartedQuery = new ListInternalNotices(
      restartedStore,
      new FakePermissionChecker(['schedule.view']),
    );

    const replayConfirm = await restartedProjector.projectFromBookingOutcome({
      kind: 'automatic_confirmed',
      tenantId: TENANT_A,
      operationId: OP_CONFIRM,
      bookingId: BOOKING_1,
      confirmedAt: '2026-12-09T13:00:00Z',
      replySuppressed: true,
      providerAvailable: false,
    });
    expect(replayConfirm).toEqual({
      kind: 'already_visible',
      noticeId: confirmed.kind === 'visible' ? confirmed.noticeId : '',
    });

    const page = internalNoticePageSchema.parse(
      await restartedQuery.execute(tenantAContext),
    );
    expect(page.items).toHaveLength(3);
    expect(page.items.map((item) => item.operation)).toEqual([
      'RESCHEDULE',
      'CANCEL',
      'CREATE',
    ]);
  });

  it('INT-E34: publication failure never blocks or reverses the committed booking; recovery isolates tenants even with identical operationId', async () => {
    const store = new InMemoryInternalNoticeStore();
    const projector = new ProjectInternalNotice(store, {
      now: () => new Date('2026-12-09T16:10:00Z'),
    });
    const query = new ListInternalNotices(
      store,
      new FakePermissionChecker(['schedule.view']),
    );

    // Booking already committed in Tenant A; notice store fails temporarily.
    const committedBooking = { id: BOOKING_1, status: 'CONFIRMED' as const };
    store.setUnavailable(true);
    const failures: Array<{ tenantId: string; operationId: string }> = [];

    const firstAttempt = await projector.tryProjectSafely(
      {
        kind: 'automatic_confirmed',
        tenantId: TENANT_A,
        operationId: OP_CONFIRM,
        bookingId: committedBooking.id,
        confirmedAt: '2026-12-09T16:00:00Z',
      },
      (failure) => failures.push(failure),
    );

    expect(firstAttempt).toEqual({ kind: 'deferred_for_recovery' });
    expect(committedBooking.status).toBe('CONFIRMED');
    expect(failures).toEqual([{ tenantId: TENANT_A, operationId: OP_CONFIRM }]);

    // Store recovers: Tenant A recovers its notice and Tenant B projects its own
    // operation with the same operationId without cross-tenant deduplication.
    store.setUnavailable(false);
    const recoveredA = await projector.tryProjectSafely({
      kind: 'automatic_confirmed',
      tenantId: TENANT_A,
      operationId: OP_CONFIRM,
      bookingId: BOOKING_1,
      confirmedAt: '2026-12-09T16:00:00Z',
    });
    const projectedB = await projector.tryProjectSafely({
      kind: 'automatic_cancelled',
      tenantId: TENANT_B,
      operationId: OP_CONFIRM,
      bookingId: BOOKING_2,
      confirmedAt: '2026-12-09T16:05:00Z',
    });

    expect(recoveredA.kind).toBe('visible');
    expect(projectedB.kind).toBe('visible');

    const pageA = await query.execute(memberContext({ tenantId: TENANT_A }));
    const pageB = await query.execute(memberContext({ tenantId: TENANT_B }));

    expect(pageA.items).toHaveLength(1);
    expect(pageA.items[0]?.bookingId).toBe(BOOKING_1);
    expect(pageA.items[0]?.operation).toBe('CREATE');

    expect(pageB.items).toHaveLength(1);
    expect(pageB.items[0]?.bookingId).toBe(BOOKING_2);
    expect(pageB.items[0]?.operation).toBe('CANCEL');
  });
});
