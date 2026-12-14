// Pure rules of the booking detail's commands (RES-04), kept apart for their
// tests. They mirror the API (CancelBooking, BookingOutcomes) only to decide
// what to offer: the API checks state, time and permission again.

const MINUTE_MS = 60_000;
/** A no-show is recorded from 15 minutes after the start (BookingOutcomes). */
export const NO_SHOW_GRACE_MINUTES = 15;

/**
 * @typedef {{
 *   canCancel: boolean,
 *   canRecordOutcome: boolean,
 *   canCorrectOutcome: boolean,
 * }} LifecyclePermissions
 * @typedef {{
 *   status: string,
 *   startAt: string,
 *   holdExpiresAt: string | null,
 *   pendingOperationalClose: boolean,
 * }} LifecycleBooking
 * @typedef {{
 *   cancel: null | { customerRequest: boolean, late: boolean },
 *   record: boolean,
 *   correctTo: "COMPLETED" | "NO_SHOW" | null,
 * }} LifecycleActions
 */

/**
 * The commands to offer for a booking at `now`.
 * - Cancel: a CONFIRMED or PENDING_PAYMENT_REVIEW booking, or a HOLD still
 *   retained before its start. A customer request only before the start; the
 *   business can still cancel after it, with a reason. A customer request
 *   inside the notice window is late and needs the consequence accepted.
 * - Record: a CONFIRMED booking once it started (or the API already reports
 *   it pending close).
 * - Correct: a COMPLETED or NO_SHOW booking, to the other outcome.
 * @param {LifecycleBooking} booking
 * @param {number} noticeMinutes
 * @param {LifecyclePermissions} permissions
 * @param {number} now
 * @returns {LifecycleActions}
 */
export function bookingActions(booking, noticeMinutes, permissions, now) {
  const start = Date.parse(booking.startAt);
  const started = now >= start;
  const hold = booking.status === "HOLD";
  const retained =
    hold &&
    booking.holdExpiresAt !== null &&
    now < Date.parse(booking.holdExpiresAt) &&
    !started;
  const cancellable =
    booking.status === "CONFIRMED" ||
    booking.status === "PENDING_PAYMENT_REVIEW" ||
    retained;
  return {
    cancel:
      permissions.canCancel && cancellable
        ? {
            customerRequest: !started,
            late: !hold && !started && now > start - noticeMinutes * MINUTE_MS,
          }
        : null,
    record:
      permissions.canRecordOutcome &&
      booking.status === "CONFIRMED" &&
      (started || booking.pendingOperationalClose),
    correctTo: !permissions.canCorrectOutcome
      ? null
      : booking.status === "COMPLETED"
        ? "NO_SHOW"
        : booking.status === "NO_SHOW"
          ? "COMPLETED"
          : null,
  };
}

/** @param {"COMPLETED" | "NO_SHOW"} outcome */
export const outcomeLabel = (outcome) =>
  outcome === "COMPLETED" ? "Asistió" : "Ausente";

/**
 * @typedef {"cancel" | "record" | "correct"} LifecycleCommand
 * @typedef {{
 *   kind: "ok" | "error",
 *   message: string,
 *   retrySameRequest?: boolean,
 *   lateChange?: boolean,
 *   fieldErrors?: Record<string, string>,
 * }} LifecycleResult
 */

/**
 * @param {LifecycleCommand} command
 * @param {{ status: string, requiredDeposit: string | null }} booking
 * @returns {LifecycleResult}
 */
export function lifecycleSuccess(command, booking) {
  const outcome = booking.status === "NO_SHOW" ? "ausente" : "asistió";
  const message =
    command === "cancel"
      ? `Reserva cancelada: el horario quedó libre.${
          booking.requiredDeposit ? " Revisá qué hacer con la seña." : ""
        }`
      : command === "record"
        ? `Resultado registrado: ${outcome}.`
        : `Resultado corregido: ${outcome}.`;
  return { kind: "ok", message };
}

const denied = {
  cancel: "cancelar reservas",
  record: "registrar resultados",
  correct: "corregir resultados",
};

/** @type {Record<string, string>} */
const refusals = {
  state_changed:
    "La reserva cambió mientras tanto o su estado ya no lo permite. Recargá la página para ver cómo quedó.",
  too_early_for_outcome: `Todavía no se puede registrar el resultado: la asistencia se registra desde el inicio del turno y la ausencia, ${NO_SHOW_GRACE_MINUTES} minutos después del inicio.`,
  late_change_requires_acceptance:
    "Es una cancelación tardía: faltan menos horas que el aviso mínimo. Para continuar, confirmá que el cliente acepta la consecuencia y volvé a enviar.",
  idempotency_key_reused:
    "Este envío ya se usó con otros datos. Volvé a enviar el formulario.",
};

/**
 * A failed command, in Spanish, by what the person can do about it.
 * @param {import("../../../../lib/api/bookings-contract.mjs").BookingFailure} failure
 * @param {LifecycleCommand} command
 * @returns {LifecycleResult}
 */
export function lifecycleFailure(failure, command) {
  /** @param {string} message @param {Partial<LifecycleResult>} [extra] */
  const fail = (message, extra) => ({
    kind: /** @type {const} */ ("error"),
    message,
    ...extra,
  });
  switch (failure.kind) {
    case "unauthenticated":
      return fail(
        "Tu sesión venció. Volvé a iniciar sesión y repetí la operación.",
      );
    case "forbidden":
      return fail(`Tu rol no tiene permiso para ${denied[command]}.`);
    case "not_found":
      return fail("La reserva ya no existe o no pertenece a este negocio.");
    case "validation":
      return failure.errors.some(({ path }) => path === "/reason")
        ? fail("Revisá el motivo.", {
            fieldErrors: {
              reason: "Ingresá un motivo de entre 1 y 500 caracteres.",
            },
          })
        : fail("Revisá los datos del formulario y volvé a enviar.");
    case "unavailable":
      return fail(
        "No pudimos confirmar el resultado. Reintentá el mismo envío para recuperarlo.",
        { retrySameRequest: true },
      );
    case "refused":
      if (failure.retryWithSameKey)
        return fail(
          "La operación sigue en curso o la agenda está ocupada. Esperá un momento y reintentá el mismo envío.",
          { retrySameRequest: true },
        );
      return fail(
        (failure.reason && refusals[failure.reason]) ??
          `No se pudo completar la operación (${failure.reason ?? failure.code}).`,
        failure.reason === "late_change_requires_acceptance"
          ? { lateChange: true }
          : undefined,
      );
  }
}
