import { ShieldCheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Product mark: a grey (brand) shield, optionally with the wordmark. */
export function BrandMark({ withName = false, className }: { withName?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className="flex size-7 items-center justify-center rounded-md border border-brand/30 bg-brand/10 text-brand">
        <ShieldCheckIcon className="size-4" aria-hidden />
      </span>
      {withName ? <span className="text-sm font-semibold tracking-tight text-foreground">ReputationIQ</span> : null}
    </span>
  );
}
