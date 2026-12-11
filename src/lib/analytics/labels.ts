import type { DurationKind, FunnelMetric } from "@/lib/data/queries";
import { wilsonInterval, type Interval } from "@/lib/statistics/beta";

/** What each funnel metric counts (STATISTICAL_MODELS.md §4): unit, success and horizon. */
export const FUNNEL_METRIC_INFO: Record<FunnelMetric, { label: string; definition: string }> = {
  qualification: { label: "Qualification", definition: "Assessed opportunities that qualified" },
  delivery: { label: "Delivery", definition: "First campaign emails delivered (not bounced)" },
  reply: { label: "Reply", definition: "Delivered prospects who replied" },
  positive_reply: { label: "Positive reply", definition: "Replies classified as interested" },
  agreement: { label: "Agreement", definition: "Positive replies that reached a signed agreement" },
  case_submission: { label: "Case submission", definition: "Agreed cases submitted to Google" },
  dispute_success: { label: "Dispute success", definition: "Submitted cases verified as removed" },
  payment: { label: "Payment", definition: "Issued invoices paid in full" },
  end_to_end: { label: "End to end", definition: "Delivered prospects who became paying clients" },
};

export const DURATION_INFO: Record<DurationKind, { label: string; start: string; primary: string }> = {
  email_to_reply: { label: "First email to reply", start: "first delivered email", primary: "reply" },
  reply_to_agreement: { label: "Positive reply to agreement", start: "positive reply", primary: "agreement" },
  agreement_to_submission: { label: "Case opened to submission", start: "case opened", primary: "submitted" },
  submission_to_decision: { label: "Submission to decision", start: "submission", primary: "decision_removed" },
  verified_to_invoice: { label: "Verified outcome to invoice", start: "verified outcome", primary: "invoiced" },
  invoice_to_payment: { label: "Invoice to payment", start: "invoice issue date", primary: "paid" },
};

export const OUTCOME_LABELS: Record<string, string> = {
  reply: "Replied",
  unsubscribed: "Unsubscribed",
  complaint: "Complained",
  agreement: "Agreement",
  declined: "Declined",
  submitted: "Submitted",
  closed: "Closed unsubmitted",
  decision_removed: "Removed",
  decision_not_removed: "Not removed",
  decision_partially_removed: "Partially removed",
  invoiced: "Invoiced",
  paid: "Paid",
  written_off: "Written off",
};

export const outcomeLabel = (key: string) => OUTCOME_LABELS[key] ?? key.replace(/^decision_/, "").replaceAll("_", " ");

export const EXPERIMENT_METRIC_LABELS = { reply: "Reply", positive_reply: "Positive reply", agreement: "Agreement" } as const;

export const SCENARIO_LABELS = {
  baseline: "Baseline (full posterior)",
  conservative: "Conservative (25th percentile rates)",
  optimistic: "Optimistic (75th percentile rates)",
} as const;

export const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;

/** "12.5% (8.1–18.7%)" from successes and resolved units; "no data" when nothing resolved. */
export function rateText(successes: number, resolved: number): string {
  const ci = wilsonInterval(successes, resolved);
  if (!ci || resolved === 0) return "No resolved units";
  return `${pct(successes / resolved)} (${(ci.low * 100).toFixed(1)}–${pct(ci.high)})`;
}

export function rateWithInterval(successes: number, resolved: number): { mean: number; interval: Interval } | null {
  const ci = wilsonInterval(successes, resolved);
  return ci && resolved > 0 ? { mean: successes / resolved, interval: ci } : null;
}

/** Month label "Dec 2026" from "2026-12-01". */
export const monthLabel = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-AU", { month: "short", year: "numeric", timeZone: "UTC" });

