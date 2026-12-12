import { ArrowDownRightIcon, ArrowRightIcon, ArrowUpRightIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatTone = "default" | "brand" | "info" | "warning" | "critical" | "rating";

const TONES: Record<StatTone, string> = {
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
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] font-medium text-foreground-lighter">{label}</p>
        {Icon ? (
          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", TONES[tone])} aria-hidden>
            <Icon className="size-4" />
          </span>
        ) : null}
      </div>
      <div className="mt-1 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-2xl font-semibold tracking-tight text-foreground tabular-nums">{value}</p>
          {change ? <Change {...change} /> : null}
          {hint ? <div className="mt-1 text-xs text-foreground-lighter">{hint}</div> : null}
        </div>
        {chart ? <div className="h-9 w-20 shrink-0">{chart}</div> : null}
      </div>
    </>
  );
  const classes = cn(
    "group/stat relative flex flex-col rounded-xl border bg-card p-4 shadow-card transition-colors",
    href && "hover:border-border-strong",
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
  return <div className={cn("grid gap-3 sm:grid-cols-2 xl:grid-cols-4", className)}>{children}</div>;
}
