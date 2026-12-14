// The one place that decides what the CRM tells a person when something
// fails. Screens never render what the API or a library said: each failure
// becomes Spanish copy written here or next to the screen, and anything
// unknown becomes the generic message below.

/** For a failure nobody planned a message for. */
export const GENERIC_ERROR =
  "No pudimos completar la operación. Probá de nuevo y, si sigue igual, recargá la página.";

/** The outcome of a write is not known: it may or may not have happened. */
export const UNCERTAIN_ERROR =
  "No pudimos confirmar el resultado. Reintentá el mismo envío para recuperarlo.";

/** The visible label of what a person can do about a failure. */
export const ACTION_LABELS = {
  retry: "Reintentar",
  reload: "Recargar la página",
  signIn: "Iniciar sesión",
};

/**
 * What to tell about an HTTP status and stable `reason` the API did not map
 * to a message of its own. Never includes the status or the reason.
 * @param {number | undefined} status
 * @returns {{ message: string, action: "retry" | "reload" | "none" }}
 */
export function describeStatus(status) {
  if (status === 401)
    return {
      message: "Tu sesión venció. Volvé a iniciar sesión.",
      action: "none",
    };
  if (status === 403)
    return {
      message: "Tu rol no tiene permiso para hacer esto.",
      action: "none",
    };
  if (status === 404)
    return {
      message: "Lo que buscás ya no está disponible. Recargá la página.",
      action: "reload",
    };
  if (status === 409)
    return {
      message:
        "Los datos cambiaron mientras tanto. Recargá la página y volvé a intentar.",
      action: "reload",
    };
  if (status === 400 || status === 422)
    return {
      message: "Revisá los datos ingresados e intentá de nuevo.",
      action: "none",
    };
  if (status === 429)
    return {
      message:
        "Hay demasiados pedidos seguidos. Esperá un momento y reintentá.",
      action: "retry",
    };
  return { message: GENERIC_ERROR, action: "retry" };
}

/** A failed read, by status: what to tell for a screen that could not load. */
export function loadFailureMessage(subject) {
  return `No pudimos cargar ${subject}. Probá de nuevo en unos segundos.`;
}
