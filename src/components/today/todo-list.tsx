import { ArrowRightIcon, CircleCheckIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { cn } from "@/lib/utils";

export interface TodoItem {
  key: string;
  title: string;
  /** What the count means, e.g. "3 reviews in 2 orders". */
  detail: ReactNode;
  count: number;
  href: string;
  icon: LucideIcon;
  /** How pressing the work is when there is some. */
  tone: Tone;
}

/**
 * The day's work, one row per kind: a count, what it covers and a link to the
 * list where it is done. Rows with nothing to do say so in words.
 */
export function TodoList({ items }: { items: readonly TodoItem[] }) {
  return (
    <ul className="divide-y">
      {items.map((item) => {
        const Icon = item.icon;
        const empty = item.count === 0;
        return (
          <li key={item.key}>
            <Link
              href={item.href}
              className="group flex items-center gap-3 px-1 py-3 outline-none hover:bg-surface-100 focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-lg",
                  empty ? "bg-surface-200 text-foreground-lighter" : "bg-brand/12 text-brand-link",
                )}
                aria-hidden
              >
                {empty ? <CircleCheckIcon className="size-4" /> : <Icon className="size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium", empty ? "text-foreground-light" : "text-foreground")}>{item.title}</span>
                <span className="block truncate text-xs text-foreground-lighter">{empty ? "Nothing to do" : item.detail}</span>
              </span>
              {empty ? (
                <StatusBadge tone="ok">Done</StatusBadge>
              ) : (
                <StatusBadge tone={item.tone}>{item.count.toLocaleString("en-AU")}</StatusBadge>
              )}
              <ArrowRightIcon className="size-3.5 text-foreground-muted opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
