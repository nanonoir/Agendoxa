// Pure reading of a booking's history (CON-02 §7.5), kept apart for its
// tests: labels, chronological order and the never-empty rule.

/** @type {Record<string, string>} */
const eventLabels = {
  CREATED: "Reserva creada",
  EVIDENCE_RECEIVED: "Comprobante recibido",
  DEPOSIT_MET: "Seña cubierta",
  RESCHEDULED: "Reprogramada",
  CANCELLED: "Cancelada",
  EXPIRED: "Vencida",
  OUTCOME_RECORDED: "Resultado registrado",
  OUTCOME_CORRECTED: "Resultado corregido",
  LATE_CHANGE_ADMIN_EXCEPTION: "Excepción de Admin por cambio tardío",
};

/**
 * `eventType` is free text (ERD BookingEvent): a value this screen does not
 * know yet is shown as a generic change, never as an error.
 * @param {string} eventType
 */
export const eventLabel = (eventType) =>
  Object.hasOwn(eventLabels, eventType)
    ? eventLabels[eventType]
    : "Cambio en la reserva";

// A cancellation without a written reason records its cause instead.
/** @type {Record<string, string>} */
const causeLabels = {
  CUSTOMER_REQUEST: "Pedido del cliente",
  BUSINESS_OPERATIONAL: "Decisión del negocio",
};

/** @param {string} reason */
export const eventReasonLabel = (reason) => causeLabels[reason] ?? reason;

/** @type {Record<string, string>} */
const actorLabels = {
  MEMBER: "Personal del negocio",
  CUSTOMER: "Cliente",
  AI: "Agente de IA",
  SYSTEM: "Sistema",
};

/** @param {string} actorKind */
export const actorLabel = (actorKind) => actorLabels[actorKind] ?? "Otro";

/** @param {string | null} kind */
export const lateChangeLabel = (kind) =>
  kind === "LATE_CANCELLATION"
    ? "Cancelación tardía"
    : kind === "LATE_RESCHEDULE"
      ? "Reprogramación tardía"
      : null;

/**
 * The history oldest first. The API already orders it; the stable sort only
 * guards the order and keeps ties as received. An empty history breaks the
 * contract (the CREATED event always exists), so it is an error, not an
 * empty state.
 * @template {{ occurredAt: string }} T
 * @param {readonly T[]} events
 * @returns {{ kind: "ok", events: T[] } | { kind: "contract" }}
 */
export function readHistory(events) {
  if (events.length === 0) return { kind: "contract" };
  return {
    kind: "ok",
    events: [...events].sort(
      (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
    ),
  };
}

/**
 * Minimum notice as hours and minutes.
 * @param {number} minutes
 */
export function noticeLabel(minutes) {
  if (minutes === 0) return "Sin aviso mínimo";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""]
    .filter(Boolean)
    .join(" ");
}
