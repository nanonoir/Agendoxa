import type {
  BookingSummary,
  CustomerDetail,
  DepositState,
  RestrictionKind,
  WhatsappContactName,
} from "@agendoxa/shared";

const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";

const whatsappNameSources = {
  ADDRESS_BOOK: "agendado",
  PUSH_NAME: "apodo",
} as const;

/** "WhatsApp: Nahuel (apodo)". Display only; never a CRM name (BR-CLI-01). */
export const whatsappNameLabel = ({ name, source }: WhatsappContactName) =>
  `WhatsApp: ${name} (${whatsappNameSources[source]})`;

export function formatCustomerName(fullName: string | null): string {
  return fullName && fullName.trim().length > 0
    ? fullName
    : "Cliente sin nombre";
}

// Up to two initials for an avatar; "?" when the name was erased.
export function initials(fullName: string | null): string {
  const letters = (fullName ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase());
  return letters.join("") || "?";
}

export function restrictionLabel(kind: RestrictionKind): string {
  return kind === "BLOCKED" ? "Bloqueado" : "Pago total requerido";
}

// Restriction chips speak StatusChip's language: filled in light mode,
// tinted (15%) with colored text in dark mode, label always written.
// `null` (no active restriction) is the green "Sin restricción".
export function restrictionChipClass(kind: RestrictionKind | null): string {
  if (kind === "BLOCKED")
    return "bg-status-no-show text-background dark:bg-status-no-show/15 dark:text-status-no-show";
  if (kind === "FULL_PREPAYMENT")
    return "bg-status-hold text-background dark:bg-status-hold/15 dark:text-status-hold";
  return "bg-status-confirmed text-background dark:bg-status-confirmed/15 dark:text-status-confirmed";
}

export const restrictionChipBase =
  "inline-flex shrink-0 items-center rounded-full px-2 py-1 text-xs leading-none font-medium";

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
