import type { LucideIcon } from "lucide-react";
import { Suspense, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PageIcon } from "./page-icon";

/**
 * The top of a page: the page's icon (from the navigation unless one is
 * given), title, a short description, an optional meta line (counts, badges)
 * and the page's actions on the right. Children sit below, for the page's
 * headline figures (StatCardGrid, HeroTiles, ListStatistics). Flat on the
 * page canvas: the cards below it carry the content.
 */
export function PageHeader({
  title,
  description,
  actions,
  meta,
  icon: Icon,
  compact = false,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  icon?: LucideIcon;
  /** The description shrinks to one line (two otherwise) and the title row centres. */
  compact?: boolean;
  /** Headline figures, below the title. */
  children?: ReactNode;
  className?: string;
}) {
  const icon = Icon ? (
    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand/8 ring-1 ring-brand/10 ring-inset">
      <Icon className="size-5 text-brand-link" />
    </span>
  ) : (
    <Suspense fallback={null}>
      <PageIcon size="sm" />
    </Suspense>
  );
  return (
    <section className={cn("shrink-0 space-y-4", className)}>
      <div className={cn("flex flex-col gap-3 sm:flex-row sm:justify-between", compact ? "sm:items-center" : "sm:items-start")}>
        <div className={cn("flex min-w-0 gap-3", compact ? "items-center" : "items-start")}>
          {icon}
          <div className="min-w-0">
            <h1 className="text-xl leading-7 font-semibold tracking-tight text-heading">{title}</h1>
            {description ? (
              <p
                className={cn("max-w-3xl text-[13px] leading-5 text-foreground-lighter", compact ? "truncate" : "line-clamp-2")}
                title={typeof description === "string" ? description : undefined}
              >
                {description}
              </p>
            ) : null}
            {meta ? <div className="flex flex-wrap items-center gap-2 pt-1.5 text-xs text-foreground-lighter">{meta}</div> : null}
          </div>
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
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-1 h-4 w-1 shrink-0 rounded-full bg-brand" />
        <div className="space-y-0.5">
          <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
          {description ? <p className="text-[13px] text-foreground-lighter">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
