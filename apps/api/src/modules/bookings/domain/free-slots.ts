import { Temporal } from 'temporal-polyfill/implementation';

const SLOT_STEP_MINUTES = 15;
const MILLISECONDS_PER_MINUTE = 60_000;

export function minutesToMilliseconds(minutes: number): number {
  return minutes * MILLISECONDS_PER_MINUTE;
}

export function earliestBookingStart(now: number, leadMinutes: number): number {
  return now + minutesToMilliseconds(leadMinutes);
}

export function bookingTimingRefusal(
  start: number,
  now: number,
  leadMinutes: number,
) {
  if (start < now) return 'slot_in_past';
  if (start < earliestBookingStart(now, leadMinutes))
    return 'booking_lead_not_met';
  return null;
}
const EARLIEST_QUERY_INSTANT = Date.parse('0001-01-01T00:00:00Z');
const LATEST_QUERY_INSTANT = Date.parse('9999-12-31T23:59:59.999Z');

// Keep civil-date bounds representable in PostgreSQL and the HTTP instant format.
export function bookableBounds({ from, to }: { from: Date; to: Date }) {
  return {
    from: new Date(Math.max(from.getTime(), EARLIEST_QUERY_INSTANT)),
    to: new Date(Math.min(to.getTime(), LATEST_QUERY_INSTANT)),
  };
}

export function bookableStarts(
  timeZone: string,
  { from, to }: { from: Date; to: Date },
  durationMinutes: number,
): number[] {
  const starts: number[] = [];
  const step = SLOT_STEP_MINUTES * MILLISECONDS_PER_MINUTE;
  const lastStart = to.getTime() - durationMinutes * MILLISECONDS_PER_MINUTE;
  if (from.getTime() > lastStart) return starts;

  let segment = Temporal.Instant.fromEpochMilliseconds(
    from.getTime(),
  ).toZonedDateTimeISO(timeZone);
  while (segment.epochMilliseconds <= lastStart) {
    const next = segment.getTimeZoneTransition('next');
    const offsetMilliseconds = segment.offsetNanoseconds / 1_000_000;
    const localStart = segment.epochMilliseconds + offsetMilliseconds;
    const first = Math.ceil(localStart / step) * step - offsetMilliseconds;
    // Each offset segment maps UTC to local time without gaps or ambiguity.
    for (
      let start = first;
      start <= lastStart && (!next || start < next.epochMilliseconds);
      start += step
    ) {
      starts.push(start);
    }
    if (!next) break;
    segment = next;
  }
  return starts;
}

interface Interval {
  readonly startAt: Date;
  readonly endAt: Date;
}

export function coversOpenHours(
  start: number,
  end: number,
  windows: readonly Interval[],
  first = 0,
): boolean {
  let coveredUntil = start;
  for (let index = first; index < windows.length; index++) {
    const window = windows[index];
    if (window.startAt.getTime() > coveredUntil) break;
    coveredUntil = Math.max(coveredUntil, window.endAt.getTime());
    if (coveredUntil >= end) return true;
  }
  return false;
}

export function intervalOverlaps(
  start: number,
  end: number,
  interval: Interval,
): boolean {
  return interval.startAt.getTime() < end && interval.endAt.getTime() > start;
}

export function findResourceSlots({
  starts,
  windows,
  claims,
  earliestStart,
  durationMinutes,
}: {
  starts: readonly number[];
  windows: readonly Interval[];
  claims: readonly Interval[];
  earliestStart: number;
  durationMinutes: number;
}): { startAt: number; endAt: number }[] {
  const result: { startAt: number; endAt: number }[] = [];
  const duration = durationMinutes * MILLISECONDS_PER_MINUTE;
  let windowIndex = 0;
  let claimIndex = 0;
  for (const startAt of starts) {
    if (startAt < earliestStart) continue;
    while (
      windows[windowIndex] &&
      windows[windowIndex].endAt.getTime() <= startAt
    ) {
      windowIndex++;
    }
    const window = windows[windowIndex];
    if (!window) break;
    const endAt = startAt + duration;
    if (!coversOpenHours(startAt, endAt, windows, windowIndex)) continue;

    while (
      claims[claimIndex] &&
      claims[claimIndex].endAt.getTime() <= startAt
    ) {
      claimIndex++;
    }
    const claim = claims[claimIndex];
    if (claim && intervalOverlaps(startAt, endAt, claim)) continue;
    result.push({ startAt, endAt });
  }
  return result;
}
