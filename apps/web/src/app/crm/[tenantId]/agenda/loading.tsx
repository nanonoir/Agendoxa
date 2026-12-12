import { Skeleton } from "@/components/skeleton";

// Shape of the agenda while it loads: header with day controls and
// counters, then three professional cards. From lg they are equal timeline
// columns with blocks at uneven heights, as the page draws them.
const columns = [
  [
    ["lg:top-6", "h-14"],
    ["lg:top-36", "h-14"],
  ],
  [
    ["lg:top-14", "h-20"],
    ["lg:top-52", "h-8"],
  ],
  [["lg:top-28", "h-20"]],
];

export default function AgendaLoading() {
  return (
    <div data-crm-wide role="status" className="flex flex-col gap-6">
      <span className="sr-only">Cargando la agenda…</span>
      <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-5 w-56" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-11 w-11 sm:w-32" />
            <Skeleton className="h-11 w-16" />
            <Skeleton className="h-11 w-11 sm:w-32" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 lg:flex lg:gap-6">
          <Skeleton className="h-16 lg:w-24" />
          <Skeleton className="h-16 lg:w-24" />
          <Skeleton className="h-16 lg:w-24" />
        </div>
      </div>
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[4rem_repeat(3,minmax(0,1fr))] lg:gap-3">
        <div className="hidden space-y-14 pt-16 lg:block">
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-10" />
        </div>
        {columns.map((blocks, index) => (
          <div
            key={index}
            className="overflow-hidden rounded-xl border border-border bg-surface"
          >
            <div className="flex h-14 items-center border-b border-border px-4">
              <Skeleton className="h-4 w-24" />
            </div>
            <div className="flex flex-col gap-2 p-3 lg:relative lg:block lg:h-64 lg:p-0">
              {blocks.map(([top, height]) => (
                // Skeleton is position: relative, so a wrapper places it.
                <div key={top} className={`lg:absolute lg:inset-x-1.5 ${top}`}>
                  <Skeleton className={height} />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
