import type { SessionView } from "@agendoxa/shared";
import Link from "next/link";
import { SectionHeader } from "@/components/section-header";
import { SessionControls } from "./session-controls";

/**
 * Shown when `GET /session` or `GET /me` returns `503` or fails at the network
 * boundary. Denies private CRM access without signing out or clearing cookies
 * (CON-02 §7.1 / CU-17 A7).
 */
export function CrmTemporaryUnavailable({ retryHref }: { retryHref?: string }) {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-5 px-4 py-12">
      <SectionHeader
        title="No pudimos confirmar tu sesión"
        description="El servicio no está disponible temporalmente. Tu sesión no se cerró."
      />
      <section
        role="alert"
        className="space-y-4 rounded-xl border border-border bg-surface p-5 text-sm"
      >
        <p className="text-muted">
          Por seguridad no mostramos datos del negocio hasta confirmar el acceso
          con el servidor. Intentá recargar en unos instantes.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {retryHref ? (
            <a
              href={retryHref}
              className="press inline-flex min-h-11 items-center rounded-md bg-accent px-4 font-semibold text-background"
            >
              Reintentar
            </a>
          ) : (
            <form method="get">
              <button
                type="submit"
                className="press min-h-11 rounded-md bg-accent px-4 font-semibold text-background"
              >
                Reintentar
              </button>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

/**
 * Shown when `GET /tenants/{tenantId}/me` returns `404`: either the business
 * does not exist or the user lacks an active membership (CU-17 A2/A3).
 * Never distinguishes between the two; keeps the global session active.
 */
export function CrmTenantAccessDenied({ session }: { session: SessionView }) {
  const hasBusinesses = session.memberships.length > 0;
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-5 px-4 py-12">
      <SectionHeader
        title="Sin acceso a este negocio"
        description="No tenés una membresía activa en este negocio o la dirección no corresponde a un negocio accesible."
      />
      <section
        role="alert"
        className="space-y-4 rounded-xl border border-border bg-surface p-5 text-sm"
      >
        <p className="text-muted">
          Sesión activa como{" "}
          <span className="font-medium text-foreground">
            {session.user.fullName}
          </span>{" "}
          (<span className="font-mono">{session.user.email}</span>). Elegir un
          negocio por URL no otorga permisos.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/select-business"
            className="press inline-flex min-h-11 items-center rounded-md bg-accent px-4 font-semibold text-background"
          >
            {hasBusinesses ? "Ir a mis negocios" : "Ver estado de la cuenta"}
          </Link>
        </div>
        <div className="border-t border-border pt-4">
          <SessionControls csrfToken={session.csrfToken} />
        </div>
      </section>
    </main>
  );
}

/**
 * Shown when `GET /me` returns `403` (valid membership without access).
 * Never translates to logout (API-DM-09).
 */
export function CrmTenantForbidden({ session }: { session: SessionView }) {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-5 px-4 py-12">
      <SectionHeader
        title="Acceso denegado"
        description="Tu rol actual en este negocio no tiene permiso para ver esta vista."
      />
      <section
        role="alert"
        className="space-y-4 rounded-xl border border-border bg-surface p-5 text-sm"
      >
        <p className="text-muted">
          Tu sesión sigue activa como{" "}
          <span className="font-medium text-foreground">
            {session.user.fullName}
          </span>
          .
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/select-business"
            className="press inline-flex min-h-11 items-center rounded-md bg-accent px-4 font-semibold text-background"
          >
            Cambiar de negocio
          </Link>
        </div>
        <div className="border-t border-border pt-4">
          <SessionControls csrfToken={session.csrfToken} />
        </div>
      </section>
    </main>
  );
}
