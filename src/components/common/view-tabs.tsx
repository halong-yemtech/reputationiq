import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface ViewTab {
  value: string;
  label: string;
  href: string;
  icon?: LucideIcon;
  /** Optional count shown beside the label. */
  count?: number | null;
}

/**
 * Underlined tabs for the saved views of a list (Open, Reporting queue, …).
 * Each tab is a link, so views can be bookmarked and shared; the strip scrolls
 * sideways on narrow screens instead of wrapping.
 */
export function ViewTabs({
  tabs,
  value,
  label,
  className,
}: {
  tabs: readonly ViewTab[];
  value: string;
  label: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("scrollbar-thin -mb-px overflow-x-auto border-b", className)}>
      <ul className="flex min-w-max items-center gap-1">
        {tabs.map((t) => {
          const active = t.value === value;
          const Icon = t.icon;
          return (
            <li key={t.value}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative inline-flex h-10 items-center gap-1.5 px-3 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
                  active
                    ? "text-foreground after:bg-brand"
                    : "text-foreground-lighter after:bg-transparent hover:text-foreground",
                )}
              >
                {Icon ? <Icon className="size-3.5" aria-hidden /> : null}
                {t.label}
                {t.count !== undefined && t.count !== null ? (
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-[11px] tabular-nums",
                      active ? "bg-brand/10 text-brand-link" : "bg-surface-200 text-foreground-lighter",
                    )}
                  >
                    {t.count.toLocaleString("en-AU")}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
