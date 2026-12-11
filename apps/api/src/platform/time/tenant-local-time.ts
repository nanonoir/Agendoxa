import { Temporal } from 'temporal-polyfill/implementation';

export function requireNamedTimeZone(timeZone: string): void {
  if (/^[+-]/.test(timeZone)) {
    throw new RangeError(`Invalid IANA timezone: ${timeZone}`);
  }
}

export function resolveWallTime(
  timeZone: string,
  date: Temporal.PlainDate,
  time?: string,
): Date {
  const local = /^24:00(?::00(?:\.0+)?)?$/.test(time ?? '')
    ? date.add({ days: 1 }).toPlainDateTime()
    : date.toPlainDateTime(time);
  const earlier = local.toZonedDateTime(timeZone, {
    disambiguation: 'earlier',
  });

  if (earlier.toPlainDateTime().equals(local)) {
    return new Date(earlier.epochMilliseconds);
  }

  // The earlier candidate for a gap lies before the forward transition.
  const transition = earlier.getTimeZoneTransition('next');
  if (!transition) {
    throw new RangeError(
      `Unable to resolve ${local.toString()} in ${timeZone}`,
    );
  }

  return new Date(transition.epochMilliseconds);
}

export function localDateRangeToUtc(
  timeZone: string,
  from: string,
  to: string,
): { from: Date; to: Date } {
  requireNamedTimeZone(timeZone);

  return {
    from: resolveWallTime(timeZone, Temporal.PlainDate.from(from)),
    to: resolveWallTime(timeZone, Temporal.PlainDate.from(to).add({ days: 1 })),
  };
}
