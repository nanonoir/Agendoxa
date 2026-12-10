import { describe, expect, it } from 'vitest';
import {
  calculateEffectiveResourceWindows,
  type EffectiveResourceWindowsSchedule,
} from './effective-resource-windows.js';
import { localDateRangeToUtc } from './timezone.js';

const buenosAires = 'America/Argentina/Buenos_Aires';
const santiago = 'America/Santiago';
const schedule: EffectiveResourceWindowsSchedule = {
  tenantRules: [],
  resourceRules: null,
  tenantExceptions: [],
  resourceExceptions: [],
};

function window(startAt: string, endAt: string) {
  return { startAt: new Date(startAt), endAt: new Date(endAt) };
}

function preview(
  timeZone: string,
  from: string,
  to: string,
  overrides: Partial<EffectiveResourceWindowsSchedule>,
) {
  return calculateEffectiveResourceWindows({
    ...schedule,
    ...overrides,
    ...localDateRangeToUtc(timeZone, from, to),
    timeZone,
  });
}

describe('calculateEffectiveResourceWindows', () => {
  const firstSaturday = '2026-04-04';
  const firstSunday = '2026-04-05';
  const saturdayRules = [{ weekday: 6, startTime: '09:00', endTime: '12:00' }];
  const tenantOpening = {
    kind: 'OPENING',
    ...window('2026-04-04T15:00:00Z', '2026-04-04T18:00:00Z'),
  } as const;
  const tenantBlock = {
    kind: 'BLOCK',
    ...window('2026-04-04T13:00:00Z', '2026-04-04T14:00:00Z'),
  } as const;
  const resourceOpening = {
    kind: 'OPENING',
    ...window('2026-04-04T14:30:00Z', '2026-04-04T16:30:00Z'),
  } as const;
  const resourceBlock = {
    kind: 'BLOCK',
    ...window('2026-04-04T16:00:00Z', '2026-04-04T17:00:00Z'),
  } as const;

  it('inherits tenant rules, openings and blocks as one calendar', () => {
    expect(
      preview(buenosAires, firstSaturday, firstSunday, {
        tenantRules: saturdayRules,
        tenantExceptions: [tenantOpening, tenantBlock],
        resourceExceptions: [resourceBlock, resourceOpening],
      }),
    ).toEqual([
      window('2026-04-04T12:00:00Z', '2026-04-04T13:00:00Z'),
      window('2026-04-04T14:00:00Z', '2026-04-04T18:00:00Z'),
    ]);
  });

  it('uses a whole custom calendar while applying tenant blocks to resource openings and rules', () => {
    expect(
      preview(buenosAires, firstSaturday, firstSunday, {
        tenantRules: [
          ...saturdayRules,
          { weekday: 0, startTime: '09:00', endTime: '12:00' },
        ],
        resourceRules: [{ weekday: 6, startTime: '09:30', endTime: '11:30' }],
        tenantExceptions: [tenantOpening, tenantBlock],
        resourceExceptions: [resourceBlock, resourceOpening],
      }),
    ).toEqual([
      window('2026-04-04T12:30:00Z', '2026-04-04T13:00:00Z'),
      window('2026-04-04T14:00:00Z', '2026-04-04T16:00:00Z'),
    ]);
  });

  it('keeps a resource with an empty custom calendar closed', () => {
    expect(
      preview(buenosAires, firstSaturday, firstSaturday, {
        tenantRules: saturdayRules,
        tenantExceptions: [tenantOpening],
        resourceRules: [],
      }),
    ).toEqual([]);
  });

  it('allows a resource opening on an empty custom calendar subject to both levels of blocks', () => {
    const earlyOpening = {
      kind: 'OPENING',
      ...window('2026-04-04T12:00:00Z', '2026-04-04T18:00:00Z'),
    } as const;

    expect(
      preview(buenosAires, firstSaturday, firstSaturday, {
        tenantRules: saturdayRules,
        resourceRules: [],
        tenantExceptions: [tenantBlock],
        resourceExceptions: [earlyOpening, resourceBlock],
      }),
    ).toEqual([
      window('2026-04-04T12:00:00Z', '2026-04-04T13:00:00Z'),
      window('2026-04-04T14:00:00Z', '2026-04-04T16:00:00Z'),
      window('2026-04-04T17:00:00Z', '2026-04-04T18:00:00Z'),
    ]);
  });

  it('keeps an inherited day closed when neither rules nor openings apply', () => {
    expect(
      preview(buenosAires, firstSunday, firstSunday, {
        tenantRules: saturdayRules,
        tenantExceptions: [tenantOpening],
      }),
    ).toEqual([]);
  });

  it.each([
    [
      buenosAires,
      firstSaturday,
      firstSunday,
      '2026-04-05T01:00:00Z',
      '2026-04-05T05:00:00Z',
    ],
    [
      santiago,
      firstSaturday,
      firstSunday,
      '2026-04-05T01:00:00Z',
      '2026-04-05T06:00:00Z',
    ],
    [
      santiago,
      '2026-09-05',
      '2026-09-06',
      '2026-09-06T02:00:00Z',
      '2026-09-06T05:00:00Z',
    ],
  ])(
    'merges the split overnight window for %s on %s',
    (timeZone, from, to, start, end) => {
      expect(
        preview(timeZone, from, to, {
          tenantRules: [
            { weekday: 0, startTime: '00:00', endTime: '02:00' },
            { weekday: 6, startTime: '22:00', endTime: '24:00' },
          ],
        }),
      ).toEqual([window(start, end)]);
    },
  );

  it('normalizes PostgreSQL midnight across weekdays and years while preserving fractional seconds', () => {
    expect(
      preview(buenosAires, '2026-12-31', '2027-01-01', {
        tenantRules: [
          {
            weekday: 4,
            startTime: '23:30:12.250000',
            endTime: '24:00:00.000000',
          },
          { weekday: 5, startTime: '00:00:00', endTime: '01:00:30' },
        ],
      }),
    ).toEqual([window('2027-01-01T02:30:12.250Z', '2027-01-01T04:00:30Z')]);
  });

  it('uses the first occurrence of both endpoints of a repeated Santiago hour', () => {
    expect(
      preview(santiago, firstSaturday, firstSunday, {
        tenantRules: [{ weekday: 6, startTime: '23:15', endTime: '23:45' }],
      }),
    ).toEqual([window('2026-04-05T02:15:00Z', '2026-04-05T02:45:00Z')]);
  });

  it('expands the next civil date when a fold crosses midnight back into yesterday', () => {
    expect(
      calculateEffectiveResourceWindows({
        ...schedule,
        timeZone: 'America/Goose_Bay',
        from: new Date('2006-10-29T03:20:00Z'),
        to: new Date('2006-10-29T03:30:00Z'),
        tenantRules: [{ weekday: 0, startTime: '00:00', endTime: '01:00' }],
      }),
    ).toEqual([window('2006-10-29T03:20:00Z', '2006-10-29T03:30:00Z')]);
  });

  it.each([
    [0, '00:30', '01:30', '2026-09-06T04:00:00Z', '2026-09-06T04:30:00Z'],
    [6, '23:30', '24:00:00', '2026-09-06T03:30:00Z', '2026-09-06T04:00:00Z'],
  ])(
    'snaps an endpoint in the Santiago gap to the transition instant',
    (weekday, startTime, endTime, start, end) => {
      expect(
        preview(santiago, '2026-09-05', '2026-09-06', {
          tenantRules: [{ weekday, startTime, endTime }],
        }),
      ).toEqual([window(start, end)]);
    },
  );

  it('drops a window whose two endpoints collapse in the Santiago gap', () => {
    expect(
      preview(santiago, '2026-09-06', '2026-09-06', {
        tenantRules: [{ weekday: 0, startTime: '00:15', endTime: '00:45' }],
      }),
    ).toEqual([]);
  });

  it('snaps an end time inside a forward gap to the transition instant', () => {
    expect(
      preview('America/New_York', '2026-03-08', '2026-03-08', {
        tenantRules: [{ weekday: 0, startTime: '01:30', endTime: '02:30' }],
      }),
    ).toEqual([window('2026-03-08T06:30:00Z', '2026-03-08T07:00:00Z')]);
  });

  it('applies a block spanning two otherwise disjoint windows', () => {
    expect(
      preview(buenosAires, firstSaturday, firstSaturday, {
        tenantRules: [
          { weekday: 6, startTime: '13:00', endTime: '15:00' },
          ...saturdayRules,
        ],
        tenantExceptions: [
          {
            kind: 'BLOCK',
            ...window('2026-04-04T14:00:00Z', '2026-04-04T17:00:00Z'),
          },
        ],
      }),
    ).toEqual([
      window('2026-04-04T12:00:00Z', '2026-04-04T14:00:00Z'),
      window('2026-04-04T17:00:00Z', '2026-04-04T18:00:00Z'),
    ]);
  });

  it('clips to exact UTC bounds while preserving a one-millisecond closure', () => {
    const instantRange = window(
      '2026-04-04T12:00:00.001Z',
      '2026-04-04T14:59:59.999Z',
    );

    expect(
      calculateEffectiveResourceWindows({
        ...schedule,
        timeZone: buenosAires,
        from: instantRange.startAt,
        to: instantRange.endAt,
        tenantRules: saturdayRules,
        tenantExceptions: [
          {
            kind: 'BLOCK',
            ...window('2026-04-04T13:00:00.001Z', '2026-04-04T13:00:00.002Z'),
          },
          {
            kind: 'BLOCK',
            ...window('2026-04-04T11:00:00Z', '2026-04-04T12:00:00.001Z'),
          },
          {
            kind: 'BLOCK',
            ...window('2026-04-04T14:59:59.999Z', '2026-04-04T16:00:00Z'),
          },
        ],
      }),
    ).toEqual([
      window('2026-04-04T12:00:00.001Z', '2026-04-04T13:00:00.001Z'),
      window('2026-04-04T13:00:00.002Z', '2026-04-04T14:59:59.999Z'),
    ]);
  });

  it('returns no windows for a UTC range beginning exactly at closing', () => {
    expect(
      calculateEffectiveResourceWindows({
        ...schedule,
        timeZone: buenosAires,
        from: new Date('2026-04-04T15:00:00Z'),
        to: new Date('2026-04-04T15:00:00.001Z'),
        tenantRules: saturdayRules,
      }),
    ).toEqual([]);
  });

  it('returns no windows for a wholly skipped local date', () => {
    expect(
      preview('Pacific/Apia', '2011-12-30', '2011-12-30', {
        tenantRules: [{ weekday: 5, startTime: '00:00', endTime: '24:00' }],
      }),
    ).toEqual([]);
  });

  it('reports malformed stored timezone data even with an empty schedule', () => {
    expect(() =>
      calculateEffectiveResourceWindows({
        ...schedule,
        ...localDateRangeToUtc(buenosAires, firstSaturday, firstSaturday),
        timeZone: 'Invalid/Zone',
      }),
    ).toThrow(RangeError);
  });
});
