import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { STAT_TONES, type StatTone } from "@/components/common/stat-card";
import { cn } from "@/lib/utils";

/*
 * Headline figures inside a page's hero (PageHeader children), as on All
 * Businesses: each a small translucent card with an icon, a label, the
 * figure, a hint and a small picture. On short windows the pictures are
 * hidden so the table below keeps its height.
 */

const COLUMNS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-2 lg:grid-cols-4",
  5: "grid-cols-2 lg:grid-cols-4 xl:grid-cols-5",
};

export function HeroTiles({ count, children, className }: { count: number; children: ReactNode; className?: string }) {
  return <ul className={cn("grid gap-2.5", COLUMNS[Math.min(Math.max(count, 2), 5)], className)}>{children}</ul>;
}

export function HeroTile({
  icon: Icon,
  tone = "default",
  label,
  aside,
  value,
  after,
  hint,
  side,
  className,
  children,
}: {
  icon?: LucideIcon;
  tone?: StatTone;
  label: string;
  /** A small pill at the right of the label, e.g. "30 days". */
  aside?: string;
  value: ReactNode;
  /** Beside the value: a unit, stars or a badge. */
  after?: ReactNode;
  hint?: ReactNode;
  /** A small trend to the right of the figure; keeps the tile as short as its neighbours. */
  side?: ReactNode;
  className?: string;
  /** A small picture (sparkline, meter, bars) at the bottom of the tile. */
  children?: ReactNode;
}) {
  return (
    <li className={cn("flex min-w-0 flex-col rounded-xl border bg-card/75 p-3 shadow-card backdrop-blur-sm", className)}>
      <div className="flex items-center gap-2">
        {Icon ? (
          <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", STAT_TONES[tone])}>
            <Icon className="size-3.5" />
          </span>
        ) : null}
        <p className="truncate text-xs font-medium text-foreground-light">{label}</p>
        {aside ? <span className="ml-auto shrink-0 rounded-full border px-1.5 text-[10px] leading-4 text-foreground-lighter">{aside}</span> : null}
      </div>
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <span className="truncate text-2xl leading-7 font-semibold tracking-tight text-foreground tabular-nums">{value}</span>
        {after}
        {side ? <div className="ml-auto h-7 w-[40%] max-w-32 shrink-0">{side}</div> : null}
      </div>
      {hint ? (
        <div className="mt-0.5 truncate text-[11px] text-foreground-lighter" title={typeof hint === "string" ? hint : undefined}>
          {hint}
        </div>
      ) : null}
      {/* Short windows keep the figures and give the pictures' height to the table. */}
      {children ? <div className="mt-auto pt-2.5 [@media(max-height:50rem)]:hidden">{children}</div> : null}
    </li>
  );
}

export function HeroUnit({ children }: { children: ReactNode }) {
  return <span className="truncate text-xs text-foreground-lighter">{children}</span>;
}

/** A flat line where a trend would be, so empty tiles keep their shape. */
export function HeroBaseline() {
  return (
    <div className="flex h-full items-end">
      <div className="h-px w-full bg-border" />
    </div>
  );
}

export function HeroTilesSkeleton({
  count = 4,
  hideFrom,
  pictures = false,
}: {
  count?: number;
  /** Index from which tiles show only on xl screens. */
  hideFrom?: number;
  /** Tiles with a picture along the bottom, as on All Businesses. */
  pictures?: boolean;
}) {
  return (
    <ul className={cn("grid gap-2.5", COLUMNS[Math.min(Math.max(count, 2), 5)])} aria-busy="true" aria-label="Loading statistics">
      {Array.from({ length: count }, (_, i) => (
        <li
          key={i}
          className={cn("flex flex-col gap-2.5 rounded-xl border bg-card/70 p-3", hideFrom !== undefined && i >= hideFrom && "hidden xl:flex")}
        >
          <div className="flex items-center gap-2">
            <div className="size-6 animate-pulse rounded-md bg-surface-200" />
            <div className="h-3 w-24 animate-pulse rounded bg-surface-200" />
          </div>
          <div className="h-6 w-20 animate-pulse rounded bg-surface-200" />
          <div className="h-2.5 w-36 animate-pulse rounded bg-surface-200" />
          {pictures ? <div className="h-11 animate-pulse rounded-md bg-surface-200/70 [@media(max-height:50rem)]:hidden" /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Shown in place of the tiles when the statistics cannot be read. */
export function HeroTilesUnavailable() {
  return (
    <p className="rounded-xl border border-dashed bg-card/60 px-4 py-5 text-center text-[13px] text-foreground-lighter">
      Statistics for this list are unavailable right now. The list below is unaffected.
    </p>
  );
}
