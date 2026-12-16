/**
 * The deal journey: the eight stages from the first email to the paid
 * invoice, which one a business has reached, and what (if anything) needs a
 * person. "Removal verified" is a case outcome recorded after the disputed
 * review was verified as removed, never a review that is merely missing.
 */
export const JOURNEY_STAGES = [
  { key: "emailed", label: "Emailed", short: "Emailed", field: "emailed_at" },
  { key: "replied", label: "Replied", short: "Reply", field: "replied_at" },
  { key: "negotiating", label: "Negotiating", short: "Talks", field: "negotiating_at" },
  { key: "agreed", label: "Agreed", short: "Agreed", field: "agreed_at" },
  { key: "submitted", label: "Case submitted", short: "Submitted", field: "submitted_at" },
  { key: "verified", label: "Removal verified", short: "Removed", field: "verified_at" },
  { key: "invoiced", label: "Invoiced", short: "Invoiced", field: "invoiced_at" },
  { key: "paid", label: "Paid", short: "Paid", field: "paid_at" },
] as const;

export type JourneyStageKey = (typeof JOURNEY_STAGES)[number]["key"];
export type JourneyDateField = (typeof JOURNEY_STAGES)[number]["field"];

export interface JourneyFacts {
  emailed_at: string | null;
  replied_at: string | null;
  negotiating_at: string | null;
  agreed_at: string | null;
  submitted_at: string | null;
  verified_at: string | null;
  invoiced_at: string | null;
  paid_at: string | null;
  bounced: boolean;
  suppressed: boolean;
  conversation_status: string | null;
  negotiation_status: string | null;
  agreement_status: string | null;
  agreement_sent_at: string | null;
  cases_total: number;
  cases_submitted: number;
  cases_unsuccessful: number;
  removals_verified: number;
  uninvoiced_cents: number;
  invoice_status: string | null;
  overdue: boolean;
  last_activity_at: string | null;
}

/** Index of the furthest stage reached (-1 when none). Later stages imply the earlier ones. */
export function stageIndex(f: JourneyFacts): number {
  for (let i = JOURNEY_STAGES.length - 1; i >= 0; i -= 1) {
    if (f[JOURNEY_STAGES[i]!.field]) return i;
  }
  return -1;
}

export type JourneyOutcome = "open" | "won" | "lost" | "stopped";

/** Whether the deal is still moving, paid, or ended. */
export function journeyOutcome(f: JourneyFacts): JourneyOutcome {
  if (f.paid_at) return "won";
  if (f.negotiation_status === "declined" || ["declined", "expired", "terminated"].includes(f.agreement_status ?? "")) {
    return f.agreed_at ? "open" : "lost";
  }
  if (f.cases_total > 0 && f.cases_unsuccessful === f.cases_total && f.removals_verified === 0) return "lost";
  if (!f.replied_at && (f.bounced || f.suppressed)) return "stopped";
  return "open";
}

export interface JourneyAttention {
  key: string;
  label: string;
  tone: "warning" | "critical" | "info";
}

const DAY = 86_400_000;
const olderThan = (iso: string | null, days: number, now: number) => iso !== null && now - new Date(iso).getTime() > days * DAY;

/** The one thing a person should do next, if anything is overdue or waiting on us. */
export function journeyAttention(f: JourneyFacts, now = Date.now()): JourneyAttention | null {
  if (f.overdue) return { key: "invoice_overdue", label: "Invoice overdue", tone: "critical" };
  if (f.uninvoiced_cents > 0) return { key: "invoice_due", label: "Removal to invoice", tone: "warning" };
  if (f.negotiation_status === "escalated") return { key: "escalated", label: "Negotiation needs a person", tone: "warning" };
  if (f.conversation_status === "needs_attention") return { key: "reply_waiting", label: "Reply waiting for us", tone: "warning" };
  if (f.agreement_status === "sent" && olderThan(f.agreement_sent_at, 5, now)) {
    return { key: "agreement_unsigned", label: "Agreement unsigned 5+ days", tone: "info" };
  }
  if (f.agreed_at && f.cases_submitted === 0 && olderThan(f.agreed_at, 7, now)) {
    return { key: "submit_cases", label: "Agreed, no case submitted", tone: "warning" };
  }
  if (f.negotiation_status === "expired") return { key: "quote_expired", label: "Quote expired", tone: "info" };
  return null;
}

export const ATTENTION_LABELS: Record<string, string> = {
  invoice_overdue: "Invoice overdue",
  invoice_due: "Removal to invoice",
  escalated: "Negotiation needs a person",
  reply_waiting: "Reply waiting for us",
  agreement_unsigned: "Agreement unsigned",
  submit_cases: "Agreed, no case submitted",
  quote_expired: "Quote expired",
};
