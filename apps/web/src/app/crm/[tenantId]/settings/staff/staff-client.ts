import {
  fetchCurrentSession,
  newIdempotencyKey,
  parseProblem,
  sameOriginRequest,
} from "@/lib/api/session-client";
import {
  staffErrorMessage,
  type StaffRequest,
  type StaffResult,
} from "@/lib/api/staff-request";

// Browser writes of the staff screen against the real API (CFG-05 on IAM-04),
// through the CRM's one same-origin transport. The CSRF token is read from the
// session right before the write and never stored. Each call is one attempt:
// nothing here retries or replays.

export type StaffOutcome = StaffResult & {
  /** A definite 401: the session is gone. */
  signedOut?: boolean;
};

/** Remembered between attempts of one create so that a retry cannot duplicate. */
export interface PendingKey {
  key: string;
  fingerprint: string;
}

const unknown = (message: string): StaffOutcome => ({
  kind: "error",
  message,
});

const signedOut = (): StaffOutcome => ({
  kind: "error",
  message: "Tu sesión terminó. Volvé a iniciar sesión.",
  signedOut: true,
});

/**
 * A create (the only POST) carries an `Idempotency-Key`. The key is kept while
 * the outcome is unknown, so the user's explicit retry of the same request is
 * the same operation, and dropped on any definite answer or when the request
 * changes, so the next intended attempt gets its own key.
 */
export async function writeStaffFromBrowser(
  tenantId: string,
  expectedUserId: string,
  request: Extract<StaffRequest, { ok: true }>,
  pending: { current: PendingKey | null },
): Promise<StaffOutcome> {
  const path = `/api/v1/tenants/${tenantId}${request.path}` as const;
  const fingerprint =
    request.method === "POST"
      ? JSON.stringify([expectedUserId, path, request.body])
      : null;
  if (pending.current?.fingerprint !== fingerprint) pending.current = null;

  const current = await fetchCurrentSession();
  if (current.kind === "unauthenticated") {
    pending.current = null;
    return signedOut();
  }
  if (current.kind !== "authenticated") {
    return unknown("No pudimos verificar tu sesión. Intentá de nuevo.");
  }
  // Client-only stale form check. The API still verifies the cookie and its
  // CSRF token together in case the session changes after this read.
  if (current.session.user.id !== expectedUserId) {
    pending.current = null;
    return unknown("La sesión cambió. Recargá la página antes de continuar.");
  }

  let idempotencyKey: string | undefined;
  if (fingerprint !== null) {
    pending.current ??= { key: newIdempotencyKey(), fingerprint };
    idempotencyKey = pending.current.key;
  }

  const response = await sameOriginRequest({
    method: request.method,
    path,
    csrfToken: current.session.csrfToken,
    json: request.body,
    idempotencyKey,
  });
  const uncertain = () =>
    unknown(
      idempotencyKey
        ? "No pudimos confirmar el resultado. Podés intentar de nuevo: no se creará dos veces."
        : "No pudimos confirmar el resultado. Recargá la pantalla para ver el estado actual.",
    );
  if (!response) return uncertain();

  if (response.ok) {
    pending.current = null;
    return { kind: "ok", message: request.success };
  }
  if (response.status === 401) {
    pending.current = null;
    return signedOut();
  }
  // A timeout or server error may leave the create committed but unconfirmed.
  const status = response.status;
  if (
    status === 503 ||
    (idempotencyKey && (status === 408 || (status >= 500 && status <= 599)))
  ) {
    return uncertain();
  }
  const reason = (await parseProblem(response))?.reason;
  if (reason === "idempotency_request_in_progress") return uncertain();

  pending.current = null;
  return {
    kind: "error",
    message: staffErrorMessage(status, reason),
  };
}
