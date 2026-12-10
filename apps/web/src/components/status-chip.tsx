import type { BookingStatus } from "@agendoxa/shared";

// Booking status as a filled chip (FEF-03). The label is always written:
// --status-hold equals --accent, so the color never carries the status alone.
// text-background over each status color keeps 4.5:1 in both modes.
// CANCELLED and EXPIRED share the completed color (globals.css); the agenda
// omits them, but the map stays exhaustive for other screens.
// `short` is the compact label for one-row bookings; screen readers and the
// hover still get the full label.
const statuses: Record<
  BookingStatus,
  { label: string; short?: string; className: string }
> = {
  CONFIRMED: { label: "Confirmado", className: "bg-status-confirmed" },
  HOLD: { label: "Retenido", className: "bg-status-hold" },
  PENDING_PAYMENT_REVIEW: {
    label: "Pago en revisión",
    short: "Revisión",
    className: "bg-status-review",
  },
  COMPLETED: { label: "Completado", className: "bg-status-completed" },
  NO_SHOW: { label: "Ausente", className: "bg-status-no-show" },
  CANCELLED: { label: "Cancelado", className: "bg-status-completed" },
  EXPIRED: { label: "Vencido", className: "bg-status-completed" },
};

// The full label, for places that name a status without its chip.
export const statusLabel = (status: BookingStatus) => statuses[status].label;

export function StatusChip({
  status,
  compact = false,
}: {
  status: BookingStatus;
  compact?: boolean;
}) {
  const { label, short, className } = statuses[status];
  const shortened = compact && short !== undefined;
  return (
    <span
      title={shortened ? label : undefined}
      className={`inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-xs leading-none font-medium text-background ${className}`}
    >
      {shortened ? (
        <>
          <span aria-hidden="true">{short}</span>
          <span className="sr-only">{label}</span>
        </>
      ) : (
        label
      )}
    </span>
  );
}
