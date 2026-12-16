import { Skeleton } from "@/components/skeleton";

/** Placeholder of the two-pane inbox while the conversations load. */
export function InboxSkeleton() {
  return (
    <div
      role="status"
      aria-label="Cargando conversaciones"
      className="grid overflow-hidden rounded-2xl border border-border bg-surface lg:h-[calc(100dvh-13rem)] lg:min-h-[34rem] lg:grid-cols-[23rem_minmax(0,1fr)]"
    >
      <div className="border-border lg:border-r">
        <div className="space-y-3 border-b border-border p-3">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-7 w-64" />
        </div>
        {Array.from({ length: 5 }, (_, index) => (
          <div
            key={index}
            className="flex gap-3 border-b border-border px-3 py-3"
          >
            <Skeleton className="size-11 shrink-0 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-4 w-24 rounded-full" />
            </div>
          </div>
        ))}
      </div>
      <div className="hidden bg-background lg:block" />
    </div>
  );
}
