import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { STAT_TONES, type StatTone } from "@/components/common/stat-card";
import { cn } from "@/lib/utils";

export interface StatStripItem {
  label: string;
  value: ReactNode;
  icon?: LucideIcon;
  tone?: StatTone;
  /** A few words beside the value (a median, a share). */
  hint?: ReactNode;
  /** A small chart, e.g. a Sparkline; shown on wide screens. */
  chart?: ReactNode;
}

/**
 * Headline figures in one slim row, for pages where the table needs the
 * height (the full-size equivalent is StatCardGrid). Actions sit at the right.
 * `tiles` gives each figure its own small card, for a statistics row that
 * sits above a table rather than inside its panel.
 */
export function StatStrip({
  items,
  actions,
  tiles = false,
  className,
}: {
  items: StatStripItem[];
  actions?: ReactNode;
  tiles?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col lg:flex-row lg:items-center", tiles ? "gap-2" : "gap-1 px-1.5 py-1.5", className)}>
      <dl className={cn("grid min-w-0 flex-1 grid-cols-2 md:grid-cols-4", tiles ? "gap-2" : "gap-1")}>
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className={cn(
                "flex min-w-0 items-center gap-2.5",
                tiles ? "rounded-xl border bg-card px-3 py-2 shadow-card" : "rounded-lg px-2.5 py-1",
              )}
            >
              {Icon ? (
                <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-md", STAT_TONES[item.tone ?? "default"])}>
                  <Icon className="size-3.5" />
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <dt className="truncate text-[11px] leading-4 text-foreground-lighter">{item.label}</dt>
                <dd className="flex min-w-0 items-baseline gap-1.5">
                  <span className="text-[15px] leading-5 font-semibold text-foreground tabular-nums">{item.value}</span>
                  {item.hint ? <span className="truncate text-[11px] text-foreground-lighter">{item.hint}</span> : null}
                </dd>
              </div>
              {item.chart ? <div className="hidden h-6 w-14 shrink-0 xl:block">{item.chart}</div> : null}
            </div>
          );
        })}
      </dl>
      {actions ? (
        <div className={cn("flex shrink-0 items-center justify-end gap-1.5", tiles ? "lg:flex-col lg:items-stretch" : "px-1.5")}>{actions}</div>
      ) : null}
    </div>
  );
}

export function StatStripSkeleton({ count = 4, tiles = false }: { count?: number; tiles?: boolean }) {
  return (
    <div className={cn("flex items-center", tiles ? "gap-2" : "gap-1 px-1.5 py-1.5")} aria-busy="true" aria-label="Loading statistics">
      <div className={cn("grid flex-1 grid-cols-2 md:grid-cols-4", tiles ? "gap-2" : "gap-1")}>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className={cn("flex items-center gap-2.5", tiles ? "rounded-xl border bg-card px-3 py-2 shadow-card" : "px-2.5 py-1")}>
            <div className="size-7 animate-pulse rounded-md bg-surface-200" />
            <div className="space-y-1.5">
              <div className="h-2.5 w-20 animate-pulse rounded bg-surface-200" />
              <div className="h-3.5 w-14 animate-pulse rounded bg-surface-200" />
            </div>
          </div>
        ))}
      </div>
      <div className={cn("h-8 w-24 animate-pulse rounded-md bg-surface-200", tiles ? "" : "mx-1.5")} />
    </div>
  );
}
