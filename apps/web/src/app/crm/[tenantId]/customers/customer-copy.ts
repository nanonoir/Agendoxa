import type {
  BookingSummary,
  CustomerDetail,
  DepositState,
  RestrictionKind,
} from "@agendoxa/shared";

const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";

export function formatCustomerName(fullName: string | null): string {
  return fullName && fullName.trim().length > 0
    ? fullName
    : "Cliente sin nombre";
}

export function restrictionLabel(kind: RestrictionKind): string {
  return kind === "BLOCKED" ? "Bloqueado" : "Pago total requerido";
}

export function restrictionChipClass(kind: RestrictionKind): string {
  return kind === "BLOCKED"
    ? "bg-status-no-show text-background"
    : "bg-status-hold text-background";
}

export function contactPreferenceLabel(
  value: CustomerDetail["reminderPreference"],
): string {
  switch (value) {
    case "ACCEPTED":
      return "Aceptados";
    case "REFUSED":
      return "Rechazados";
    case "UNSET":
      return "Sin definir";
  }
}

export function deletionStatusLabel(
  value: CustomerDetail["deletionStatus"],
): string {
  switch (value) {
    case "NONE":
      return "Sin solicitud";
    case "REQUESTED":
      return "Eliminación solicitada";
    case "EXECUTED":
      return "Datos eliminados (anonimizado)";
  }
}

export function bookingOriginLabel(origin: BookingSummary["origin"]): string {
  return origin === "WHATSAPP" ? "WhatsApp" : "CRM";
}

// API-DM-16: keep a safe fallback for additive depositState values.
export function depositStateLabel(state: DepositState | string): string {
  switch (state) {
    case "NOT_REQUIRED":
      return "Sin seña requerida";
    case "AWAITING_EVIDENCE":
      return "Esperando comprobante";
    case "UNDER_REVIEW":
      return "Comprobante en revisión";
    case "CORRECTION_WINDOW":
      return "Ventana de corrección";
    case "PARTIAL":
      return "Seña parcial";
    case "UNALLOCATED":
      return "Sin imputación activa";
    case "MET":
      return "Seña cubierta";
    case "ADMIN_EXCEPTION":
      return "Excepción de administración";
    default:
      return "Ver detalle del turno";
  }
}

export function formatDateTime(
  instant: string,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(instant));
}

export function formatPrice(amount: string): string {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return `$${amount}`;
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    minimumFractionDigits: 2,
  }).format(numeric);
}
