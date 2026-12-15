import { cn } from "@/lib/utils";

/**
 * A thin used-of-total bar under a figure that is always shown as text: the
 * bar only reinforces the number. Turns to the warning colour at `warnAt`.
 */
export function MiniMeter({ value, max, warnAt = 0.9, className }: { value: number; max: number; warnAt?: number; className?: string }) {
  const share = max > 0 ? Math.min(value / max, 1) : 0;
  return (
    <div className={cn("mt-1 h-1 w-20 overflow-hidden rounded-full bg-surface-200", className)} aria-hidden>
      <div className={cn("h-full rounded-full", share >= warnAt ? "bg-warning" : "bg-success")} style={{ width: `${Math.round(share * 100)}%` }} />
    </div>
  );
}
