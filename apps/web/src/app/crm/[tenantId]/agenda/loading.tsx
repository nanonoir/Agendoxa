import { Skeleton } from "@/components/skeleton";

// Shape of the agenda while it loads: header, day controls, the hour axis
// and three professional columns with blocks at uneven heights, as the
// timeline draws. Same widths as the page.
const columns = [
  [
    ["top-6", "h-14"],
    ["top-36", "h-14"],
  ],
  [
    ["top-14", "h-20"],
    ["top-52", "h-8"],
  ],
  [["top-28", "h-20"]],
];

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
        <div className="w-12 shrink-0 space-y-14 pt-14">
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-10" />
        </div>
        {columns.map((blocks, index) => (
          <div
            key={index}
            className="w-[calc((100%-3.75rem)*0.8)] shrink-0 overflow-hidden rounded-xl border border-border bg-surface sm:w-54"
          >
            <div className="flex h-12 items-center border-b border-border px-3">
              <Skeleton className="h-4 w-20" />
            </div>
            <div className="relative h-64">
              {blocks.map(([top, height]) => (
                // Skeleton is position: relative, so a wrapper places it.
                <div key={top} className={`absolute inset-x-1 ${top}`}>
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
