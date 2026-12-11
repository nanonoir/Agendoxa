import { Skeleton } from "@/components/skeleton";

// Shape of a booking while it loads: back link, header, data and history.
export default function BookingDetailLoading() {
  return (
    <div role="status" className="flex flex-col gap-4">
      <span className="sr-only">Cargando la reserva…</span>
      <Skeleton className="h-5 w-24" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-5 w-full max-w-sm" />
      </div>
      {[8, 3].map((rows) => (
        <div
          key={rows}
          className="space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6"
        >
          <Skeleton className="h-6 w-40" />
          {Array.from({ length: rows }, (_, row) => (
            <Skeleton key={row} className="h-5 w-full max-w-md" />
          ))}
        </div>
      ))}
    </div>
  );
}
