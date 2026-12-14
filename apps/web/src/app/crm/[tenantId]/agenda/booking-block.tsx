import type { BookingSummary } from "@agendoxa/shared";
import { StatusChip } from "@/components/status-chip";
import { bookingNameTone, bookingTones } from "../booking-tone";
import { clock } from "./agenda-time";

// One booking. From lg it sits on a professional's timeline, its height
// being its duration: up to 30 minutes it shows one row (start, name,
// service and status), plus its note when it has one, and keeps the end
// time as sr-only text and in the title; longer ones use two rows and clip
// what does not fit. Below lg
// it is a list card with the start hour beside it.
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
  const tone = bookingTones[booking.status];
  const struck = bookingNameTone(booking.status);
  const oneRow = minutes <= 30;
  // A one-row booking shows its note as a second line; under 25 minutes
  // there is no room for it, so the note takes the service's place.
  const noteInRow = note !== null && minutes < 25;
  const start = clock(booking.startAt, timeZone);
  const end = clock(booking.endAt, timeZone);
  const range = (
    <>
      <time dateTime={booking.startAt}>{start}</time>–
      <time dateTime={booking.endAt}>{end}</time>
    </>
  );

  return (
    <article
      title={`${name}, ${booking.service.name}, ${start}–${end}${
        note ? `. ${note}` : ""
      }`}
      className="flex gap-3 wrap-anywhere lg:block lg:h-full"
    >
      <p
        aria-hidden="true"
        className={`w-12 shrink-0 pt-3 font-mono text-sm font-medium lg:hidden ${tone.text}`}
      >
        {start}
      </p>
      <div
        className={`min-w-0 flex-1 rounded-[10px] border px-3 py-2.5 lg:h-full lg:overflow-hidden lg:rounded-lg lg:px-2.5 lg:py-1.5 ${tone.card}`}
      >
        {/* Below lg: list card. */}
        <div className="space-y-1 lg:hidden">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className={`min-w-0 font-semibold ${struck}`}>{name}</h3>
            <StatusChip status={booking.status} />
          </div>
          <p className="text-sm text-muted">
            {booking.service.name} · <span className="font-mono">{range}</span>{" "}
            · {booking.resource.name}
          </p>
          {note ? <p className="text-sm font-medium">{note}</p> : null}
        </div>

        {/* From lg: timeline block. */}
        {oneRow ? (
          <div className="hidden h-full flex-col justify-center gap-0.5 text-xs leading-4 lg:flex">
            <div className="flex min-w-0 items-center gap-2">
              <p className={`shrink-0 font-mono font-medium ${tone.text}`}>
                <time dateTime={booking.startAt}>{start}</time>
                <span className="sr-only">
                  –<time dateTime={booking.endAt}>{end}</time>
                </span>
              </p>
              <h3
                className={`min-w-0 shrink truncate text-sm font-semibold ${struck}`}
              >
                {name}
              </h3>
              <p className="min-w-0 flex-1 truncate text-muted">
                {noteInRow ? (
                  <>
                    <span className="sr-only">{booking.service.name}. </span>
                    {note}
                  </>
                ) : (
                  booking.service.name
                )}
              </p>
              <StatusChip status={booking.status} compact />
            </div>
            {note && !noteInRow ? (
              <p className="truncate text-muted">{note}</p>
            ) : null}
          </div>
        ) : (
          <div className="hidden text-xs leading-4 lg:block">
            <div className="flex items-start justify-between gap-2">
              <p
                className={`shrink-0 font-mono font-medium whitespace-nowrap ${tone.text}`}
              >
                {range}
              </p>
              <StatusChip status={booking.status} />
            </div>
            <h3 className="mt-1 truncate text-sm leading-5 font-semibold">
              <span className={struck}>{name}</span>{" "}
              <span className="text-xs font-normal text-muted">
                {booking.service.name}
              </span>
            </h3>
            {note ? <p className="truncate font-medium">{note}</p> : null}
          </div>
        )}
      </div>
    </article>
  );
}

export function bookingNote(
  booking: BookingSummary,
  timeZone: string,
  now: number,
) {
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
