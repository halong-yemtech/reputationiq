import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleMinusIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** done: in place · todo: still to do · blocked: something prevents it · skip: does not apply. */
export type CheckState = "done" | "todo" | "blocked" | "skip";

export interface CheckItem {
  key: string;
  label: string;
  state: CheckState;
  detail?: ReactNode;
}

const STATE: Record<CheckState, { icon: typeof CircleCheckIcon; className: string; word: string }> = {
  done: { icon: CircleCheckIcon, className: "text-success", word: "Done" },
  todo: { icon: CircleDashedIcon, className: "text-foreground-lighter", word: "To do" },
  blocked: { icon: CircleAlertIcon, className: "text-warning", word: "Blocked" },
  skip: { icon: CircleMinusIcon, className: "text-foreground-muted", word: "Not needed" },
};

/**
 * The conditions something needs before it can be used, each with its state
 * as an icon and a word (for screen readers) and an optional explanation.
 */
export function Checklist({ items, className }: { items: readonly CheckItem[]; className?: string }) {
  return (
    <ul className={cn("space-y-1.5", className)}>
      {items.map((item) => {
        const s = STATE[item.state];
        const Icon = s.icon;
        return (
          <li key={item.key} className="flex items-start gap-2 text-[13px]">
            <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", s.className)} />
            <div className="min-w-0">
              <span className={cn(item.state === "skip" ? "text-foreground-lighter" : "text-foreground-light")}>
                {item.label}
                <span className="sr-only">: {s.word}</span>
              </span>
              {item.detail ? <p className="text-xs text-foreground-lighter">{item.detail}</p> : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** "3 of 4 ready" summary for a checklist (skipped items do not count). */
export function checklistSummary(items: readonly CheckItem[]): { done: number; total: number; blocked: number } {
  const counted = items.filter((i) => i.state !== "skip");
  return {
    done: counted.filter((i) => i.state === "done").length,
    total: counted.length,
    blocked: counted.filter((i) => i.state === "blocked").length,
  };
}
