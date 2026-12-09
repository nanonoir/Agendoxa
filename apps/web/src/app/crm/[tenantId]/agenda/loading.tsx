import { Skeleton } from "@/components/skeleton";

// Shape of the agenda while it loads: header, day controls and one column
// per professional with a few bookings, as the lists draw.
const columns = [3, 2, 1];

export default function AgendaLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">Cargando la agenda…</span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-5 w-56" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-11 w-28" />
        <Skeleton className="h-11 w-16" />
        <Skeleton className="h-11 w-28" />
      </div>
      <div className="flex gap-3 overflow-hidden">
        {columns.map((count, index) => (
          <div
            key={index}
            className="w-4/5 shrink-0 space-y-2 sm:w-58 rounded-xl border border-border bg-surface p-3"
          >
            <Skeleton className="mb-3 h-5 w-20" />
            {Array.from({ length: count }, (_, row) => (
              <Skeleton key={row} className="h-20 w-full" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
