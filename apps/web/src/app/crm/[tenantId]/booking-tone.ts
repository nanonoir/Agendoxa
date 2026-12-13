import type { BookingStatus } from "@agendoxa/shared";

// Status tint of a booking card (12% fill, 35% edge) and the color of its
// hour, shared by the agenda and the bookings list. The status is always
// written next to it (StatusChip); HOLD also gets a dashed edge and
// cancelled or expired bookings strike their name (`bookingNameTone`), so the
// state never depends on color alone. On bg-surface these pairs keep 4.5:1
// in both modes.
const red = {
  card: "border-status-no-show/35 bg-status-no-show/12",
  text: "text-status-no-show",
};

export const bookingTones: Record<
  BookingStatus,
  { card: string; text: string }
> = {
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

export const bookingNameTone = (status: BookingStatus) =>
  status === "CANCELLED" || status === "EXPIRED"
    ? "text-muted line-through"
    : "text-foreground";
