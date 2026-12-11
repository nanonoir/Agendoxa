import { SectionHeader } from "@/components/section-header";

// Entry of the Operation section: agenda, bookings, customer service,
// transfer review, payments and cash (FEF-01 §7.1). Static until its screens
// exist.
export default function OperationPage() {
  return (
    <SectionHeader
      title="Operación"
      description="Agenda, turnos, atención a clientes, transferencias, pagos y caja. Sección en preparación."
    />
  );
}
