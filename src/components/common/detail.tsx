import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** "← Back to Review Cases" link shown above a record's header. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      data-slot="back-link"
      className="inline-flex w-fit items-center gap-1.5 text-[13px] text-foreground-lighter transition-colors hover:text-foreground"
    >
      <ArrowLeftIcon className="size-3.5" aria-hidden />
      {children}
    </Link>
  );
}

/**
 * A card with an icon, a title and optional description and actions: the
 * building block of record pages and settings screens.
 */
export function SectionCard({
  title,
  description,
  icon: Icon,
  actions,
  children,
  className,
  contentClassName,
}: {
  title: string;
  description?: ReactNode;
  icon?: LucideIcon;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {Icon ? <Icon className="size-4 text-foreground-lighter" aria-hidden /> : null}
          {title}
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {actions ? <CardAction className="flex items-center gap-2">{actions}</CardAction> : null}
      </CardHeader>
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}

/** Label/value pairs in a responsive grid (a record's key facts). */
export function DetailGrid({ children, columns = 3, className }: { children: ReactNode; columns?: 2 | 3 | 4; className?: string }) {
  return (
    <dl
      className={cn(
        "grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2",
        columns === 3 && "lg:grid-cols-3",
        columns === 4 && "lg:grid-cols-4",
        className,
      )}
    >
      {children}
    </dl>
  );
}

export function DetailItem({
  label,
  children,
  icon: Icon,
  className,
}: {
  label: string;
  children: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <dt className="flex items-center gap-1.5 text-xs font-medium text-foreground-lighter">
        {Icon ? <Icon className="size-3.5" aria-hidden /> : null}
        {label}
      </dt>
      <dd className="text-sm break-words text-foreground">{children ?? "—"}</dd>
    </div>
  );
}

/**
 * Two-column record layout: main content on the left, a narrower side column
 * (facts, timeline, actions) on the right; one column on small screens.
 */
export function DetailLayout({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3 lg:gap-6">
      <div className="min-w-0 space-y-4 lg:col-span-2 lg:space-y-6">{main}</div>
      <div className="min-w-0 space-y-4 lg:space-y-6">{side}</div>
    </div>
  );
}

/** A vertical list of dated events (status history, activity on a record). */
export function Timeline({
  items,
}: {
  items: readonly { id: string; title: ReactNode; meta?: ReactNode; body?: ReactNode; icon?: LucideIcon; tone?: "default" | "brand" | "warning" | "critical" }[];
}) {
  return (
    <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[11px] before:w-px before:bg-border">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <li key={item.id} className="relative flex gap-3">
            <span
              aria-hidden
              className={cn(
                "relative z-10 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border bg-card",
                item.tone === "brand" && "border-brand/40 text-brand",
                item.tone === "warning" && "border-warning/40 text-warning",
                item.tone === "critical" && "border-destructive/40 text-destructive",
                (!item.tone || item.tone === "default") && "text-foreground-lighter",
              )}
            >
              {Icon ? <Icon className="size-3" /> : <span className="size-1.5 rounded-full bg-current" />}
            </span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-sm text-foreground">{item.title}</div>
              {item.meta ? <div className="text-xs text-foreground-lighter">{item.meta}</div> : null}
              {item.body ? <div className="pt-1 text-sm text-foreground-light">{item.body}</div> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
