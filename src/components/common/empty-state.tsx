import { InboxIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** What to show when a list or panel has nothing in it, and what to do next. */
export function EmptyState({
  icon: Icon = InboxIcon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-4 px-6 py-14 text-center", className)}>
      {/* The icon sits on a soft brand tile inside a faint ring, so an empty panel reads as designed, not broken. */}
      <span className="flex size-16 items-center justify-center rounded-full bg-brand/5" aria-hidden>
        <span className="flex size-11 items-center justify-center rounded-xl border bg-card shadow-card">
          <Icon className="size-5 text-brand-link" />
        </span>
      </span>
      <div className="max-w-sm space-y-1.5">
        <p className="text-[15px] font-semibold text-heading">{title}</p>
        {description ? <p className="text-[13px] leading-relaxed text-foreground-lighter">{description}</p> : null}
      </div>
      {action ? <div className="pt-0.5">{action}</div> : null}
    </div>
  );
}
