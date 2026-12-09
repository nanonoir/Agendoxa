import type { BookingSummary } from "@agendoxa/shared";
import { StatusChip } from "@/components/status-chip";
import { clock } from "./agenda-time";

// One booking in a professional's list. The status is always the chip's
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
  const name =
    booking.attendeeName ?? booking.customer.fullName ?? "Cliente sin nombre";
  const note = bookingNote(booking, timeZone, now);
  const terminal =
    booking.status === "COMPLETED" || booking.status === "NO_SHOW";

  return (
    <article
      className={`space-y-0.5 rounded-md border px-3 py-2 text-sm ${
        booking.status === "HOLD"
          ? "border-dashed border-accent bg-background"
          : terminal
            ? "border-border bg-surface text-muted"
            : "border-border bg-background"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <p className="font-mono text-xs leading-5 whitespace-nowrap">
          <time dateTime={booking.startAt}>
            {clock(booking.startAt, timeZone)}
          </time>
          –
          <time dateTime={booking.endAt}>{clock(booking.endAt, timeZone)}</time>
        </p>
        <StatusChip status={booking.status} />
      </div>
      <h3 className="wrap-anywhere font-semibold">{name}</h3>
      <p className="text-muted">{booking.service.name}</p>
      {note ? <p className="text-xs font-medium">{note}</p> : null}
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
