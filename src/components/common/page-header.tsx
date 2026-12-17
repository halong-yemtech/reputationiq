import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The top of a page: title, a short description, an optional meta line
 * (counts, badges) and the page's actions on the right. Children sit below,
 * for the page's key figures (StatCardGrid, HeroTiles, ListStatistics). Flat
 * on the canvas, with no icon: the sidebar already shows where you are.
 * `icon` is accepted for compatibility but not drawn.
 */
export function PageHeader({
  title,
  description,
  actions,
  meta,
  compact = false,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  icon?: LucideIcon;
  /** The description stays on one line (two otherwise). */
  compact?: boolean;
  /** Key figures, below the title. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("shrink-0 space-y-4", className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl leading-7 font-semibold tracking-tight text-heading">{title}</h1>
          {description ? (
            <p
              className={cn("max-w-2xl text-[13px] leading-5 text-foreground-lighter", compact ? "truncate" : "line-clamp-2")}
              title={typeof description === "string" ? description : undefined}
            >
              {description}
            </p>
          ) : null}
          {meta ? <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-foreground-lighter">{meta}</div> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Heading for a block of content within a page. */
export function SectionHeading({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
      <div className="space-y-0.5">
        <h2 className="text-[15px] leading-6 font-semibold text-heading">{title}</h2>
        {description ? <p className="text-[13px] leading-5 text-foreground-lighter">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
