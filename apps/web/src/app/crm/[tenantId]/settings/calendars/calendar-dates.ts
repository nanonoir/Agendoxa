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

export function toCalendarInstant(local: string, timeZone: string) {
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
  const candidates = new Set<string>();
  for (const hours of [-24, 0, 24]) {
    const part = offset
      .formatToParts(reference + hours * 3600_000)
      .find(({ type }) => type === "timeZoneName");
    const suffix = part?.value.replace("GMT", "") || "Z";
    const candidate = Date.parse(`${local}:00${suffix}`);
    if (
      Number.isFinite(candidate) &&
      calendarLocalMinute(candidate, timeZone) === local
    ) {
      candidates.add(new Date(candidate).toISOString());
    }
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

export function formatCalendarInstant(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(instant));
}
