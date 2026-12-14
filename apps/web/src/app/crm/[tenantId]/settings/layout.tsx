import { SettingsNav } from "./SettingsNav";
import { policyMockEnabled } from "@/lib/api/mock-booking-policies";
import { catalogMockEnabled } from "@/lib/api/mock-catalog";
import { staffMockEnabled } from "@/lib/api/mock-staff-access";
import { whatsappMockEnabled } from "@/lib/api/mock-whatsapp-settings";
import { whatsappDemoTenants } from "@/lib/api/whatsapp-contract.mjs";
import { calendarMockEnabled } from "@/lib/api/mock-calendars";
import {
  getTenantAccess,
  isLegacyUnauthenticatedDemo,
} from "@/lib/api/session";

export default async function SettingsLayout({
  children,
  params,
}: LayoutProps<"/crm/[tenantId]/settings">) {
  const { tenantId } = await params;
  const demo = isLegacyUnauthenticatedDemo();
  const access = demo ? null : await getTenantAccess(tenantId);
  const schedule =
    access?.kind === "ok" &&
    access.context.permissions.includes("schedule.view");
  const sections = {
    catalog: catalogMockEnabled() || schedule,
    calendars: calendarMockEnabled() || schedule,
    policies: policyMockEnabled() || schedule,
    staff: staffMockEnabled() || !demo,
    // Mock demo tenant, or the real API for roles that can read connections.
    whatsapp:
      (whatsappMockEnabled() &&
        Object.values(whatsappDemoTenants).some((id) => id === tenantId)) ||
      (access?.kind === "ok" &&
        access.context.permissions.includes("messaging.connections.read")),
  };
  const base = `/crm/${tenantId}/settings`;
  return (
    <div
      data-crm-wide
      className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5"
    >
      <SettingsNav base={base} sections={sections} />
      {children}
    </div>
  );
}
