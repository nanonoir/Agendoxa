// Local dates and clock times in the tenant timezone, which the agenda
// response carries. Dates are `YYYY-MM-DD` strings.
const DAY_MS = 86_400_000;

// Read outside render so components stay pure (react-hooks/purity).
export const readNow = () => Date.now();

export function localDate(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(instant);
}

export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function clock(instant: string | number, timeZone: string): string {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(typeof instant === "number" ? instant : Date.parse(instant));
}

export function longDate(date: string): string {
  const text = new Intl.DateTimeFormat("es-AR", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(Date.parse(date));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
