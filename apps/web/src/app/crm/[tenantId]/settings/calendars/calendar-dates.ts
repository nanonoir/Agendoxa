const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export function calendarLocalMinute(
  instant: string | number,
  timeZone: string,
) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    calendar: "iso8601",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function addCalendarDays(date: string, days: number) {
  if (!dateOnly.test(date)) return null;
  const instant = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date)
    return null;
  instant.setUTCDate(instant.getUTCDate() + days);
  const result = instant.toISOString().slice(0, 10);
  return dateOnly.test(result) ? result : null;
}

export function toCalendarInstant(
  local: string,
  timeZone: string,
  resolveDST = false,
) {
  if (
    !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(local) ||
    !addCalendarDays(local.slice(0, 10), 0)
  )
    return null;
  const reference = Date.parse(`${local}:00Z`);
  const offset = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    timeZoneName: "longOffset",
  });
  // Sample both sides of local midnight to detect offset changes near this time.
  const offsetAt = (instant: number) =>
    offset.formatToParts(instant).find(({ type }) => type === "timeZoneName");
  const possible = [
    ...new Set(
      [-24, 0, 24].map((hours) => {
        const suffix =
          offsetAt(reference + hours * 3600_000)?.value.replace("GMT", "") ||
          "Z";
        return Date.parse(`${local}:00${suffix}`);
      }),
    ),
  ]
    .filter(Number.isFinite)
    .sort((first, second) => first - second);
  const matches = possible.filter(
    (instant) => calendarLocalMinute(instant, timeZone) === local,
  );
  if (matches.length === 1 || (resolveDST && matches.length > 0))
    return new Date(matches[0]!).toISOString();
  if (!resolveDST || possible.length < 2) return null;

  // The two candidate offsets bracket a skipped local time at a forward transition.
  let low = possible[0]!;
  let high = possible[possible.length - 1]!;
  if (
    calendarLocalMinute(low, timeZone) >= local ||
    calendarLocalMinute(high, timeZone) <= local
  )
    return null;
  const oldOffset = offsetAt(low)?.value;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (offsetAt(middle)?.value === oldOffset) low = middle;
    else high = middle;
  }
  return new Date(high).toISOString();
}

export function formatCalendarInstant(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(instant));
}
