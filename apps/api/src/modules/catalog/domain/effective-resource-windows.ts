import {
  expandWeeklyRules,
  type ScheduleWindow,
  type WeeklyRule,
} from './timezone.js';

interface AvailabilityException extends ScheduleWindow {
  readonly kind: 'BLOCK' | 'OPENING';
}

export interface EffectiveResourceWindowsSchedule {
  readonly tenantRules: readonly WeeklyRule[];
  readonly resourceRules: readonly WeeklyRule[] | null;
  readonly tenantExceptions: readonly AvailabilityException[];
  readonly resourceExceptions: readonly AvailabilityException[];
}

interface EffectiveResourceWindowsInput extends EffectiveResourceWindowsSchedule {
  readonly timeZone: string;
  readonly from: Date;
  readonly to: Date;
}

interface MillisecondWindow {
  start: number;
  end: number;
}

function clipAndMerge(
  windows: readonly ScheduleWindow[],
  bounds: MillisecondWindow,
): MillisecondWindow[] {
  const sorted = windows
    .map(({ startAt, endAt }) => ({
      start: Math.max(startAt.getTime(), bounds.start),
      end: Math.min(endAt.getTime(), bounds.end),
    }))
    .filter(({ start, end }) => start < end)
    .sort((left, right) => left.start - right.start);

  const merged: MillisecondWindow[] = [];
  for (const window of sorted) {
    const previous = merged.at(-1);
    if (previous && window.start <= previous.end) {
      previous.end = Math.max(previous.end, window.end);
    } else {
      merged.push(window);
    }
  }

  return merged;
}

function subtractBlocks(
  openings: readonly MillisecondWindow[],
  blocks: readonly MillisecondWindow[],
): MillisecondWindow[] {
  const remaining: MillisecondWindow[] = [];
  let blockIndex = 0;

  for (const opening of openings) {
    let unblockedStart = opening.start;

    for (; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex];
      if (block.start >= opening.end) {
        break;
      }
      if (unblockedStart < block.start) {
        remaining.push({ start: unblockedStart, end: block.start });
      }

      unblockedStart = Math.max(unblockedStart, block.end);
      if (unblockedStart >= opening.end) {
        break;
      }
    }

    if (unblockedStart < opening.end) {
      remaining.push({ start: unblockedStart, end: opening.end });
    }
  }

  return remaining;
}

export function calculateEffectiveResourceWindows({
  timeZone,
  from,
  to,
  tenantRules,
  resourceRules,
  tenantExceptions,
  resourceExceptions,
}: EffectiveResourceWindowsInput): ScheduleWindow[] {
  const regularHours = expandWeeklyRules(
    timeZone,
    from,
    to,
    resourceRules ?? tenantRules,
  );
  const exceptions =
    resourceRules === null
      ? tenantExceptions
      : [
          ...tenantExceptions.filter(({ kind }) => kind === 'BLOCK'),
          ...resourceExceptions,
        ];
  const bounds = { start: from.getTime(), end: to.getTime() };
  const openings = clipAndMerge(
    [...regularHours, ...exceptions.filter(({ kind }) => kind === 'OPENING')],
    bounds,
  );
  const blocks = clipAndMerge(
    exceptions.filter(({ kind }) => kind === 'BLOCK'),
    bounds,
  );

  return subtractBlocks(openings, blocks).map(({ start, end }) => ({
    startAt: new Date(start),
    endAt: new Date(end),
  }));
}
