import { CheckIcon } from "lucide-react";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import {
  ITEM_STATUS_LABELS,
  NEXT_STEP_LABELS,
  ORDER_STATUS_LABELS,
  type ItemCounts,
  type ItemStatus,
  type NextStep,
} from "@/lib/data/orders";
import { cn } from "@/lib/utils";

/*
 * Status display for orders and ordered reviews. Status always carries text;
 * colour only supports it.
 */

const ORDER_TONES: Record<string, Tone> = {
  received: "warning",
  accepted: "info",
  completed: "ok",
  declined: "neutral",
  cancelled: "neutral",
};

const ITEM_TONES: Record<ItemStatus, Tone> = {
  pending: "warning",
  approved: "info",
  declined: "neutral",
  reported: "info",
  removed: "ok",
  stays_online: "neutral",
};

const STEP_TONES: Record<NextStep, Tone> = {
  check_reviews: "warning",
  report: "warning",
  await_google: "info",
  invoice: "warning",
  await_payment: "info",
  none: "neutral",
};

export function OrderStatusBadge({ status }: { status: string }) {
  return <StatusBadge tone={ORDER_TONES[status] ?? "neutral"}>{ORDER_STATUS_LABELS[status] ?? status}</StatusBadge>;
}

export function ItemStatusBadge({ status }: { status: ItemStatus }) {
  return <StatusBadge tone={ITEM_TONES[status]}>{ITEM_STATUS_LABELS[status]}</StatusBadge>;
}

export function NextStepBadge({ step }: { step: NextStep }) {
  return <StatusBadge tone={STEP_TONES[step]}>{NEXT_STEP_LABELS[step]}</StatusBadge>;
}

export function TestBadge() {
  return <StatusBadge tone="neutral">Test order</StatusBadge>;
}

/** "2 approved · 1 reported · 1 removed": the review counts that matter, in flow order. */
export function itemSummary(c: ItemCounts): string {
  const parts: string[] = [];
  if (c.pending) parts.push(`${c.pending} to check`);
  if (c.approved) parts.push(`${c.approved} approved`);
  if (c.reported) parts.push(`${c.reported} reported`);
  if (c.removed) parts.push(`${c.removed} removed`);
  if (c.stays_online) parts.push(`${c.stays_online} stay online`);
  if (c.declined) parts.push(`${c.declined} declined`);
  return parts.join(" · ") || "No reviews";
}

export type ProgressStep = "ordered" | "approved" | "reported" | "removed" | "paid";
const STEPS: readonly { key: ProgressStep; label: string }[] = [
  { key: "ordered", label: "Ordered" },
  { key: "approved", label: "Approved" },
  { key: "reported", label: "Reported" },
  { key: "removed", label: "Removed" },
  { key: "paid", label: "Paid" },
];

/** Which steps an order has reached, from its reviews and invoices. */
export function reachedSteps(c: ItemCounts, invoices: readonly { status: string }[]): Record<ProgressStep, boolean> {
  const billable = invoices.filter((i) => i.status !== "cancelled" && i.status !== "draft");
  return {
    ordered: true,
    approved: c.approved + c.reported + c.removed + c.stays_online > 0,
    reported: c.reported + c.removed + c.stays_online > 0,
    removed: c.removed > 0,
    paid: c.removed > 0 && c.uninvoiced === 0 && billable.length > 0 && billable.every((i) => i.status === "paid"),
  };
}

/** Ordered → Approved → Reported → Removed → Paid, with the steps reached ticked. */
export function OrderProgress({ reached, className }: { reached: Record<ProgressStep, boolean>; className?: string }) {
  const current = STEPS.find((s) => !reached[s.key])?.key;
  return (
    <ol aria-label="Order progress" className={cn("grid grid-cols-5 gap-1", className)}>
      {STEPS.map((s, i) => {
        const done = reached[s.key];
        const isCurrent = s.key === current;
        return (
          <li key={s.key} className="flex flex-col items-center gap-1.5 text-center">
            <div className="flex w-full items-center">
              <span className={cn("h-px flex-1", i === 0 ? "bg-transparent" : done || isCurrent ? "bg-success/60" : "bg-border")} />
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
                  done && "border-success bg-success/15 text-success",
                  isCurrent && "border-brand text-brand-link",
                  !done && !isCurrent && "text-foreground-lighter",
                )}
              >
                {done ? <CheckIcon className="size-3.5" aria-hidden /> : i + 1}
              </span>
              <span className={cn("h-px flex-1", i === STEPS.length - 1 ? "bg-transparent" : done ? "bg-success/60" : "bg-border")} />
            </div>
            <span className={cn("text-xs", done ? "text-foreground" : isCurrent ? "font-medium text-foreground" : "text-foreground-lighter")}>
              {s.label}
              <span className="sr-only">{done ? " (done)" : isCurrent ? " (current step)" : ""}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
