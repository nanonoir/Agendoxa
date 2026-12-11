import type { TenantContextView } from "@agendoxa/shared";
import { redirect } from "next/navigation";
import {
  CrmTemporaryUnavailable,
  CrmTenantAccessDenied,
  CrmTenantForbidden,
} from "@/features/access/crm-access-gate";
import { agendaMockEnabled } from "@/lib/api/agenda";
import { bookingsMockEnabled } from "@/lib/api/bookings";
import { customersMockEnabled } from "@/lib/api/customers";
import {
  getCurrentSession,
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
} from "@/lib/api/session";
import { CrmNav } from "./crm-nav";

const CONFIGURATION_PERMISSIONS = new Set([
  "tenant.manage",
  "catalog.manage",
  "policies.manage",
  "availability.manage",
]);

// Usability only: hiding Configuración never replaces backend permission
// checks (API-DM-08). Admin or any configuration-management permission shows it.
function canShowSettingsNav(context: TenantContextView): boolean {
  if (context.role.systemKey === "ADMIN") return true;
  return context.permissions.some((permission) =>
    CONFIGURATION_PERMISSIONS.has(permission),
  );
}

// Usability only, like Configuración. Remove agendaMockEnabled() when
// RES-03 (#92) ships GET /agenda: until then the page only runs on the mock.
function canShowAgendaNav(context: TenantContextView | null): boolean {
  if (!agendaMockEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

// Same rule for OPE-02's bookings until RES-03 (#92) ships GET /bookings.
function canShowBookingsNav(context: TenantContextView | null): boolean {
  if (!bookingsMockEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

function canShowCustomersNav(context: TenantContextView | null): boolean {
  if (!customersMockEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

// The CRM's single private layout, shared by both lanes (FEF-01 §7.1):
// Operation at /crm/[tenantId] and Configuration under /crm/[tenantId]/settings.
// Protects access with `GET /session` and `GET /tenants/{tenantId}/me` without
// changing the URL. Selecting a tenantId in the URL never authorizes (CU-17 A3).
export default async function CrmLayout({
  children,
  params,
}: LayoutProps<"/crm/[tenantId]">) {
  // The segment arrives as it appears in the URL (still percent-encoded), so
  // it is reused as is; encoding it again would change the link.
  const { tenantId } = await params;
  const base = `/crm/${tenantId}`;

  if (isLegacyUnauthenticatedDemo()) {
    return (
      <div className="flex flex-1 flex-col">
        <CrmNav
          base={base}
          showAgenda={canShowAgendaNav(null)}
          showBookings={canShowBookingsNav(null)}
          showCustomers={canShowCustomersNav(null)}
        />
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8">
          {children}
        </main>
      </div>
    );
  }

  const sessionResult = await getCurrentSession();
  if (sessionResult.kind === "unauthenticated") {
    redirect(sessionResult.hadCookie ? "/login?reason=expired" : "/login");
  }
  if (sessionResult.kind === "unavailable") {
    return <CrmTemporaryUnavailable retryHref={base} />;
  }

  const { session } = sessionResult;
  const accessResult = await getTenantAccess(tenantId);

  if (accessResult.kind === "unauthenticated") {
    redirect("/login?reason=expired");
  }
  if (accessResult.kind === "unavailable") {
    return <CrmTemporaryUnavailable retryHref={base} />;
  }
  if (accessResult.kind === "not_found") {
    return <CrmTenantAccessDenied session={session} />;
  }
  if (accessResult.kind === "forbidden") {
    return <CrmTenantForbidden session={session} />;
  }

  const { context } = accessResult;
  const activeMembership = session.memberships.find(
    (membership) => membership.tenantId === context.tenantId,
  );

  return (
    <div className="flex flex-1 flex-col">
      <CrmNav
        base={base}
        showAgenda={canShowAgendaNav(context)}
        showBookings={canShowBookingsNav(context)}
        showCustomers={canShowCustomersNav(context)}
        showSettings={canShowSettingsNav(context)}
        session={{
          userFullName: session.user.fullName,
          tenantName: activeMembership?.tenantName ?? null,
          roleName: context.role.name,
          canSwitchBusiness: session.memberships.length > 1,
          csrfToken: session.csrfToken,
        }}
      />
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8">
        {children}
      </main>
    </div>
  );
}
