export interface AgentBusinessContext {
  readonly regularHours?: readonly string[];
  readonly name: string;
  readonly timezone: string;
  readonly localDate: string;
  readonly localTime: string;
}

/** Resolve local time from the server clock and tenant-owned timezone. */
export function toAgentBusinessContext(
  name: string,
  timezone: string,
  now: Date,
): AgentBusinessContext {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    calendar: 'iso8601',
    numberingSystem: 'latn',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return {
    name,
    timezone,
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    localTime: `${parts.hour}:${parts.minute}`,
  };
}
