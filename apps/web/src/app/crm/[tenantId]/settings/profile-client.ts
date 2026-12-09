import { tenantProfileSchema } from "@agendoxa/shared";
import {
  profileErrorMessage,
  type ProfileUpdate,
} from "@/lib/api/profile-request";
import {
  fetchCurrentSession,
  parseProblem,
  sameOriginRequest,
} from "@/lib/api/session-client";
import type { ProfileSaveResult } from "./save-business-profile";

// Browser PATCH of CFG-01 against the real API, through the CRM's one
// same-origin transport. The CSRF token is read right before the write and
// never stored. One attempt: nothing here retries or replays.

export type ProfileOutcome = ProfileSaveResult & {
  /** A definite 401: the session is gone. */
  signedOut?: boolean;
};

const signedOut = (): ProfileOutcome => ({
  kind: "error",
  message: "Tu sesión terminó. Volvé a iniciar sesión.",
  signedOut: true,
});

export async function writeProfileFromBrowser(
  tenantId: string,
  expectedUserId: string,
  update: ProfileUpdate,
): Promise<ProfileOutcome> {
  const current = await fetchCurrentSession();
  if (current.kind === "unauthenticated") return signedOut();
  if (current.kind !== "authenticated") {
    return {
      kind: "error",
      message: "No pudimos verificar tu sesión. Intentá de nuevo.",
    };
  }
  // Client-only stale form check; the API still verifies cookie and CSRF.
  if (current.session.user.id !== expectedUserId) {
    return {
      kind: "error",
      message: "La sesión cambió. Recargá la página antes de continuar.",
    };
  }

  const response = await sameOriginRequest({
    method: "PATCH",
    path: `/api/v1/tenants/${tenantId}`,
    csrfToken: current.session.csrfToken,
    json: update,
  });
  const uncertain: ProfileOutcome = {
    kind: "error",
    message:
      "No pudimos confirmar el resultado. Recargá la pantalla para ver el estado actual.",
  };
  if (!response) return uncertain;
  if (response.ok) {
    const parsed = tenantProfileSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    return parsed.success && parsed.data.id === tenantId
      ? { kind: "saved", profile: parsed.data }
      : uncertain;
  }
  if (response.status === 401) return signedOut();
  // A timeout or 5xx (503 included) does not say whether the write happened.
  if (response.status === 408 || response.status >= 500) return uncertain;
  const reason = (await parseProblem(response))?.reason;
  return {
    kind: "error",
    message: profileErrorMessage(response.status, reason),
  };
}
