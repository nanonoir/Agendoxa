import { describe, expect, it } from 'vitest';
import {
  bookableBounds,
  bookableStarts,
  findResourceSlots,
} from './free-slots.js';

const range = (from: string, to: string) => ({
  from: new Date(from),
  to: new Date(to),
});
const interval = (startAt: string, endAt: string) => ({
  startAt: new Date(startAt),
  endAt: new Date(endAt),
});
const iso = (instant: number) => new Date(instant).toISOString();

describe('free-slot calculation', () => {
  it('rounds offered starts up to the local grid and honors an exact lead cutoff', () => {
    const bounds = range('2026-12-14T12:07Z', '2026-12-14T13:30Z');
    const grid = bookableStarts('America/Argentina/Buenos_Aires', bounds, 30);
    const options = {
      starts: grid,
      windows: [interval('2026-12-14T12:07Z', '2026-12-14T13:30Z')],
      claims: [],
      durationMinutes: 30,
    };
    const starts = (earliestStart: string) =>
      findResourceSlots({
        ...options,
        earliestStart: Date.parse(earliestStart),
      }).map(({ startAt }) => iso(startAt));
    expect(starts('2026-12-14T12:00Z')).toEqual([
      '2026-12-14T12:15:00.000Z',
      '2026-12-14T12:30:00.000Z',
      '2026-12-14T12:45:00.000Z',
      '2026-12-14T13:00:00.000Z',
    ]);
    expect(starts('2026-12-14T12:30Z')[0]).toBe('2026-12-14T12:30:00.000Z');
    expect(starts('2026-12-14T12:30:00.001Z')[0]).toBe(
      '2026-12-14T12:45:00.000Z',
    );
  });

  it('subtracts occupancy without removing exact adjacency or bridging schedule gaps', () => {
    const bounds = range('2026-12-14T12:00Z', '2026-12-14T15:00Z');
    const items = findResourceSlots({
      starts: bookableStarts('UTC', bounds, 30),
      windows: [
        interval('2026-12-14T12:00Z', '2026-12-14T13:30Z'),
        interval('2026-12-14T13:45Z', '2026-12-14T15:00Z'),
      ],
      claims: [
        interval('2026-12-14T12:30Z', '2026-12-14T13:00Z'),
        interval('2026-12-14T14:00Z', '2026-12-14T14:15Z'),
      ],
      earliestStart: bounds.from.getTime(),
      durationMinutes: 30,
    });
    expect(items.map(({ startAt }) => iso(startAt))).toEqual([
      '2026-12-14T12:00:00.000Z',
      '2026-12-14T13:00:00.000Z',
      '2026-12-14T14:15:00.000Z',
      '2026-12-14T14:30:00.000Z',
    ]);
  });

  it('can cross an interior midnight and requires the full duration at the range end', () => {
    const from = '2026-12-15T02:30Z';
    expect(
      bookableStarts(
        'America/Argentina/Buenos_Aires',
        range(from, '2026-12-15T03:00Z'),
        30,
      ).map(iso),
    ).toEqual(['2026-12-15T02:30:00.000Z']);
    expect(
      bookableStarts(
        'America/Argentina/Buenos_Aires',
        range(from, '2026-12-15T03:15Z'),
        30,
      ).map(iso),
    ).toEqual(['2026-12-15T02:30:00.000Z', '2026-12-15T02:45:00.000Z']);
  });

  it('skips a slot ending past the last instant expressible by the HTTP contract', () => {
    const bounds = bookableBounds(
      range('9999-12-31T23:00Z', '+010000-01-01T00:00Z'),
    );
    expect(bookableStarts('UTC', bounds, 30).map(iso)).toEqual([
      '9999-12-31T23:00:00.000Z',
      '9999-12-31T23:15:00.000Z',
    ]);
  });

  it('includes the two real instants of a repeated local quarter hour in Santiago', () => {
    const bounds = range('2026-04-05T02:00Z', '2026-04-05T04:00Z');
    const starts = bookableStarts('America/Santiago', bounds, 15).map(iso);
    expect(starts).toHaveLength(8);
    expect(starts).toContain('2026-04-05T02:15:00.000Z');
    expect(starts).toContain('2026-04-05T03:15:00.000Z');
  });

  it('offers only real quarters across the spring clock change in Santiago', () => {
    const bounds = range('2026-09-05T04:00Z', '2026-09-07T03:00Z');
    const starts = bookableStarts('America/Santiago', bounds, 15).map(iso);
    expect(starts).toHaveLength(188);
    expect(starts).toContain('2026-09-06T03:45:00.000Z');
    expect(starts).toContain('2026-09-06T04:00:00.000Z');
  });
});
