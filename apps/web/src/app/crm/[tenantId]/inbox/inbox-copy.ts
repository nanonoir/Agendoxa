import type {
  ConversationSummary,
  MessageDeliveryProjection,
  MessageItem,
} from "@agendoxa/shared";
import type { ConversationFilter } from "@/lib/api/inbox";
import { whatsappNameLabel } from "../customers/customer-copy";

/**
 * Label of a conversation's contact. The inbox has no CRM name, so the order
 * is the saved name, the WhatsApp profile name, a verified phone, and last the
 * sender's last digits. WhatsApp ids are not phone numbers, so only a verified
 * phone is shown.
 */
export function contactName({
  whatsappName,
  verifiedPhoneE164,
  externalSenderId,
}: ConversationSummary) {
  return (
    (whatsappName && whatsappNameLabel(whatsappName)) ??
    verifiedPhoneE164 ??
    `Contacto ···${externalSenderId.split("@")[0]!.slice(-4)}`
  );
}

export type ControlKind = "ai" | "crm" | "phone" | "escalated";

/**
 * Who holds the conversation. A CRM takeover records a member; a reply typed
 * on the phone does not, and Doxa asking for help records a reason (ADR-0003).
 */
export function controlKind({ control }: ConversationSummary): ControlKind {
  if (control.controlMode === "AI") return "ai";
  if (control.takenOverByMembershipId) return "crm";
  return control.escalationReason ? "escalated" : "phone";
}

export const controlLabels: Record<ControlKind, string> = {
  ai: "Atiende Doxa",
  crm: "Control del equipo (CRM)",
  phone: "Intervención desde el teléfono",
  escalated: "Doxa pidió ayuda",
};

/** Chip colors per holder; the label is always written next to the color. */
export const controlTones: Record<ControlKind, string> = {
  ai: "bg-(--selected) text-accent",
  crm: "bg-status-confirmed/15 text-status-confirmed",
  phone: "bg-status-review/15 text-status-review",
  escalated: "bg-status-hold/15 text-status-hold",
};

/** Two characters for the avatar: the name's initials, else the last digits. */
export function avatarText(conversation: ConversationSummary) {
  const { whatsappName } = conversation;
  if (whatsappName) {
    const initials = whatsappName.name
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
      .join("");
    if (initials) return initials;
  }
  return contactName(conversation).replace(/\D/g, "").slice(-2) || "?";
}

export const filterLabels: Record<ConversationFilter, string> = {
  all: "Todas",
  ai: "Doxa",
  human: "Equipo",
  review: "Para revisar",
};

export const isConversationFilter = (
  value: string | undefined,
): value is ConversationFilter => value !== undefined && value in filterLabels;

export const escalationLabels: Record<string, string> = {
  REQUESTED: "El cliente pidió hablar con una persona.",
  UNRESOLVED: "Doxa no pudo resolver la consulta.",
  BOOKING_CHANGES_DISABLED:
    "Los cambios de turnos por WhatsApp están deshabilitados.",
  TOOL_FAILURE: "Falló una operación de Doxa.",
};

export function authorLabel(
  { authorKind, authorMembershipId }: MessageItem,
  membershipId: string,
) {
  switch (authorKind) {
    case "CUSTOMER":
      return "Cliente";
    case "AI":
      return "Doxa";
    case "HUMAN":
      if (!authorMembershipId) return "Equipo (teléfono)";
      return authorMembershipId === membershipId ? "Vos (CRM)" : "Equipo (CRM)";
    case "SYSTEM":
      return "Sistema";
    default:
      return "Autor sin confirmar";
  }
}

/** WhatsApp may or may not have the message: writing it again could repeat it. */
export const isUncertain = ({ status }: MessageDeliveryProjection) =>
  status === "UNKNOWN" || status === "FAILED_UNCERTAIN";

const UNCERTAIN =
  "Resultado incierto: puede haber llegado. No se reenvía solo; revisá el teléfono antes de escribirlo de nuevo.";

/** `tone: "problem"` marks what the team has to act on. */
export function deliveryState({
  status,
  suppressionReason,
  needsAttention,
  deliveryContradiction,
}: MessageDeliveryProjection): { label: string; tone?: "problem" } {
  // An unknown outcome is also flagged for attention; only a contradiction, or
  // a flag on a confirmed message, needs its own wording.
  if (
    deliveryContradiction ||
    (needsAttention && !["UNKNOWN", "FAILED_UNCERTAIN"].includes(status))
  )
    return {
      label: "Estado contradictorio: revisá el teléfono.",
      tone: "problem",
    };
  switch (status) {
    case "PENDING_SEND":
      return { label: "Pendiente de envío" };
    case "SUBMITTING":
      return { label: "Enviando…" };
    case "ACCEPTED":
      return { label: "Enviado" };
    case "DELIVERED":
      return { label: "Entregado" };
    case "READ":
      return { label: "Leído" };
    case "REJECTED":
      return { label: "WhatsApp rechazó el mensaje.", tone: "problem" };
    case "FAILED_DEFINITIVE":
      return { label: "No se envió.", tone: "problem" };
    case "SUPPRESSED":
      return {
        label:
          suppressionReason === "human_handoff"
            ? "No enviado: el equipo tomó la conversación."
            : "No enviado: quedó descartado.",
      };
    default:
      return { label: UNCERTAIN, tone: "problem" };
  }
}

/** Why a manual reply cannot go out on this conversation's connection. */
export function connectionBlock({
  connectionLifecycle,
  connectionStatus,
}: Pick<ConversationSummary, "connectionLifecycle" | "connectionStatus">) {
  if (connectionLifecycle === "PAUSED") return "La conexión está pausada.";
  if (connectionLifecycle === "RETIRED") return "La conexión fue retirada.";
  if (connectionStatus !== "CONNECTED")
    return "La conexión de WhatsApp no está operativa.";
  return null;
}
