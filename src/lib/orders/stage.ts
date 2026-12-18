import type { ItemCounts } from "@/lib/data/orders";

/*
 * Where an order stands, worked out from its reviews and invoices, for the Orders page: one stage
 * per order (the earliest thing still to do), a five-step tracker, and the mix of its reviews.
 * Plain module: used by Server Components and safe for the browser.
 */

/** Open invoices are issued and not yet settled; a draft is still being prepared. */
export const OPEN_INVOICE_STATUSES = ["issued", "sent", "partially_paid", "overdue", "disputed"] as const;

export interface OrderInvoices {
  drafts: number;
  open: number;
  paid: number;
  overdue: boolean;
  /** Still owed on open invoices, in cents. */
  dueCents: number;
  /** Received on this order's invoices, in cents. */
  paidCents: number;
}

export const NO_INVOICES: OrderInvoices = { drafts: 0, open: 0, paid: 0, overdue: false, dueCents: 0, paidCents: 0 };

export type OrderStage = "check" | "report" | "google" | "invoice" | "payment" | "done" | "closed";

export const STAGES: Record<OrderStage, { label: string; short: string; hint: string }> = {
  check: { label: "To check", short: "Check", hint: "Reviews to approve or decline" },
  report: { label: "To report", short: "Report", hint: "Approved, not yet reported to Google" },
  google: { label: "With Google", short: "Google", hint: "Reported, waiting for Google's decision" },
  invoice: { label: "To invoice", short: "Invoice", hint: "Removed reviews not on an invoice yet" },
  payment: { label: "Awaiting payment", short: "Payment", hint: "Invoice sent, not paid yet" },
  done: { label: "Done", short: "Done", hint: "Decided and paid, or nothing to charge" },
  closed: { label: "Declined or cancelled", short: "Closed", hint: "Declined or cancelled orders" },
};

/** The working stages, in the order an order moves through them. */
export const PIPELINE: readonly OrderStage[] = ["check", "report", "google", "invoice", "payment", "done"];

/** The earliest thing still to do for an order (mixed orders show their first open step). */
export function orderStage(status: string, c: ItemCounts, inv: OrderInvoices = NO_INVOICES): OrderStage {
  if (status === "declined" || status === "cancelled") return "closed";
  if (c.pending > 0) return "check";
  if (c.approved > 0) return "report";
  if (c.reported > 0) return "google";
  if (c.uninvoiced > 0 || inv.drafts > 0) return "invoice";
  if (inv.open > 0) return "payment";
  return "done";
}

/**
 * Every stage where an order has work (an order can need checking and invoicing at once). The
 * pipeline counts an order in each of them; `orderStage` is the first, used for sorting and
 * its next action.
 */
export function orderStages(status: string, c: ItemCounts, inv: OrderInvoices = NO_INVOICES): OrderStage[] {
  if (status === "declined" || status === "cancelled") return ["closed"];
  const stages: OrderStage[] = [];
  if (c.pending > 0) stages.push("check");
  if (c.approved > 0) stages.push("report");
  if (c.reported > 0) stages.push("google");
  if (c.uninvoiced > 0 || inv.drafts > 0) stages.push("invoice");
  if (inv.open > 0) stages.push("payment");
  return stages.length > 0 ? stages : ["done"];
}

export type StepState = "done" | "current" | "upcoming" | "skipped";
export type TrackerStep = "ordered" | "checked" | "reported" | "decided" | "paid";
export const TRACKER_LABELS: Record<TrackerStep, string> = {
  ordered: "Ordered",
  checked: "Checked",
  reported: "Reported",
  decided: "Google decided",
  paid: "Paid",
};

/**
 * Each tracker step's state. A step with nothing to do (no review approved, nothing removed) is
 * skipped; on a declined or cancelled order every step not reached is skipped.
 */
export function orderTracker(status: string, c: ItemCounts, inv: OrderInvoices = NO_INVOICES): Record<TrackerStep, StepState> {
  const open = c.pending + c.approved + c.reported; // reviews still moving
  const everApproved = c.approved + c.reported + c.removed + c.stays_online > 0;
  const checked: StepState = c.pending > 0 ? "current" : "done";

  let reported: StepState;
  if (c.approved > 0) reported = c.pending > 0 ? "upcoming" : "current";
  else if (everApproved) reported = "done";
  else reported = c.pending > 0 ? "upcoming" : "skipped";

  let decided: StepState;
  if (!everApproved) decided = c.pending > 0 ? "upcoming" : "skipped";
  else if (open === 0) decided = "done";
  else if (c.reported > 0 && c.pending === 0 && c.approved === 0) decided = "current";
  else decided = "upcoming";

  let paid: StepState;
  if (open > 0) paid = "upcoming";
  else if (c.removed === 0) paid = "skipped"; // nothing removed: nothing to charge
  else if (c.uninvoiced > 0 || inv.drafts > 0 || inv.open > 0) paid = "current";
  else paid = "done";

  const tracker: Record<TrackerStep, StepState> = { ordered: "done", checked, reported, decided, paid };
  // It reads left to right: after the first step still open, nothing shows as done (a mixed
  // order's finished reviews show in its review mix instead).
  let open_ = false;
  for (const k of ["ordered", "checked", "reported", "decided", "paid"] as TrackerStep[]) {
    if (open_ && tracker[k] === "done") tracker[k] = "upcoming";
    else if (open_ && tracker[k] === "current") tracker[k] = "upcoming";
    if (tracker[k] === "current" || tracker[k] === "upcoming") open_ = true;
  }
  if (status === "declined" || status === "cancelled") {
    for (const k of Object.keys(tracker) as TrackerStep[]) if (tracker[k] !== "done") tracker[k] = "skipped";
  }
  return tracker;
}

/** The reviews of an order by state, in lifecycle order, for the mix bar. */
export const REVIEW_STATES = [
  { key: "removed", label: "removed", tone: "success" },
  { key: "stays_online", label: "kept by Google", tone: "neutral" },
  { key: "reported", label: "with Google", tone: "info" },
  { key: "approved", label: "to report", tone: "brand" },
  { key: "pending", label: "to check", tone: "warning" },
  { key: "declined", label: "declined", tone: "muted" },
] as const satisfies readonly { key: keyof ItemCounts; label: string; tone: string }[];

export function reviewMix(c: ItemCounts) {
  return REVIEW_STATES.map((s) => ({ ...s, count: c[s.key] })).filter((s) => s.count > 0);
}
