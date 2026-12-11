import { Skeleton } from "@/components/skeleton";

// Shape of the bookings list while it loads: header, filters and a few rows,
// at the page's widths.
export default function BookingsLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">Cargando las reservas…</span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-5 w-full max-w-md" />
      </div>
      <div className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6">
        <div className="flex flex-wrap gap-2">
          {["w-28", "w-24", "w-36", "w-32"].map((width) => (
            <Skeleton key={width} className={`h-11 ${width}`} />
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
      </div>
      <div className="space-y-2">
        {[0, 1, 2, 3].map((row) => (
          <div
            key={row}
            className="space-y-2 rounded-lg border border-border bg-surface p-4"
          >
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-5 w-52" />
          </div>
        ))}
      </div>
    </div>
  );
}
