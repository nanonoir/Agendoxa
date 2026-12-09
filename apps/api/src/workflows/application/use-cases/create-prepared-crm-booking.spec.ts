import { describe, expect, it, vi } from 'vitest';
import {
  FakePermissionChecker,
  memberContext,
} from '../../../../test/doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from '../../../../test/doubles/transaction-runner.double.js';
import type { BookingCreationRepository } from '../../../modules/bookings/application/ports/booking-creation-repository.js';
import { CreateCrmBookingOccupancy } from '../../../modules/bookings/application/use-cases/create-crm-booking-occupancy.js';
import type { PreparedNoDepositCrmBooking } from '../../../modules/bookings/contracts/crm-booking-occupancy.js';
import type {
  ServiceResourceSelectionFacts,
  ServiceResourceSelectionReader,
} from '../../../modules/catalog/application/ports/service-resource-selection-reader.js';
import { CheckServiceResourceCompatibility } from '../../../modules/catalog/application/use-cases/check-service-resource-compatibility.js';
import type { EffectiveResourceWindowsReader } from '../../../modules/catalog/contracts/effective-resource-windows-reader.js';
import { PermissionDeniedError } from '../../../platform/context/tenant-context.js';
import type { TransactionScope } from '../../../platform/transactions/transaction-runner.js';
import { CreatePreparedCrmBooking } from './create-prepared-crm-booking.js';

const context = memberContext({
  tenantId: 'tenant-a',
  membershipId: 'membership-a',
});
const input: PreparedNoDepositCrmBooking = {
  customerId: 'customer-a',
  serviceId: 'haircut',
  resourceId: 'chair-a',
  startAt: new Date('2026-12-10T18:00:00Z'),
  endAt: new Date('2026-12-10T18:30:00Z'),
  agreedPrice: '7500.00',
  noticeSnapshot: 600,
  collectionModeSnapshot: 'ALL_PROFESSIONAL',
};
const now = new Date('2026-12-10T17:30:00Z');
const preparedEndAt = new Date('2026-12-10T18:45:00Z');
const preparation = {
  booking: input,
  depositRequired: false,
  serviceDurationMinutes: 45,
  customerRestriction: 'NONE' as 'NONE' | 'BLOCKED' | 'FULL_PREPAYMENT',
  acknowledgeBlockedCustomer: false,
  bookingLeadMinutes: 30,
  futureBookingLimit: null as number | null,
};

const compatible: ServiceResourceSelectionFacts = {
  serviceActive: true,
  resourceActive: true,
  linked: true,
};

function setup(facts = compatible, granted = ['bookings.create']) {
  const runner = new RecordingTransactionRunner();
  const permissions = new FakePermissionChecker(granted);
  const prepare = vi.fn((scope: TransactionScope) => {
    runner.use(scope, 'prepare');
    return Promise.resolve(preparation);
  });
  const read = vi.fn<ServiceResourceSelectionReader['read']>((scope) => {
    runner.use(scope, 'catalog');
    return Promise.resolve(facts);
  });
  const readWindows = vi.fn<EffectiveResourceWindowsReader['read']>(
    (scope, { tenantId }) => {
      runner.use(scope, 'windows', tenantId);
      return Promise.resolve({
        kind: 'found',
        windows: [{ startAt: input.startAt, endAt: preparedEndAt }],
      });
    },
  );
  const insertConfirmedCrmBooking = vi.fn<
    BookingCreationRepository['insertConfirmedCrmBooking']
  >((scope) => {
    runner.use(scope, 'booking');
    return Promise.resolve('booking-a');
  });
  const insertBookingClaim = vi.fn<
    BookingCreationRepository['insertBookingClaim']
  >((scope) => {
    runner.use(scope, 'claim');
    return Promise.resolve();
  });
  const appendBookingCreated = vi.fn<
    BookingCreationRepository['appendBookingCreated']
  >((scope) => {
    runner.use(scope, 'event');
    return Promise.resolve();
  });
  const countFutureBookings = vi.fn((scope: TransactionScope) => {
    runner.use(scope, 'future bookings');
    return Promise.resolve(0);
  });
  const occupancy = new CreateCrmBookingOccupancy(
    new CheckServiceResourceCompatibility({ read }),
    { read: readWindows },
    {
      insertConfirmedCrmBooking,
      insertBookingClaim,
      appendBookingCreated,
      countFutureBookings,
    },
  );
  const useCase = new CreatePreparedCrmBooking(
    permissions,
    runner,
    occupancy,
    () => now,
  );

  return {
    runner,
    permissions,
    prepare,
    countFutureBookings,
    read,
    readWindows,
    insertConfirmedCrmBooking,
    insertBookingClaim,
    appendBookingCreated,
    execute: () => useCase.execute(context, prepare),
  };
}

describe('CreatePreparedCrmBooking', () => {
  it('checks compatibility and reads the final interval before writing on the same scope', async () => {
    const {
      runner,
      permissions,
      prepare,
      read,
      readWindows,
      insertConfirmedCrmBooking,
      insertBookingClaim,
      appendBookingCreated,
      execute,
    } = setup();

    await expect(execute()).resolves.toBe('booking-a');

    const scope = runner.events[0].scope;
    expect(permissions.checks).toEqual([
      {
        tenantId: 'tenant-a',
        membershipId: 'membership-a',
        permission: 'bookings.create',
        allowed: true,
      },
    ]);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(scope, context);
    expect(read).toHaveBeenCalledExactlyOnceWith(scope, {
      tenantId: 'tenant-a',
      serviceId: input.serviceId,
      resourceId: input.resourceId,
    });
    expect(readWindows).toHaveBeenCalledExactlyOnceWith(scope, {
      tenantId: context.tenantId,
      resourceId: input.resourceId,
      from: input.startAt,
      to: preparedEndAt,
    });
    expect(insertConfirmedCrmBooking).toHaveBeenCalledExactlyOnceWith(scope, {
      tenantId: 'tenant-a',
      customerId: input.customerId,
      serviceId: input.serviceId,
      agreedPrice: input.agreedPrice,
      noticeSnapshot: input.noticeSnapshot,
      collectionModeSnapshot: input.collectionModeSnapshot,
      blockedException: false,
      createdByMembershipId: 'membership-a',
    });
    expect(insertBookingClaim).toHaveBeenCalledExactlyOnceWith(scope, {
      tenantId: 'tenant-a',
      bookingId: 'booking-a',
      resourceId: input.resourceId,
      startAt: input.startAt,
      endAt: preparedEndAt,
    });
    expect(appendBookingCreated).toHaveBeenCalledExactlyOnceWith(scope, {
      tenantId: 'tenant-a',
      bookingId: 'booking-a',
      actorMembershipId: 'membership-a',
    });
    expect(runner.events).toEqual([
      { type: 'lockTenant', tenantId: 'tenant-a', scope },
      { type: 'use', label: 'prepare', scope },
      { type: 'use', label: 'catalog', scope },
      { type: 'use', label: 'windows', scope },
      { type: 'use', label: 'booking', scope },
      { type: 'use', label: 'claim', scope },
      { type: 'use', label: 'event', scope },
      { type: 'commit', scope },
    ]);
  });

  it('denies a member lacking bookings.create before opening a transaction', async () => {
    const {
      runner,
      prepare,
      read,
      readWindows,
      insertConfirmedCrmBooking,
      execute,
    } = setup(compatible, ['catalog.manage']);

    await expect(execute()).rejects.toBeInstanceOf(PermissionDeniedError);
    expect(runner.events).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(readWindows).not.toHaveBeenCalled();
    expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
  });

  it('refuses an effective deposit requirement before any booking write', async () => {
    const { runner, prepare, insertConfirmedCrmBooking, execute } = setup();
    prepare.mockResolvedValueOnce({ ...preparation, depositRequired: true });

    await expect(execute()).rejects.toMatchObject({
      reason: 'deposit_required',
    });
    expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
    expect(runner.events.at(-1)?.type).toBe('rollback');
  });

  it.each([
    {
      reason: 'customer_blocked_requires_acknowledgement',
      facts: { customerRestriction: 'BLOCKED' },
    },
    {
      reason: 'deposit_required',
      facts: { customerRestriction: 'FULL_PREPAYMENT' },
    },
    {
      reason: 'slot_in_past',
      facts: { booking: { ...input, startAt: new Date(now.getTime() - 1) } },
    },
    { reason: 'booking_lead_not_met', facts: { bookingLeadMinutes: 31 } },
    {
      reason: 'outside_open_hours',
      facts: { serviceDurationMinutes: 0 },
    },
  ] satisfies { reason: string; facts: Partial<typeof preparation> }[])(
    'rejects $reason without writing booking, claim or event',
    async ({ reason, facts }) => {
      const {
        prepare,
        insertConfirmedCrmBooking,
        insertBookingClaim,
        appendBookingCreated,
        execute,
      } = setup();
      prepare.mockResolvedValueOnce({ ...preparation, ...facts });
      await expect(execute()).rejects.toMatchObject({ reason });
      expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
      expect(insertBookingClaim).not.toHaveBeenCalled();
      expect(appendBookingCreated).not.toHaveBeenCalled();
    },
  );

  it('records the blocked-customer exception and attendee for an acknowledged CRM booking', async () => {
    const { prepare, insertConfirmedCrmBooking, execute } = setup();
    prepare.mockResolvedValueOnce({
      ...preparation,
      customerRestriction: 'BLOCKED',
      acknowledgeBlockedCustomer: true,
      booking: {
        ...input,
        attendeeName: 'A guest',
        attendeePhone: '+5491100000000',
      },
    });
    await expect(execute()).resolves.toBe('booking-a');
    expect(insertConfirmedCrmBooking.mock.calls[0][1]).toMatchObject({
      blockedException: true,
      customerId: input.customerId,
      attendeeName: 'A guest',
      attendeePhone: '+5491100000000',
    });
  });

  it('checks the requester cap in the transaction and stops before writing at the limit', async () => {
    const {
      runner,
      prepare,
      countFutureBookings,
      insertConfirmedCrmBooking,
      execute,
    } = setup();
    prepare.mockResolvedValueOnce({ ...preparation, futureBookingLimit: 2 });
    countFutureBookings.mockResolvedValueOnce(2);

    await expect(execute()).rejects.toMatchObject({
      reason: 'future_booking_limit_reached',
    });
    expect(countFutureBookings).toHaveBeenCalledExactlyOnceWith(
      runner.events[0].scope,
      { tenantId: context.tenantId, customerId: input.customerId, now },
    );
    expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
  });

  it('keeps the selection error when the windows reader reports a missing resource', async () => {
    const { readWindows, insertConfirmedCrmBooking, execute } = setup();
    readWindows.mockResolvedValueOnce({ kind: 'not_found' });
    await expect(execute()).rejects.toMatchObject({
      name: 'BookingSelectionError',
      reason: 'not_found',
    });
    expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
  });

  it('rejects a slot crossing the gap between two open windows', async () => {
    const { readWindows, insertConfirmedCrmBooking, execute } = setup();
    readWindows.mockResolvedValueOnce({
      kind: 'found',
      windows: [
        { startAt: input.startAt, endAt: input.endAt },
        {
          startAt: new Date('2026-12-10T18:31:00Z'),
          endAt: new Date('2026-12-10T19:00:00Z'),
        },
      ],
    });
    await expect(execute()).rejects.toMatchObject({
      reason: 'outside_open_hours',
    });
    expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
  });

  it('accepts continuous coverage across an opening touching regular hours', async () => {
    const { readWindows, execute } = setup();
    readWindows.mockResolvedValueOnce({
      kind: 'found',
      windows: [
        { startAt: input.endAt, endAt: new Date('2026-12-10T19:00:00Z') },
        { startAt: input.startAt, endAt: input.endAt },
      ],
    });

    await expect(execute()).resolves.toBe('booking-a');
  });

  it.each([
    {
      reason: 'incompatible_resource',
      facts: { ...compatible, linked: false },
    },
    {
      reason: 'not_found',
      facts: { ...compatible, resourceActive: null, linked: false },
    },
    {
      reason: 'not_found',
      facts: { ...compatible, serviceActive: null, linked: false },
    },
    {
      reason: 'inactive_service',
      facts: { ...compatible, serviceActive: false },
    },
    {
      reason: 'inactive_resource',
      facts: { ...compatible, resourceActive: false },
    },
  ])(
    'rejects $reason before attempting any booking write ($facts)',
    async ({ reason, facts }) => {
      const {
        runner,
        readWindows,
        insertConfirmedCrmBooking,
        insertBookingClaim,
        appendBookingCreated,
        execute,
      } = setup(facts);

      await expect(execute()).rejects.toMatchObject({ reason });
      expect(readWindows).not.toHaveBeenCalled();
      expect(insertConfirmedCrmBooking).not.toHaveBeenCalled();
      expect(insertBookingClaim).not.toHaveBeenCalled();
      expect(appendBookingCreated).not.toHaveBeenCalled();
      expect(runner.events.map(({ type }) => type)).toEqual([
        'lockTenant',
        'use',
        'use',
        'rollback',
      ]);
    },
  );

  it('propagates a claim failure to the transaction initiator before adding a creation event', async () => {
    const { runner, insertBookingClaim, appendBookingCreated, execute } =
      setup();
    const conflict = new Error('The slot is already occupied');
    insertBookingClaim.mockRejectedValueOnce(conflict);

    await expect(execute()).rejects.toBe(conflict);
    expect(appendBookingCreated).not.toHaveBeenCalled();
    expect(runner.events.at(-1)?.type).toBe('rollback');
  });
});
