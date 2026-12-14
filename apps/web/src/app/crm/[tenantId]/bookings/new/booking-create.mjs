import { createCrmBookingWithoutDepositRequestSchema } from "@agendoxa/shared";
import {
  ACTION_LABELS,
  GENERIC_ERROR,
} from "../../../../../lib/api/crm-errors.mjs";

// Pure logic of the OPE-02 manual booking form (CON-02 §7.5), kept apart for
// its tests: the request body, the Idempotency-Key of each attempt and what
// the person can do about each failure.

/**
 * @typedef {{
 *   customerId?: string,
 *   newCustomer?: { fullName: string, phone?: string },
 *   serviceId: string,
 *   resourceId: string,
 *   startAt: string,
 *   attendeeName?: string,
 *   acknowledgeBlockedCustomer?: boolean,
 * }} BookingFormInput
 * An empty `resourceId` means any professional: the API assigns one. With
 * `newCustomer` the API creates a minimal record (name, optional E.164 phone)
 * under bookings.create alone; it and `customerId` are never sent together.
 */

/**
 * The POST /bookings body, or the fields to fix. The CRM never sends a HOLD:
 * the API creates the booking directly, without a deposit in this form.
 * @param {BookingFormInput} input
 * @returns {{ ok: true, body: import("@agendoxa/shared").CreateCrmBookingWithoutDepositRequest }
 *   | { ok: false, fields: string[] }}
 * A new customer's invalid name or phone is named `fullName` or `phone`.
 */
export function bookingBody(input) {
  const attendeeName = input.attendeeName?.trim();
  const fresh = input.newCustomer;
  const phone = fresh?.phone?.trim();
  const parsed = createCrmBookingWithoutDepositRequestSchema.safeParse({
    customer: fresh
      ? {
          newCustomer: {
            fullName: fresh.fullName.trim(),
            ...(phone ? { phone } : {}),
          },
        }
      : { customerId: input.customerId ?? "" },
    serviceId: input.serviceId,
    resourceId: input.resourceId || null,
    startAt: input.startAt,
    ...(attendeeName ? { attendeeName } : {}),
    ...(input.acknowledgeBlockedCustomer
      ? { acknowledgeBlockedCustomer: true }
      : {}),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  const fields = parsed.error.issues.map(({ path }) =>
    String(path[0] === "customer" && fresh ? path.at(-1) : path[0]),
  );
  return { ok: false, fields: [...new Set(fields)] };
}

export const CUSTOMER_SEARCH_HINT =
  "Ingresá al menos 2 caracteres para buscar por nombre, o empezá con + para buscar por prefijo telefónico (ej. +5493794...).";

/**
 * The customer search to send, checked before calling the API with the rule
 * of `customerListQuerySchema` (2–100 characters): an empty search lists the
 * first customers, anything else out of range says why instead. The form
 * always shows CUSTOMER_SEARCH_HINT, which explains the + phone prefix.
 * @param {string} text
 * @returns {{ ok: true, query: string | undefined }
 *   | { ok: false, message: string }}
 */
export function customerSearch(text) {
  const query = text.trim();
  const length = Array.from(query).length;
  if (length === 0) return { ok: true, query: undefined };
  if (length < 2)
    return {
      ok: false,
      message: "Escribí al menos 2 caracteres para buscar.",
    };
  if (length > 100)
    return {
      ok: false,
      message: "La búsqueda no puede superar los 100 caracteres.",
    };
  return { ok: true, query };
}

/** @typedef {{ key: string, body: string }} Attempt */

/**
 * The attempt for a body: the same key while the body is unchanged and the
 * last answer was not stored (API-DM-10), a new key for a changed request.
 * A UUID has 36 characters of `[0-9a-f-]`, within the 16–128 key rule.
 * @param {Attempt | null} previous
 * @param {object} body
 * @param {() => string} [makeKey]
 * @returns {Attempt}
 */
export function attemptFor(
  previous,
  body,
  makeKey = () => crypto.randomUUID(),
) {
  const text = JSON.stringify(body);
  return previous && previous.body === text
    ? previous
    : { key: makeKey(), body: text };
}

/**
 * After a failure, keep the attempt only when the API did not store the
 * answer for its key (`resource_busy`, a 5xx or a network failure): the retry
 * then replays the booking if the first request did create it.
 * @param {Attempt} attempt
 * @param {{ retryWithSameKey?: boolean }} failure
 * @returns {Attempt | null}
 */
export const attemptAfter = (attempt, failure) =>
  failure.retryWithSameKey ? attempt : null;

/**
 * The slots to offer: those of the chosen professional, or each start once
 * when any professional will do. Sorted by start.
 * @param {{ resourceId: string, startAt: string }[]} items
 * @param {string} resourceId
 */
export function slotStarts(items, resourceId) {
  const starts = items
    .filter((slot) => !resourceId || slot.resourceId === resourceId)
    .map((slot) => slot.startAt);
  return [...new Set(starts)].sort((a, b) => Date.parse(a) - Date.parse(b));
}

/**
 * What to tell before sending, for the fields bookingBody names.
 * @param {string[]} fields
 */
export function fieldsCopy(fields) {
  if (fields.includes("fullName"))
    return "Escribí el nombre del cliente nuevo.";
  if (fields.includes("phone"))
    return "Ingresá un teléfono en formato E.164 (por ejemplo, +5491122334455) o dejalo vacío.";
  return "Elegí el cliente, el servicio y un horario libre.";
}

/**
 * @typedef {"acknowledge" | "pick-slot" | "pick-service" | "retry"
 *   | "use-existing" | "fix" | "sign-in" | "reload" | "none"} FailureAction
 */

/** @type {Record<string, [string, FailureAction, string]>} */
const refusals = {
  customer_blocked_requires_acknowledgement: [
    "Este cliente está bloqueado. Podés dar el turno igual: queda registrado como excepción y el bloqueo sigue.",
    "acknowledge",
    "Dar el turno igual",
  ],
  deposit_required: [
    "Este turno pide seña, y la seña todavía no se puede registrar desde este formulario. Elegí otro servicio.",
    "pick-service",
    "Elegir otro servicio",
  ],
  booking_lead_not_met: [
    "Ese horario está demasiado cerca: no cumple la anticipación mínima del negocio.",
    "pick-slot",
    "Elegir otro horario",
  ],
  slot_in_past: ["Ese horario ya pasó.", "pick-slot", "Elegir otro horario"],
  outside_open_hours: [
    "Ese horario queda fuera del horario de atención.",
    "pick-slot",
    "Elegir otro horario",
  ],
  slot_unavailable: [
    "Alguien tomó ese horario recién.",
    "pick-slot",
    "Elegir otro horario",
  ],
  resource_busy: [
    "El negocio está procesando otro cambio. Reintentá: no se va a duplicar el turno.",
    "retry",
    "Reintentar",
  ],
  phone_already_registered: [
    "Ese teléfono ya es de un cliente del negocio. Buscalo y dale el turno a esa ficha.",
    "use-existing",
    "Usar el cliente existente",
  ],
  idempotency_request_in_progress: [
    "Este turno todavía se está guardando. Esperá unos segundos y reintentá.",
    "retry",
    "Reintentar",
  ],
};

/**
 * Spanish copy and the action for a failed creation.
 * @param {import("../../../../../lib/api/bookings-contract.mjs").BookingFailure} failure
 * @returns {{ message: string, action: FailureAction, label: string }}
 */
export function createFailureCopy(failure) {
  switch (failure.kind) {
    case "validation":
      return {
        message: "Revisá los datos del turno.",
        action: "fix",
        label: "Revisar",
      };
    case "unauthenticated":
      return {
        message: "Tu sesión venció. Volvé a iniciar sesión para dar el turno.",
        action: "sign-in",
        label: "Iniciar sesión",
      };
    case "forbidden":
      return {
        message: "Tu rol no tiene permiso para dar turnos.",
        action: "none",
        label: "",
      };
    case "not_found":
      return {
        message:
          "El cliente, el servicio o el profesional ya no está disponible.",
        action: "reload",
        label: "Recargar los datos",
      };
    case "unavailable":
      return {
        message:
          "No pudimos confirmar el turno. Reintentá: si ya se había creado, no se duplica.",
        action: "retry",
        label: "Reintentar",
      };
  }
  const known = failure.reason && refusals[failure.reason];
  if (known) {
    const [message, action, label] = known;
    return { message, action, label };
  }
  // An unplanned refusal: never show its code, only what to do about it.
  return {
    message: GENERIC_ERROR,
    action: "reload",
    label: ACTION_LABELS.reload,
  };
}
