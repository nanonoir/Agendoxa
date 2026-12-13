import { SectionHeader } from "@/components/section-header";
import { Skeleton } from "@/components/skeleton";

export default function CustomerDetailLoading() {
  return (
    // Same width as the page (data-crm-wide).
    <div data-crm-wide className="flex flex-col gap-6">
      <SectionHeader
        title="Ficha de cliente"
        description="Cargando datos, indicadores, restricciones e historial de reservas…"
      />
      <div
        role="status"
        aria-label="Cargando ficha del cliente"
        className="space-y-4"
      >
        <div className="space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-24 w-full" />
        </div>
        <div className="space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    </div>
  );
}
