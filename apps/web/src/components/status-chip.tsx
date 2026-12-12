import type { BookingStatus } from "@agendoxa/shared";

// Booking status as a chip (FEF-03). The label is always written, so the
// color never carries the status alone. Light mode fills the chip with the
// status color under text-background; dark mode tints it (15%) under text in
// the status color. Both keep 4.5:1, also inside a status-tinted card.
// CANCELLED, EXPIRED and NO_SHOW share the soft red of --status-no-show.
// `short` is the compact label for one-row bookings; screen readers and the
// hover still get the full label.
const noShow =
  "bg-status-no-show dark:bg-status-no-show/15 dark:text-status-no-show";
const statuses: Record<
  BookingStatus,
  { label: string; short?: string; className: string }
> = {
  CONFIRMED: {
    label: "Confirmado",
    className:
      "bg-status-confirmed dark:bg-status-confirmed/15 dark:text-status-confirmed",
  },
  HOLD: {
    label: "Retenido",
    className: "bg-status-hold dark:bg-status-hold/15 dark:text-status-hold",
  },
  PENDING_PAYMENT_REVIEW: {
    label: "Pago en revisión",
    short: "Revisión",
    className:
      "bg-status-review dark:bg-status-review/15 dark:text-status-review",
  },
  COMPLETED: {
    label: "Completado",
    className:
      "bg-status-completed dark:bg-status-completed/15 dark:text-status-completed",
  },
  NO_SHOW: { label: "Ausente", className: noShow },
  CANCELLED: { label: "Cancelado", className: noShow },
  EXPIRED: { label: "Vencido", className: noShow },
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
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-1 text-xs leading-none font-medium text-background ${className}`}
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
