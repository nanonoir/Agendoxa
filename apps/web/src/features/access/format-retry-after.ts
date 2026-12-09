import type { SessionView } from "@agendoxa/shared";

/**
 * Post-sign-in destination according to CU-17 step 2:
 * - 1 active membership: straight into `/crm/[tenantId]`
 * - 0 or >= 2 active memberships: `/select-business`
 */
export function sessionDestination(session: SessionView): string {
  if (session.memberships.length === 1) {
    return `/crm/${session.memberships[0]!.tenantId}`;
  }
  return "/select-business";
}

export function formatRetryAfter(seconds: number | null): string {
  if (seconds === null || seconds <= 0) {
    return "unos minutos";
  }
  if (seconds < 60) {
    return seconds === 1 ? "1 segundo" : `${seconds} segundos`;
  }
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
}
