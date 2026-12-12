import type { LucideIcon } from "lucide-react";
import { Suspense, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PageIcon } from "./page-icon";

/**
 * The page's hero: a card with a soft brand glow holding the page's icon
 * (from the navigation unless one is given), title, description, an optional
 * meta line (counts, badges) and actions. Children sit inside the card below
 * the title, for the page's headline figures (see HeroTiles and
 * ListStatistics variant "hero"), as on All Businesses.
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
  /** Headline figures inside the hero, below the title. */
  children?: ReactNode;
  className?: string;
}) {
  const icon = Icon ? (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center border bg-card shadow-card",
        "size-9 rounded-xl",
      )}
    >
      <Icon className="size-4.5 text-brand" />
    </span>
  ) : (
    <Suspense fallback={null}>
      <PageIcon size="sm" />
    </Suspense>
  );
  return (
    <section data-hero className={cn("relative shrink-0 overflow-hidden rounded-2xl border bg-card shadow-card", className)}>
      {/* A soft brand glow behind the title; decoration only. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-hero-glow" />
      <div
        className={cn(
          "relative flex flex-col gap-3 sm:flex-row sm:justify-between",
          "px-4 pt-3.5 pb-3", compact ? "sm:items-center" : "sm:items-start",
        )}
      >
        <div className={cn("flex min-w-0 gap-3", compact ? "items-center" : "items-start")}>
          {icon}
          <div className={cn("min-w-0", compact ? "" : "space-y-0.5")}>
            <h1
              className={cn(
                "font-semibold tracking-tight text-foreground",
                "text-lg leading-6",
              )}
            >
              {title}
            </h1>
            {description ? (
              compact ? (
                <p className="truncate text-xs text-foreground-lighter" title={typeof description === "string" ? description : undefined}>
                  {description}
                </p>
              ) : (
                <p className="line-clamp-2 max-w-4xl text-xs leading-relaxed text-foreground-lighter" title={typeof description === "string" ? description : undefined}>
                  {description}
                </p>
              )
            ) : null}
            {meta ? (
              <div className={cn("flex flex-wrap items-center gap-2", compact ? "pt-1 text-xs text-foreground-lighter" : "pt-1.5")}>{meta}</div>
            ) : null}
          </div>
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-0.5">{actions}</div> : null}
      </div>
      {children ? <div className="relative px-3.5 pb-3.5">{children}</div> : null}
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
