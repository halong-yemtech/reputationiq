import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A page that fits the window on large screens, as All Businesses does: the
 * hero keeps its height and a ListPanel with `fill` takes the rest and
 * scrolls inside itself. On small screens the page scrolls as usual.
 */
export function FillPage({
  children,
  when = true,
  className,
}: {
  children: ReactNode;
  /** False for a view of the page without a filling list: it then scrolls as an ordinary page. */
  when?: boolean;
  className?: string;
}) {
  if (!when) return <div className={cn("space-y-4", className)}>{children}</div>;
  return (
    <div data-page-fill className={cn("flex flex-col gap-3 page-fit:h-full page-fit:min-h-0", className)}>
      {children}
    </div>
  );
}

/**
 * One card for a list: filters on top, the table, then the pager, as on All
 * Businesses. With `fill` (inside a FillPage) the table scrolls inside the
 * card under a pinned header row, and the pager stays in view.
 */
export function ListPanel({
  label,
  toolbar,
  footer,
  fill = false,
  children,
  className,
}: {
  label: string;
  toolbar?: ReactNode;
  footer?: ReactNode;
  fill?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-card",
        fill && "page-fit:min-h-0 page-fit:flex-1",
        className,
      )}
    >
      {toolbar ? <div className="shrink-0 border-b px-3 py-2">{toolbar}</div> : null}
      <div
        className={cn(
          "min-w-0",
          fill &&
            "scrollbar-thin page-fit:min-h-0 page-fit:flex-1 page-fit:overflow-auto page-fit:[&_[data-slot=table-container]]:overflow-visible page-fit:[&_th]:sticky page-fit:[&_th]:top-0 page-fit:[&_th]:z-10 page-fit:[&_th]:bg-surface-100 page-fit:[&_th]:shadow-[inset_0_-1px_0_var(--color-border-strong)]",
        )}
      >
        {children}
      </div>
      {footer ? <div className="shrink-0 border-t bg-surface-75 px-4 py-2">{footer}</div> : null}
    </section>
  );
}
