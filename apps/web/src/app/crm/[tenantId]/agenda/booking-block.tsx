import type { BookingSummary } from "@agendoxa/shared";
import { StatusChip } from "@/components/status-chip";
import { clock } from "./agenda-time";

// One booking on a professional's timeline. The status is always the chip's
// text; HOLD gets a dashed edge (provisional) and terminal bookings recede to
// the surface, so the state never depends on color alone.
export function BookingBlock({
  booking,
  timeZone,
  now,
}: {
  booking: BookingSummary;
  timeZone: string;
  now: number;
}) {
  const minutes =
    (Date.parse(booking.endAt) - Date.parse(booking.startAt)) / 60_000;
  const name =
    booking.attendeeName ?? booking.customer.fullName ?? "Cliente sin nombre";
  const note = bookingNote(booking, timeZone, now);
  const terminal =
    booking.status === "COMPLETED" || booking.status === "NO_SHOW";
  const short = minutes < 30;
  const start = clock(booking.startAt, timeZone);
  const end = clock(booking.endAt, timeZone);
  const endTime = (
    <>
      –<time dateTime={booking.endAt}>{end}</time>
    </>
  );
  const time = (
    <p className="shrink-0 font-mono whitespace-nowrap">
      <time dateTime={booking.startAt}>{start}</time>
      {short ? <span className="sr-only">{endTime}</span> : endTime}
    </p>
  );

  // Its height is its duration. A short booking shows one row (start, name
  // and status); its end time, service and note stay in the DOM as sr-only
  // text and in the title. A long booking clips whatever does not fit.
  return (
    <article
      title={`${name}, ${booking.service.name}, ${start}–${end}${
        note ? `. ${note}` : ""
      }`}
      className={`h-full overflow-hidden rounded-md border px-2 py-1 text-xs leading-4 ${
        booking.status === "HOLD"
          ? "border-dashed border-accent bg-background"
          : terminal
            ? "border-border bg-surface text-muted"
            : "border-border bg-background"
      }`}
    >
      {short ? (
        <div className="flex items-center gap-1.5">
          {time}
          <h3 className="min-w-0 flex-1 truncate font-semibold">{name}</h3>
          <p className="sr-only">
            {booking.service.name}
            {note ? `. ${note}` : null}
          </p>
          <StatusChip status={booking.status} compact />
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between gap-2">
            {time}
            <StatusChip status={booking.status} />
          </div>
          <h3 className="truncate text-sm leading-4 font-semibold">
            {name}{" "}
            <span className="text-xs font-normal text-muted">
              {booking.service.name}
            </span>
          </h3>
          {note ? <p className="truncate font-medium">{note}</p> : null}
        </>
      )}
    </article>
  );
}

function bookingNote(booking: BookingSummary, timeZone: string, now: number) {
  if (booking.status === "HOLD" && booking.holdExpiresAt) {
    const expires = Date.parse(booking.holdExpiresAt);
    const left = Math.ceil((expires - now) / 60_000);
    const at = clock(expires, timeZone);
    if (left <= 0) return `Retención vencida a las ${at}`;
    const span =
      left < 60 ? `${left} min` : `${Math.floor(left / 60)} h ${left % 60} min`;
    return `Quedan ${span}, vence ${at}`;
  }
  if (booking.status === "CONFIRMED" && booking.pendingOperationalClose)
    return "Falta registrar si asistió";
  return null;
}
