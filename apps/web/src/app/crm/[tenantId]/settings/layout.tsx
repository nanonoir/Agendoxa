import Link from "next/link";
import { calendarMockEnabled } from "@/lib/api/mock-calendars";

export default async function SettingsLayout({
  children,
  params,
}: LayoutProps<"/crm/[tenantId]/settings">) {
  if (!calendarMockEnabled()) return children;
  const { tenantId } = await params;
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
