import { ArrowDownRightIcon, ArrowRightIcon, ArrowUpRightIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { Children, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatTone = "default" | "brand" | "info" | "warning" | "critical" | "rating";

export const STAT_TONES: Record<StatTone, string> = {
  default: "bg-surface-200 text-foreground-light",
  brand: "bg-brand/12 text-brand-link",
  info: "bg-info/12 text-info",
  warning: "bg-warning/12 text-warning",
  critical: "bg-destructive/12 text-destructive",
  // Icons keep the standard style; the rating colour is only for star ratings themselves.
  rating: "bg-surface-200 text-foreground-light",
};

/** An attention tone (warning, critical) only when the figure is not zero; other tones are kept. */
export function toneWhen(tone: StatTone | undefined, figure: number | null | undefined): StatTone | undefined {
  return (tone === "warning" || tone === "critical") && !figure ? "default" : tone;
}

/** Value colour by tone: only states that need attention change it; the rest stay quiet. */
const VALUE_TONES: Record<StatTone, string> = {
  default: "text-heading",
  brand: "text-heading",
  info: "text-heading",
  warning: "text-warning",
  critical: "text-destructive",
  rating: "text-heading",
};

/**
 * A key figure: label, value, an optional change against a previous period
 * (arrow and words, not colour alone), hint and small chart. Inside a
 * StatCardGrid it is one cell of a single panel divided by hairlines; on its
 * own it is a small bordered card. `icon` is accepted for compatibility but
 * not drawn: the label names the figure. A `warning` or `critical` tone
 * colours the value.
 */
export function StatCard({
  label,
  value,
  tone = "default",
  hint,
  change,
  chart,
  href,
  className,
}: {
  label: string;
  value: ReactNode;
  icon?: LucideIcon;
  tone?: StatTone;
  hint?: ReactNode;
  /** Relative change, e.g. 0.12 for +12%; `goodWhen` says which direction is good. */
  change?: { value: number | null; label?: string; goodWhen?: "up" | "down" };
  chart?: ReactNode;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <p className="truncate text-[13px] leading-5 font-medium text-foreground-lighter">{label}</p>
      <p className={cn("mt-1 truncate text-2xl leading-8 font-semibold tracking-tight tabular-nums", VALUE_TONES[tone])}>{value}</p>
      {change ? <Change {...change} /> : null}
      {hint ? <div className="mt-0.5 truncate text-xs leading-4 text-foreground-lighter">{hint}</div> : null}
      {chart ? <div className="mt-auto h-10 w-full pt-2">{chart}</div> : null}
    </>
  );
  const classes = cn(
    "group/stat relative flex min-w-0 flex-col bg-card px-4 py-3.5 transition-colors",
    // On its own: a small card. In a StatCardGrid: a cell drawing its right and bottom hairlines.
    "rounded-lg border shadow-card",
    "in-data-stat-grid:rounded-none in-data-stat-grid:border-t-0 in-data-stat-grid:border-l-0 in-data-stat-grid:shadow-none",
    href && "hover:bg-surface-100",
    className,
  );
  if (href) {
    return (
      <Link href={href} className={cn(classes, "outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset")}>
        {body}
        <ArrowRightIcon className="absolute top-4 right-4 size-3.5 text-foreground-muted opacity-0 transition-opacity group-hover/stat:opacity-100" aria-hidden />
      </Link>
    );
  }
  return <div className={classes}>{body}</div>;
}

function Change({ value, label, goodWhen = "up" }: { value: number | null; label?: string; goodWhen?: "up" | "down" }) {
  if (value === null || !Number.isFinite(value)) {
    return <p className="mt-0.5 text-xs text-foreground-lighter">{label ? `Nothing in the ${label}` : "No earlier data"}</p>;
  }
  const up = value > 0;
  const flat = Math.abs(value) < 0.005;
  const good = flat ? null : (up && goodWhen === "up") || (!up && goodWhen === "down");
  const Arrow = up ? ArrowUpRightIcon : ArrowDownRightIcon;
  return (
    <p className="mt-0.5 flex items-center gap-1 text-xs">
      {flat ? (
        <span className="text-foreground-lighter">No change</span>
      ) : (
        <span className={cn("inline-flex items-center gap-0.5 font-medium", good ? "text-success" : "text-destructive")}>
          <Arrow className="size-3.5" aria-hidden />
          {up ? "Up" : "Down"} {Math.abs(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%
        </span>
      )}
      {label ? <span className="text-foreground-lighter">vs {label}</span> : null}
    </p>
  );
}

/**
 * The page's key figures as one panel divided by hairlines (not a card per
 * figure). Two columns on phones, four from laptop width. Each cell draws its
 * right and bottom line; the panel clips the ones on its outer edge.
 */
export function StatCardGrid({ children, className }: { children: ReactNode; className?: string }) {
  // As many columns as figures, up to four, so no row ends in an empty cell that reads as missing data.
  const count = Children.toArray(children).length;
  const columns = count <= 2 ? "grid-cols-2" : count === 3 ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 lg:grid-cols-4";
  return (
    <div data-stat-grid className={cn("overflow-hidden rounded-lg border bg-card shadow-card", className)}>
      <div className={cn("-mr-px -mb-px grid", columns)}>{children}</div>
    </div>
  );
}
