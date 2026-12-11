import Link from "next/link";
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
  if (!calendarMockEnabled()) {
    if (isLegacyUnauthenticatedDemo()) return children;
    const access = await getTenantAccess(tenantId);
    if (
      access.kind !== "ok" ||
      !access.context.permissions.includes("schedule.view")
    )
      return children;
  }
  const base = `/crm/${tenantId}/settings`;
  return (
    <>
      <nav
        aria-label="Secciones de configuración"
        className="flex flex-wrap gap-x-4 gap-y-2 text-sm"
      >
        <Link className="underline underline-offset-4" href={base}>
          General
        </Link>
        <Link
          className="underline underline-offset-4"
          href={`${base}/calendars`}
        >
          Horarios y calendarios
        </Link>
      </nav>
      {children}
    </>
  );
}
