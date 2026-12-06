import { SectionHeader } from "@/components/section-header";

// Entry of the Configuration section: business data, services, resources,
// base hours and staff (FEF-01 §7.1). The only place where that data will be
// edited. Static until its screens exist.
export default function SettingsPage() {
  return (
    <SectionHeader
      title="Configuración"
      description="Datos del negocio, servicios, recursos, horarios y personal. Sección en preparación."
    />
  );
}
