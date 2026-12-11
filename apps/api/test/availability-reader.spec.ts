import type { EffectiveBookingPolicy } from '@agendoxa/shared';
import type { AvailabilityAuthority } from '../src/modules/bookings/contracts/availability-reader.js';
import { describe, expect, it } from 'vitest';
import { ReadAvailability } from '../src/modules/bookings/application/use-cases/read-availability.js';
import { memberContext } from './doubles/tenant-context.double.js';
import { RecordingTransactionRunner } from './doubles/transaction-runner.double.js';

const serviceId = '00000000-0000-4000-8000-000000000201';
const resourceId = '00000000-0000-4000-8000-000000000202';
const other = '00000000-0000-4000-8000-000000000203';
const context = memberContext();
const crm = { kind: 'crm', context } as const;
const any = {
  serviceId,
  resource: { mode: 'ANY' },
  from: '2026-12-14',
  to: '2026-12-14',
} as const;
const specific = {
  ...any,
  resource: { mode: 'SPECIFIC', resourceId },
} as const;
const policy = { bookingLeadMinutes: 30 } as EffectiveBookingPolicy;

function setup(
  failure?: 'inactive_service' | 'inactive_resource' | 'incompatible_resource',
) {
  const runner = new RecordingTransactionRunner();
  const reader = new ReadAvailability(
    runner,
    {
      readAvailability(scope, input) {
        runner.use(scope, 'catalog', input.tenantId);
        if (failure === 'inactive_service')
          return Promise.resolve({ kind: 'refused', reason: failure });
        return Promise.resolve({
          kind: 'found',
          price: '7500.00',
          durationMinutes: 30,
          resourceIds: [resourceId, other].filter(
            (id) => input.resourceIds?.includes(id) ?? true,
          ),
        });
      },
    },
    {
      read(scope, tenantId) {
        runner.use(scope, 'timezone', tenantId);
        return Promise.resolve('America/Argentina/Buenos_Aires');
      },
    },
    {
      read(scope, input) {
        runner.use(scope, 'policy', input.tenantId);
        return Promise.resolve(
          failure
            ? { kind: 'selection_rejected', reason: failure }
            : { kind: 'found', policy },
        );
      },
    },
    {
      read(scope, input) {
        runner.use(scope, 'windows', input.tenantId);
        return Promise.resolve({
          kind: 'found',
          windows: [
            {
              startAt: new Date('2026-12-14T12:00:00Z'),
              endAt: new Date('2026-12-14T13:00:00Z'),
            },
          ],
        });
      },
    },
    {
      listActiveOverlaps(scope, input) {
        runner.use(scope, 'claims', input.tenantId);
        return Promise.resolve([]);
      },
    },
    () => new Date('2026-12-14T11:45:00Z'),
  );
  return { reader, runner };
}

describe('AvailabilityReader', () => {
  it('reads all candidates under one guard and uses the policy lead and internal price', async () => {
    const { reader, runner } = setup();
    const result = await reader.findFreeSlots(crm, any);
    if (result.kind !== 'found') throw new Error('Expected slots');
    expect(
      result.items.map((item) => [item.resourceId, item.startAt, item.price]),
    ).toEqual([
      [resourceId, '2026-12-14T12:15:00.000Z', '7500.00'],
      [other, '2026-12-14T12:15:00.000Z', '7500.00'],
      [resourceId, '2026-12-14T12:30:00.000Z', '7500.00'],
      [other, '2026-12-14T12:30:00.000Z', '7500.00'],
    ]);
    expect(runner.events[0]?.type).toBe('lockTenant');
    expect(runner.events.at(-1)?.type).toBe('commit');
    expect(new Set(runner.events.map((event) => event.scope)).size).toBe(1);
  });

  it('accepts 14 dates and refuses 15 before opening a transaction', async () => {
    const { reader, runner } = setup();
    await expect(
      reader.findFreeSlots(crm, { ...any, to: '2026-12-28' }),
    ).resolves.toEqual({ kind: 'refused', reason: 'range_too_large' });
    expect(runner.events).toEqual([]);
    await expect(
      reader.findFreeSlots(crm, { ...any, to: '2026-12-27' }),
    ).resolves.toMatchObject({ kind: 'found' });
  });

  it('refuses a missing ID on a specific selection before taking the guard', async () => {
    const { reader, runner } = setup();
    await expect(
      reader.findFreeSlots(crm, {
        ...specific,
        resource: {
          mode: 'SPECIFIC',
          resourceId: undefined as unknown as string,
        },
      }),
    ).resolves.toEqual({ kind: 'refused', reason: 'invalid_query' });
    expect(runner.events).toEqual([]);
  });

  it.each([
    'inactive_service',
    'inactive_resource',
    'incompatible_resource',
  ] as const)('refuses %s on an explicit selection', async (reason) => {
    await expect(
      setup(reason).reader.findFreeSlots(crm, specific),
    ).resolves.toEqual({ kind: 'refused', reason });
  });

  it.each([
    { kind: 'unknown', tenantId: context.tenantId },
    {
      kind: 'whatsapp',
      tenantId: context.tenantId,
      scope: { kind: 'unknown' },
    },
    {
      kind: 'whatsapp',
      tenantId: context.tenantId,
      scope: { kind: 'RESTRICTED', resourceIds: ['invalid'] },
    },
  ])(
    'refuses invalid authority before opening a transaction',
    async (invalid) => {
      const { reader, runner } = setup();
      await expect(
        reader.findFreeSlots(invalid as unknown as AvailabilityAuthority, any),
      ).resolves.toEqual({ kind: 'refused', reason: 'not_found' });
      expect(runner.events).toEqual([]);
    },
  );

  it('intersects ANY with connection scope and hides explicit out-of-scope IDs', async () => {
    const { reader } = setup();
    const restricted = {
      kind: 'whatsapp',
      tenantId: context.tenantId,
      connectionId: other,
      requesterId: other,
      scope: { kind: 'RESTRICTED', resourceIds: [other] },
    } as const;
    const result = await reader.findFreeSlots(restricted, any);
    if (result.kind !== 'found') throw new Error('Expected slots');
    expect(result.items.map((item) => item.resourceId)).toEqual([other, other]);
    await expect(reader.findFreeSlots(restricted, specific)).resolves.toEqual({
      kind: 'refused',
      reason: 'not_found',
    });
    await expect(
      reader.findFreeSlots(
        { ...restricted, scope: { kind: 'RESTRICTED', resourceIds: [] } },
        any,
      ),
    ).resolves.toEqual({ kind: 'found', serviceId, items: [] });
  });
});
