import { ArrowDownRightIcon, ArrowRightIcon, ArrowUpRightIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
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

/**
 * KPI card: label, value, optional icon, hint, change against a previous
 * period (with an arrow and words, not colour alone) and a small chart.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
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
      <div className="flex items-center gap-2">
        {Icon ? (
          <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", STAT_TONES[tone])} aria-hidden>
            <Icon className="size-3.5" />
          </span>
        ) : null}
        <p className="truncate text-xs font-medium text-foreground-light">{label}</p>
      </div>
      <p className="mt-2 truncate text-2xl leading-7 font-semibold tracking-tight text-foreground tabular-nums">{value}</p>
      {change ? <Change {...change} /> : null}
      {hint ? <div className="mt-0.5 text-[11px] text-foreground-lighter">{hint}</div> : null}
      {chart ? <div className="mt-auto h-10 w-full pt-2">{chart}</div> : null}
    </>
  );
  const classes = cn(
    "group/stat relative flex min-w-0 flex-col rounded-xl border bg-card p-3.5 shadow-card transition-[border-color,box-shadow] in-data-hero:bg-card/75 in-data-hero:backdrop-blur-sm",
    href && "hover:border-border-strong hover:shadow-md",
    className,
  );
  if (href) {
    return (
      <Link href={href} className={cn(classes, "outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}>
        {body}
        <ArrowRightIcon className="absolute right-3 bottom-3 size-3.5 text-foreground-muted opacity-0 transition-opacity group-hover/stat:opacity-100" aria-hidden />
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
        <span className={cn("inline-flex items-center gap-0.5 font-medium", good ? "text-brand-link" : "text-destructive")}>
          <Arrow className="size-3.5" aria-hidden />
          {up ? "Up" : "Down"} {Math.abs(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%
        </span>
      )}
      {label ? <span className="text-foreground-lighter">vs {label}</span> : null}
    </p>
  );
}

/** Responsive grid for stat cards. */
export function StatCardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4", className)}>{children}</div>;
}
