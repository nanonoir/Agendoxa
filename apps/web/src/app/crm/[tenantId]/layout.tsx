import "./crm.css";
import { cookies } from "next/headers";
import type { TenantContextView } from "@agendoxa/shared";
import { redirect } from "next/navigation";
import {
  CrmTemporaryUnavailable,
  CrmTenantAccessDenied,
  CrmTenantForbidden,
} from "@/features/access/crm-access-gate";
import { agendaEnabled } from "@/lib/api/agenda";
import { bookingsEnabled } from "@/lib/api/bookings";
import { customersEnabled } from "@/lib/api/customers";
import { inboxEnabled } from "@/lib/api/inbox";
import {
  getCurrentSession,
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
} from "@/lib/api/session";
import { CrmLocaleProvider } from "./crm-locale-provider";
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

function canShowAgendaNav(context: TenantContextView | null): boolean {
  if (!agendaEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

function canShowBookingsNav(context: TenantContextView | null): boolean {
  if (!bookingsEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

// The demo without login has no notices: they need a real session.
function canShowNoticesNav(context: TenantContextView): boolean {
  return bookingsEnabled() && context.permissions.includes("schedule.view");
}

function canShowCustomersNav(context: TenantContextView | null): boolean {
  if (!customersEnabled()) return false;
  return context === null || context.permissions.includes("schedule.view");
}

// The CRM's single private layout, shared by both lanes (FEF-01 §7.1):
// <main> keeps a narrow reading width; a page that renders an element with
// `data-crm-wide` (the agenda) takes the full width from lg, with 32px margins.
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
  const preference = (await cookies()).get("crm-theme")?.value;
  const theme =
    preference === "light" || preference === "dark" ? preference : "system";
  const base = `/crm/${tenantId}`;

  if (isLegacyUnauthenticatedDemo()) {
    return (
      <CrmLocaleProvider>
        <div
          data-crm-theme={theme}
          className="flex flex-1 flex-col bg-background text-foreground"
        >
          <CrmNav
            base={base}
            showAgenda={canShowAgendaNav(null)}
            showBookings={canShowBookingsNav(null)}
            showCustomers={canShowCustomersNav(null)}
          />
          <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 pt-8 pb-28 lg:pb-12 lg:has-data-crm-wide:max-w-none lg:has-data-crm-wide:px-8">
            {children}
          </main>
        </div>
      </CrmLocaleProvider>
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
    <CrmLocaleProvider>
      <div
        data-crm-theme={theme}
        className="flex flex-1 flex-col bg-background text-foreground"
      >
        <CrmNav
          base={base}
          showAgenda={canShowAgendaNav(context)}
          showBookings={canShowBookingsNav(context)}
          showCustomers={canShowCustomersNav(context)}
          showNotices={canShowNoticesNav(context)}
          showInbox={
            inboxEnabled() &&
            context.permissions.includes("messaging.conversations.read")
          }
          showSettings={canShowSettingsNav(context)}
          session={{
            userFullName: session.user.fullName,
            tenantName: activeMembership?.tenantName ?? null,
            roleName: context.role.name,
            canSwitchBusiness: session.memberships.length > 1,
            csrfToken: session.csrfToken,
          }}
        />
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 pt-8 pb-28 lg:pb-12 lg:has-data-crm-wide:max-w-none lg:has-data-crm-wide:px-8">
          {children}
        </main>
      </div>
    </CrmLocaleProvider>
  );
}
