import Link from "next/link";
import { redirect } from "next/navigation";
import { SectionHeader } from "@/components/section-header";
import { CrmTemporaryUnavailable } from "@/features/access/crm-access-gate";
import { SessionControls } from "@/features/access/session-controls";
import { getCurrentSession } from "@/lib/api/session";

// Business selection entry (FEF-01 §7.1, CU-17 step 2):
// - 0 active memberships: clear message, no tenant data;
// - 1 active membership: straight to /crm/[tenantId], skipping this page;
// - N active memberships: lists them and navigates to /crm/[tenantId].
// Choosing a business selects context; it never authorizes (CU-17 A3).
export default async function SelectBusinessPage() {
  const sessionResult = await getCurrentSession();

  if (sessionResult.kind === "unauthenticated") {
    redirect(sessionResult.hadCookie ? "/login?reason=expired" : "/login");
  }

  if (sessionResult.kind === "unavailable") {
    return <CrmTemporaryUnavailable retryHref="/select-business" />;
  }

  const { session } = sessionResult;

  if (session.memberships.length === 1) {
    redirect(`/crm/${session.memberships[0]!.tenantId}`);
  }

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-6 px-4 py-12">
      <SectionHeader
        title="Elegí un negocio"
        description={`Sesión iniciada como ${session.user.fullName} (${session.user.email}).`}
      />

      {session.memberships.length === 0 ? (
        <section
          role="status"
          className="animate-enter space-y-3 rounded-xl border border-border bg-surface p-5 text-sm"
        >
          <p className="font-semibold text-foreground">
            Tu cuenta no está vinculada a ningún negocio activo.
          </p>
          <p className="text-muted">
            Tu sesión está abierta, pero necesitás una membresía activa para
            entrar al CRM. Contactá a un administrador del negocio si creés que
            deberías tener acceso.
          </p>
        </section>
      ) : (
        <ul
          aria-label="Negocios disponibles"
          className="animate-enter space-y-3"
        >
          {session.memberships.map((membership) => (
            <li key={membership.membershipId}>
              <Link
                href={`/crm/${membership.tenantId}`}
                className="press flex min-h-14 items-center justify-between gap-4 rounded-xl border border-border bg-surface px-5 py-4 transition-colors hover:border-accent"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-foreground">
                    {membership.tenantName}
                  </p>
                  <p className="truncate font-mono text-xs text-muted">
                    {membership.tenantSlug}
                  </p>
                </div>
                <span className="shrink-0 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-muted">
                  {membership.roleName}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <section
        aria-label="Opciones de sesión"
        className="rounded-xl border border-border bg-surface p-5"
      >
        <SessionControls csrfToken={session.csrfToken} />
      </section>
    </main>
  );
}
