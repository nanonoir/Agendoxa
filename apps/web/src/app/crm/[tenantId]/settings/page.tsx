import Link from "next/link";
import { SectionHeader } from "@/components/section-header";
import { policyMockEnabled } from "@/lib/api/mock-booking-policies";

// Entry of the Configuration section: business data, services, resources,
// base hours and staff (FEF-01 §7.1). The only place where that data will be
// edited. Static until its screens exist.
export default async function SettingsPage({
  params,
}: PageProps<"/crm/[tenantId]/settings">) {
  const section = (
    <SectionHeader
      title="Configuración"
      description="Datos del negocio, servicios, recursos, horarios y personal. Sección en preparación."
    />
  );
  if (!policyMockEnabled()) return section;

  const { tenantId } = await params;
  return (
    <>
      {section}
      <Link
        className="self-start text-sm underline underline-offset-4"
        href={`/crm/${tenantId}/settings/policies`}
      >
        Políticas de reserva y asignación
      </Link>
    </>
  );
}
