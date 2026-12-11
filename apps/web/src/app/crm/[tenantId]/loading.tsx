import { Skeleton } from "@/components/skeleton";

const rows = ["w-3/4", "w-1/2", "w-2/3", "w-5/12"];

// Fallback for any CRM page, Operation or Configuration, while its content
// loads. It renders inside the CRM layout, so the navigation stays usable.
// Generic on purpose: a section header and a panel of rows, the shape both
// lanes share. A section can add its own loading.tsx when it needs another.
export default function CrmLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">Cargando…</span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-5 w-full max-w-md" />
      </div>
      <div className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6">
        {rows.map((width) => (
          <div key={width} className="flex items-center gap-4">
            <Skeleton className="h-5 w-14 shrink-0" />
            <Skeleton className={`h-5 ${width}`} />
          </div>
        ))}
      </div>
    </div>
  );
}
