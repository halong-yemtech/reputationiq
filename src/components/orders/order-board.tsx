import { ArrowRightIcon, CheckIcon, ChevronRightIcon, MinusIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { ItemCounts } from "@/lib/data/orders";
import { formatAudCents } from "@/lib/money";
import {
  PIPELINE,
  reviewMix,
  STAGES,
  TRACKER_LABELS,
  type OrderInvoices,
  type OrderStage,
  type StepState,
  type TrackerStep,
} from "@/lib/orders/stage";
import { cn } from "@/lib/utils";

/*
 * The Orders page's at-a-glance parts: the pipeline of stages (each a filter), the five-step
 * tracker and the review mix of each order, and the one next action. Presentational only.
 */

const n = (v: number) => v.toLocaleString("en-AU");

/** Colour per stage, used for its count and the accent line when orders are waiting there. */
const STAGE_TONE: Record<OrderStage, { text: string; line: string }> = {
  check: { text: "text-warning", line: "bg-warning" },
  report: { text: "text-warning", line: "bg-warning" },
  google: { text: "text-info", line: "bg-info" },
  invoice: { text: "text-brand-link", line: "bg-brand-link" },
  payment: { text: "text-info", line: "bg-info" },
  done: { text: "text-success", line: "bg-success" },
  closed: { text: "text-foreground-lighter", line: "bg-border-strong" },
};

export function stageHref(stage: OrderStage | "active" | "all"): string {
  return stage === "active" ? "/cases" : `/cases?stage=${stage}`;
}

/**
 * The stages in a row, left to right as an order moves: how many orders wait at each (and how
 * many reviews), each a link that filters the list. The current filter is marked.
 */
export function OrderPipeline({
  counts,
  reviews,
  selected,
}: {
  counts: Record<OrderStage, number>;
  reviews: Partial<Record<OrderStage, number>>;
  selected: OrderStage | "active" | "all";
}) {
  return (
    <nav aria-label="Order stages" className="overflow-hidden rounded-lg border bg-card shadow-card">
      <ol className="grid grid-cols-3 xl:grid-cols-6">
        {PIPELINE.map((stage, i) => {
          const active = selected === stage;
          const count = counts[stage];
          const tone = STAGE_TONE[stage];
          return (
            <li key={stage} className="relative border-r border-b last:border-r-0 xl:border-b-0">
              <Link
                href={active ? stageHref("active") : stageHref(stage)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group/stage relative flex h-full flex-col gap-1 px-3 pt-3 pb-2.5 outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-4 sm:pt-3.5 sm:pb-3",
                  active ? "bg-surface-100" : "hover:bg-surface-75",
                )}
              >
                {/* A coloured line along the top when orders are waiting at this stage. */}
                <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5", count > 0 ? tone.line : "bg-transparent")} />
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground-light sm:text-[13px]">
                  <span className="hidden size-5 items-center justify-center rounded-full border text-[11px] text-foreground-lighter tabular-nums sm:flex">
                    {i + 1}
                  </span>
                  {STAGES[stage].label}
                </span>
                <span className={cn("text-2xl leading-8 font-semibold tabular-nums", count > 0 ? tone.text : "text-foreground-muted")}>
                  {n(count)}
                  <span className="sr-only"> orders</span>
                </span>
                <span className="hidden text-xs text-foreground-lighter sm:block">
                  {reviews[stage] !== undefined ? `${n(reviews[stage] ?? 0)} review${reviews[stage] === 1 ? "" : "s"}` : STAGES[stage].hint}
                </span>
                {active ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-brand" /> : null}
              </Link>
              {i < PIPELINE.length - 1 ? (
                <ChevronRightIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 -right-2 z-10 hidden size-4 -translate-y-1/2 rounded-full border bg-card text-foreground-muted xl:block"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const STEP_ORDER: TrackerStep[] = ["ordered", "checked", "reported", "decided", "paid"];

/** Five dots joined by a line: done (filled), current (ringed), upcoming (hollow), skipped (dash). */
export function OrderTrackerView({ tracker, className }: { tracker: Record<TrackerStep, StepState>; className?: string }) {
  const summary = STEP_ORDER.map((s) => `${TRACKER_LABELS[s]}: ${tracker[s] === "skipped" ? "not needed" : tracker[s]}`).join(", ");
  return (
    <div className={cn("w-40", className)}>
      <ol aria-label={summary} className="flex items-center">
        {STEP_ORDER.map((step, i) => {
          const state = tracker[step];
          const next = STEP_ORDER[i + 1];
          return (
            <li key={step} className="flex flex-1 items-center last:flex-none" title={`${TRACKER_LABELS[step]}${state === "skipped" ? " (not needed)" : ""}`}>
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full",
                  state === "done" && "bg-success text-white",
                  state === "current" && "bg-card ring-2 ring-warning ring-offset-1 ring-offset-card",
                  state === "upcoming" && "border border-border-strong bg-card",
                  state === "skipped" && "border border-dashed border-border-strong bg-card text-foreground-muted",
                )}
              >
                {state === "done" ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
                {state === "current" ? <span className="size-1.5 rounded-full bg-warning" /> : null}
                {state === "skipped" ? <MinusIcon className="size-2.5" /> : null}
              </span>
              {next ? (
                <span
                  aria-hidden
                  className={cn("mx-0.5 h-0.5 flex-1 rounded-full", tracker[next] === "done" || (state === "done" && tracker[next] === "current") ? "bg-success/60" : "bg-border")}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className="mt-1 text-xs text-foreground-lighter">
        {(() => {
          const current = STEP_ORDER.find((s) => tracker[s] === "current");
          if (current) return current === "checked" ? "Checking reviews" : current === "reported" ? "Reporting to Google" : current === "decided" ? "Waiting for Google" : "Charging";
          if (STEP_ORDER.every((s) => tracker[s] === "done" || tracker[s] === "skipped")) return tracker.paid === "done" ? "Paid" : "Complete";
          return "In progress";
        })()}
      </p>
    </div>
  );
}

const MIX_TONE: Record<string, string> = {
  success: "bg-success",
  neutral: "bg-foreground-lighter/60",
  info: "bg-info",
  brand: "bg-brand-link",
  warning: "bg-warning",
  muted: "bg-border-strong",
};

/** The order's reviews as one bar split by state, with the counts in words beside it. */
export function ReviewMixBar({ counts }: { counts: ItemCounts }) {
  const mix = reviewMix(counts);
  const words = mix.map((m) => `${n(m.count)} ${m.label}`).join(" · ");
  return (
    <div className="w-56 max-w-full">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] text-foreground tabular-nums">
          {n(counts.total)} review{counts.total === 1 ? "" : "s"}
        </span>
      </div>
      <div role="img" aria-label={words || "No reviews"} className="mt-1 flex h-1.5 w-full overflow-hidden rounded-full bg-surface-200">
        {mix.map((m) => (
          <span key={m.key} className={cn("h-full first:rounded-l-full last:rounded-r-full", MIX_TONE[m.tone])} style={{ width: `${(m.count / Math.max(counts.total, 1)) * 100}%` }} />
        ))}
      </div>
      <p className="mt-1 line-clamp-2 text-xs leading-4 whitespace-normal text-foreground-lighter" title={words}>
        {mix.map((m, i) => (
          <span key={m.key}>
            {i > 0 ? " · " : ""}
            <span className={cn("mr-1 inline-block size-1.5 rounded-full align-middle", MIX_TONE[m.tone])} aria-hidden />
            {n(m.count)} {m.label}
          </span>
        ))}
      </p>
    </div>
  );
}

/** The one thing to do next for an order, as a button; a quiet line when the order is waiting on someone else. */
export function NextAction({
  stage,
  href,
  counts,
  unitPriceCents,
  invoices,
}: {
  stage: OrderStage;
  href: string;
  counts: ItemCounts;
  unitPriceCents: number;
  invoices: OrderInvoices;
}) {
  const action = (label: string, sub?: string) => (
    <div className="flex flex-col items-end gap-1">
      <Button asChild size="sm">
        <Link href={href}>
          {label} <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
      {sub ? <span className="text-xs text-foreground-lighter tabular-nums">{sub}</span> : null}
    </div>
  );
  const quiet = (label: string, sub: string | undefined, tone: string) => (
    <div className="flex flex-col items-end gap-0.5 text-right">
      <Link href={href} className={cn("text-[13px] font-medium hover:underline", tone)}>
        {label}
      </Link>
      {sub ? <span className="text-xs text-foreground-lighter tabular-nums">{sub}</span> : null}
    </div>
  );
  const removedValue = counts.removed * unitPriceCents;
  switch (stage) {
    case "check":
      return action("Check reviews", `${n(counts.pending)} to check`);
    case "report":
      return action("Report to Google", `${n(counts.approved)} approved`);
    case "google":
      return quiet("With Google", `${n(counts.reported)} awaiting a decision`, "text-info");
    case "invoice":
      return action("Create invoice", `${formatAudCents(counts.uninvoiced * unitPriceCents)} to charge`);
    case "payment":
      return quiet(invoices.overdue ? "Payment overdue" : "Awaiting payment", `${formatAudCents(invoices.dueCents)} due`, invoices.overdue ? "text-destructive" : "text-info");
    case "done":
      return quiet(removedValue > 0 ? "Paid" : "Complete", removedValue > 0 ? `${formatAudCents(invoices.paidCents)} received` : "Nothing to charge", "text-success");
    case "closed":
      return quiet("Closed", "Declined or cancelled", "text-foreground-lighter");
  }
}
