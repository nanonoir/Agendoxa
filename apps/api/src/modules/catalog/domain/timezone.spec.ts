import { describe, expect, it } from 'vitest';
import { localDateRangeToUtc } from './timezone.js';

describe('localDateRangeToUtc', () => {
  it.each([
    [
      '2026-04-04',
      '2026-04-04',
      '2026-04-04T03:00:00Z',
      '2026-04-05T03:00:00Z',
    ],
    [
      '2026-04-04',
      '2026-04-05',
      '2026-04-04T03:00:00Z',
      '2026-04-06T03:00:00Z',
    ],
    [
      '2026-09-06',
      '2026-09-06',
      '2026-09-06T03:00:00Z',
      '2026-09-07T03:00:00Z',
    ],
  ])(
    'resolves inclusive Buenos Aires dates %s through %s',
    (from, to, start, end) => {
      expect(
        localDateRangeToUtc('America/Argentina/Buenos_Aires', from, to),
      ).toEqual({
        from: new Date(start),
        to: new Date(end),
      });
    },
  );

  it.each([
    ['2026-04-04', '2026-04-04T03:00:00Z', '2026-04-05T04:00:00Z'],
    ['2026-09-06', '2026-09-06T04:00:00Z', '2026-09-07T03:00:00Z'],
  ])('resolves the civil-day bounds in Santiago on %s', (date, start, end) => {
    expect(localDateRangeToUtc('America/Santiago', date, date)).toEqual({
      from: new Date(start),
      to: new Date(end),
    });
  });

  it('resolves both bounds of a skipped civil day to the same transition instant', () => {
    expect(
      localDateRangeToUtc('Pacific/Apia', '2011-12-30', '2011-12-30'),
    ).toEqual({
      from: new Date('2011-12-30T10:00:00Z'),
      to: new Date('2011-12-30T10:00:00Z'),
    });
  });

  it.each(['', 'America/Unknown', '+02:00'])(
    'rejects an invalid IANA timezone %j',
    (timeZone) => {
      expect(() =>
        localDateRangeToUtc(timeZone, '2026-04-04', '2026-04-04'),
      ).toThrow(RangeError);
    },
  );
});
