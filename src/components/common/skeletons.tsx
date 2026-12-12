import { HeroTilesSkeleton } from "@/components/common/hero-tiles";
import { Skeleton } from "@/components/ui/skeleton";

/*
 * Loading placeholders shaped like the page that is coming, shown instantly on
 * navigation (route loading.tsx files) while the server fetches data.
 */

export function PageHeaderSkeleton() {
  return (
    <div className="flex items-start gap-3.5 rounded-2xl border bg-card px-5 pt-4.5 pb-4 shadow-card">
      <Skeleton className="size-11 rounded-xl" />
      <div className="space-y-2 pt-0.5">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-4 w-96 max-w-[60vw]" />
      </div>
    </div>
  );
}

export function StatGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2.5 rounded-xl border bg-card p-3.5 shadow-card">
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 10, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-card">
      <div className="flex gap-4 border-b border-border-strong bg-surface-100 px-4 py-3">
        {Array.from({ length: columns }, (_, i) => (
          <Skeleton key={i} className="h-3.5 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center gap-4 border-b px-4 py-3.5 last:border-0">
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} className={c === 0 ? "h-4 flex-[1.6]" : "h-4 flex-1"} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** A page that fits the window: the hero with its figures, then a card with the table. */
export function FillPageSkeleton({ rows = 12, columns = 8 }: { rows?: number; columns?: number }) {
  return (
    <div data-page-fill className="flex flex-col gap-3 page-fit:h-full page-fit:overflow-hidden" aria-busy="true" aria-label="Loading">
      <div className="shrink-0 rounded-2xl border bg-card shadow-card">
        <div className="flex items-center gap-3 px-4 pt-3.5 pb-3">
          <Skeleton className="size-9 rounded-xl" />
          <div className="space-y-1.5">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-3 w-64" />
          </div>
          <Skeleton className="ml-auto h-8 w-40 rounded-md" />
        </div>
        <div className="px-3.5 pb-3.5">
          <HeroTilesSkeleton count={5} hideFrom={4} pictures />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-card shadow-card">
        <div className="flex gap-4 border-b border-border-strong bg-surface-100 px-4 py-3">
          {Array.from({ length: columns }, (_, i) => (
            <Skeleton key={i} className={i === 0 ? "h-3 flex-[2]" : "h-3 flex-1"} />
          ))}
        </div>
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex items-center gap-4 border-b px-4 py-4 last:border-0">
            {Array.from({ length: columns }, (_, c) => (
              <Skeleton key={c} className={c === 0 ? "h-4 flex-[2]" : "h-4 flex-1"} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ToolbarSkeleton() {
  return (
    <div className="flex flex-wrap gap-2">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-8 w-36" />
      <Skeleton className="h-8 w-36" />
    </div>
  );
}

export function ChartSkeleton({ height = 260 }: { height?: number }) {
  return (
    <div className="rounded-xl border bg-card p-5">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="mt-2 h-3 w-64" />
      <Skeleton className="mt-5 w-full" style={{ height }} />
    </div>
  );
}

/** List page: header, toolbar, optionally the statistics cards, then the table. */
export function ListPageSkeleton({ stats = false }: { stats?: boolean }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      {stats ? (
        <div className="rounded-2xl border bg-card shadow-card">
          <div className="flex items-start gap-3.5 px-5 pt-4.5 pb-4">
            <Skeleton className="size-11 rounded-xl" />
            <div className="space-y-2 pt-0.5">
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-4 w-96 max-w-[60vw]" />
            </div>
          </div>
          <div className="px-3.5 pb-3.5">
            <HeroTilesSkeleton />
          </div>
        </div>
      ) : (
        <PageHeaderSkeleton />
      )}
      <ToolbarSkeleton />
      <TableSkeleton />
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <PageHeaderSkeleton />
      <StatGridSkeleton />
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartSkeleton />
        <ChartSkeleton />
      </div>
    </div>
  );
}

export function DetailPageSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <PageHeaderSkeleton />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <ChartSkeleton height={120} />
          <TableSkeleton rows={6} columns={4} />
        </div>
        <ChartSkeleton height={220} />
      </div>
    </div>
  );
}
