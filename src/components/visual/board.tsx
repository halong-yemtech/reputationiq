import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Tone } from "@/components/common/status-badge";
import { cn } from "@/lib/utils";

export interface BoardCard {
  id: string;
  href: string;
  title: ReactNode;
  /** Plain text for the link's accessible name when `title` is not a string. */
  label?: string;
  subtitle?: ReactNode;
  /** Right-aligned figure on the title row (an amount, a case number). */
  aside?: ReactNode;
  /** Badges or small facts under the title. */
  meta?: ReactNode;
  footer?: ReactNode;
}

export interface BoardColumn {
  key: string;
  title: string;
  description?: string;
  /** Marks a column that needs attention; the title always carries the meaning. */
  tone?: Tone;
  /** Total in the column, which can be more than the cards shown. */
  count: number;
  /** Optional sum shown in the header (e.g. quote value). */
  total?: ReactNode;
  cards: BoardCard[];
  /** Where "show all" goes when there are more records than cards. */
  moreHref?: string;
}

const DOT: Record<Tone, string> = {
  neutral: "bg-foreground-muted",
  ok: "bg-success",
  info: "bg-info",
  warning: "bg-warning",
  critical: "bg-destructive",
};

/**
 * Records by stage as columns of cards (read only: every state change goes
 * through its own action on the record, so there is no dragging). Columns
 * scroll sideways on narrow screens; each card links to its record.
 */
export function Board({ columns, label, className }: { columns: readonly BoardColumn[]; label: string; className?: string }) {
  return (
    <section aria-label={label} className={cn("scrollbar-thin -mx-1 overflow-x-auto px-1 pb-2", className)}>
      <ol className="flex min-w-max gap-3">
        {columns.map((column) => (
          <li key={column.key} className="flex w-72 shrink-0 flex-col rounded-xl border bg-surface-75 dark:bg-surface-100">
            <header className="flex items-start gap-2 px-3 pt-3 pb-2">
              <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[column.tone ?? "neutral"])} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h3 className="truncate text-[13px] font-semibold text-foreground">{column.title}</h3>
                  <span className="rounded-full bg-surface-200 px-1.5 text-[11px] font-medium text-foreground-light tabular-nums">
                    {column.count.toLocaleString("en-AU")}
                  </span>
                </div>
                {column.description || column.total ? (
                  <p className="mt-0.5 truncate text-[11px] text-foreground-lighter">
                    {column.total ? <span className="font-medium text-foreground-light tabular-nums">{column.total}</span> : null}
                    {column.total && column.description ? " · " : null}
                    {column.description}
                  </p>
                ) : null}
              </div>
            </header>
            <ul className="flex flex-1 flex-col gap-2 px-2 pb-2">
              {column.cards.length === 0 ? (
                <li className="flex flex-1 items-center justify-center rounded-lg border border-dashed px-3 py-6 text-center text-xs text-foreground-lighter">
                  Nothing here
                </li>
              ) : (
                column.cards.map((card) => (
                  <li key={card.id}>
                    <Link
                      href={card.href}
                      aria-label={card.label}
                      className="group/card block rounded-lg border bg-card p-3 shadow-card transition-[border-color,box-shadow] outline-none hover:border-border-strong hover:shadow-raised focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 text-[13px] leading-5 font-medium text-foreground group-hover/card:text-brand-link">{card.title}</div>
                        {card.aside ? <div className="shrink-0 text-xs font-medium text-foreground-light tabular-nums">{card.aside}</div> : null}
                      </div>
                      {card.subtitle ? <div className="mt-0.5 truncate text-xs text-foreground-lighter">{card.subtitle}</div> : null}
                      {card.meta ? <div className="mt-2 flex flex-wrap items-center gap-1">{card.meta}</div> : null}
                      {card.footer ? <div className="mt-2 border-t pt-2 text-[11px] text-foreground-lighter">{card.footer}</div> : null}
                    </Link>
                  </li>
                ))
              )}
              {column.moreHref && column.count > column.cards.length ? (
                <li>
                  <Link
                    href={column.moreHref}
                    className="flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground-lighter transition-colors outline-none hover:bg-surface-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    {(column.count - column.cards.length).toLocaleString("en-AU")} more
                    <ArrowRightIcon aria-hidden className="size-3" />
                  </Link>
                </li>
              ) : null}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}
