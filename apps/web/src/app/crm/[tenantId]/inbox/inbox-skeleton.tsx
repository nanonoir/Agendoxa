import { Skeleton } from "@/components/skeleton";

/** Placeholder of the conversation list while it loads. */
export function InboxSkeleton() {
  return (
    <div
      role="status"
      aria-label="Cargando conversaciones"
      className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]"
    >
      <div className="space-y-2">
        <Skeleton className="h-11 w-36" />
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className="space-y-2 rounded-xl border border-border bg-surface p-4"
          >
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-36" />
          </div>
        ))}
      </div>
      <div className="hidden space-y-3 rounded-xl border border-border bg-surface p-6 lg:block">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-64" />
      </div>
    </div>
  );
}
