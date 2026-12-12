import type { BookingStatus, BookingSummary } from "@agendoxa/shared";
import { StatusChip } from "@/components/status-chip";
import { clock } from "./agenda-time";

// Card tint (12% fill, 35% edge) and the hour's color, by status. The status
// is always the chip's text; HOLD also gets a dashed edge (provisional) and
// a cancelled or expired booking strikes its name, so the state never
// depends on color alone. Cards sit on bg-surface, where these pairs keep
// 4.5:1 in both modes.
const red = {
  card: "border-status-no-show/35 bg-status-no-show/12",
  text: "text-status-no-show",
};
const tones: Record<BookingStatus, { card: string; text: string }> = {
  CONFIRMED: {
    card: "border-status-confirmed/35 bg-status-confirmed/12",
    text: "text-status-confirmed",
  },
  PENDING_PAYMENT_REVIEW: {
    card: "border-status-review/35 bg-status-review/12",
    text: "text-status-review",
  },
  HOLD: {
    card: "border-dashed border-status-hold/60 bg-status-hold/12",
    text: "text-status-hold",
  },
  COMPLETED: {
    card: "border-status-completed/35 bg-status-completed/12",
    text: "text-status-completed",
  },
  NO_SHOW: red,
  CANCELLED: red,
  EXPIRED: red,
};

// One booking. From lg it sits on a professional's timeline, its height
// being its duration: up to 30 minutes it shows one row (start, name,
// service and status) and keeps the end time and note as sr-only text and in
// the title; longer ones use two rows and clip what does not fit. Below lg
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
  const tone = tones[booking.status];
  const struck =
    booking.status === "CANCELLED" || booking.status === "EXPIRED"
      ? "text-muted line-through"
      : "text-foreground";
  const oneRow = minutes <= 30;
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
      className="flex gap-3 lg:block lg:h-full"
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
          <div className="flex items-start justify-between gap-2">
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
          <div className="hidden h-full items-center gap-2 text-xs leading-4 lg:flex">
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
              {booking.service.name}
              {note ? <span className="sr-only">. {note}</span> : null}
            </p>
            <StatusChip status={booking.status} compact />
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
