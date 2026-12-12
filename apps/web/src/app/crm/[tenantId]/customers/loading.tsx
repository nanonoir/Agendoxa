import { SectionHeader } from "@/components/section-header";
import { Skeleton } from "@/components/skeleton";

export default function CustomersLoading() {
  return (
    // Same width as the page (data-crm-wide).
    <div data-crm-wide className="flex flex-col gap-6">
      <SectionHeader
        title="Clientes"
        description="Buscá clientes del negocio, consultá indicadores y gestioná restricciones."
      />
      <div
        role="status"
        aria-label="Cargando clientes"
        className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6"
      >
        <div className="flex flex-wrap gap-2">
          <Skeleton className="h-13 min-w-52 flex-1" />
          <Skeleton className="h-13 w-28" />
        </div>
        <div className="space-y-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className="space-y-2 rounded-lg border border-border bg-background p-4"
            >
              <Skeleton className="h-5 w-44" />
              <Skeleton className="h-4 w-36" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
