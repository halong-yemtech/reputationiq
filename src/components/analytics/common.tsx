import { InfoIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { cn } from "@/lib/utils";

/**
 * A row of links that switch one view parameter (period, metric, segment),
 * drawn as a segmented control. Each option is a link, so views can be
 * bookmarked; a long list scrolls sideways instead of wrapping.
 */
export function OptionLinks<T extends string | number>({
  label,
  options,
  current,
  href,
  showLabel = true,
  className,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  current: T;
  href: (value: T) => string;
  /** Show the label beside the control (it is always the accessible name). */
  showLabel?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex max-w-full min-w-0 items-center gap-2", className)}>
      {showLabel ? <span className="shrink-0 text-xs font-medium text-foreground-lighter">{label}</span> : null}
      <nav aria-label={label} className="scrollbar-thin max-w-full min-w-0 overflow-x-auto rounded-lg border bg-surface-100 p-0.5">
        <ul className="flex min-w-max items-center gap-0.5">
          {options.map((o) => {
            const active = o.value === current;
            return (
              <li key={String(o.value)}>
                <Link
                  href={href(o.value)}
                  scroll={false}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "block rounded-md px-3 py-1 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    active ? "bg-card text-foreground shadow-card" : "text-foreground-lighter hover:text-foreground",
                  )}
                >
                  {o.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

/** A headline number with its label: the shared stat card, kept under this name for older pages. */
export function StatTile({
  label,
  value,
  detail,
  href,
  icon,
  tone,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  href?: string;
  icon?: LucideIcon;
  tone?: StatTone;
}) {
  return <StatCard label={label} value={value} hint={detail} href={href} icon={icon} tone={tone} />;
}

export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <StatCardGrid className={className}>{children}</StatCardGrid>;
}

/** Shown wherever a model output appears (§9.5). */
export function EstimateNotice({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-border-strong bg-surface-100 px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground-light",
        className,
      )}
    >
      <InfoIcon className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
      <p>
        <span className="font-medium text-foreground">Estimate, not a guarantee.</span>{" "}
        {children ?? "Results come from a statistical model of past outcomes and carry the uncertainty shown."}
      </p>
    </div>
  );
}

/** Toolbar row above an analytics page's content: view switches on the left, badges on the right. */
export function AnalyticsToolbar({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">{children}</div>
      {aside ? <div className="flex shrink-0 flex-wrap items-center gap-2">{aside}</div> : null}
    </div>
  );
}
