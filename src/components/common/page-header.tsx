import type { LucideIcon } from "lucide-react";
import { Suspense, type ReactNode } from "react";
import { PageIcon } from "./page-icon";

/**
 * Page title block: the page's icon (from the navigation unless one is given),
 * title, description, optional meta line (counts, badges) and actions.
 */
export function PageHeader({
  title,
  description,
  actions,
  meta,
  icon: Icon,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3.5">
        {Icon ? (
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card shadow-card">
            <Icon className="size-5 text-brand" />
          </span>
        ) : (
          <Suspense fallback={null}>
            <PageIcon />
          </Suspense>
        )}
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-[22px]">{title}</h1>
          {description ? <p className="max-w-3xl text-sm leading-relaxed text-foreground-lighter">{description}</p> : null}
          {meta ? <div className="flex flex-wrap items-center gap-2 pt-1.5">{meta}</div> : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-0.5">{actions}</div> : null}
    </div>
  );
}

/** Heading for a block of content within a page. */
export function SectionHeading({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="space-y-0.5">
        <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
        {description ? <p className="text-[13px] text-foreground-lighter">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
