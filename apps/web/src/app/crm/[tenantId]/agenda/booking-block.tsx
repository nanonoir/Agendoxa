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
  const time = (
    <p className="shrink-0 font-mono whitespace-nowrap">
      <time dateTime={booking.startAt}>{clock(booking.startAt, timeZone)}</time>
      {minutes >= 30 ? (
        <>
          –
          <time dateTime={booking.endAt}>{clock(booking.endAt, timeZone)}</time>
        </>
      ) : null}
    </p>
  );

  // Its height is its duration, so a short booking uses one row and what
  // does not fit is clipped; screen readers still get every line.
  return (
    <article
      title={`${name}, ${booking.service.name}`}
      className={`h-full overflow-hidden rounded-md border px-2 py-1 text-xs leading-4 ${
        booking.status === "HOLD"
          ? "border-dashed border-accent bg-background"
          : terminal
            ? "border-border bg-surface text-muted"
            : "border-border bg-background"
      }`}
    >
      {minutes < 30 ? (
        <div className="flex items-center gap-1.5">
          {time}
          <h3 className="min-w-0 flex-1 truncate font-semibold">{name}</h3>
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
