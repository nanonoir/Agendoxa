import type { BookingStatus } from "@agendoxa/shared";

// Booking status as a filled chip (FEF-03). The label is always written:
// --status-hold equals --accent, so the color never carries the status alone.
// text-background over each status color keeps 4.5:1 in both modes.
// CANCELLED and EXPIRED share the completed color (globals.css); the agenda
// omits them, but the map stays exhaustive for other screens.
const statuses: Record<BookingStatus, { label: string; className: string }> = {
  CONFIRMED: { label: "Confirmado", className: "bg-status-confirmed" },
  HOLD: { label: "Retenido", className: "bg-status-hold" },
  PENDING_PAYMENT_REVIEW: {
    label: "Pago en revisión",
    className: "bg-status-review",
  },
  COMPLETED: { label: "Completado", className: "bg-status-completed" },
  NO_SHOW: { label: "Ausente", className: "bg-status-no-show" },
  CANCELLED: { label: "Cancelado", className: "bg-status-completed" },
  EXPIRED: { label: "Vencido", className: "bg-status-completed" },
};

export function StatusChip({ status }: { status: BookingStatus }) {
  const { label, className } = statuses[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-xs leading-none font-medium text-background ${className}`}
    >
      {label}
    </span>
  );
}
