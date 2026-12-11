import { Badge } from "@/components/ui/badge";

export type Tone = "neutral" | "ok" | "info" | "warning" | "critical";

const VARIANTS = {
  neutral: "default",
  ok: "success",
  info: "info",
  warning: "warning",
  critical: "destructive",
} as const satisfies Record<Tone, string>;

/** Pill with text (never colour alone) so status is readable without colour vision. */
export function StatusBadge({ tone, children, className }: { tone: Tone; children: React.ReactNode; className?: string }) {
  return (
    <Badge variant={VARIANTS[tone]} className={className}>
      {children}
    </Badge>
  );
}

const STATUS_TONES: Record<string, Tone> = {
  succeeded: "ok",
  closed: "ok",
  completed: "ok",
  active: "ok",
  resolved: "ok",
  replayed: "ok",
  running: "info",
  queued: "neutral",
  pending: "neutral",
  waiting: "info",
  acknowledged: "info",
  deferred: "warning",
  retry_scheduled: "warning",
  half_open: "warning",
  suspended: "warning",
  open: "warning",
  dismissed: "neutral",
  discarded: "neutral",
  cancelled: "neutral",
  failed: "critical",
  dead_lettered: "critical",
  critical: "critical",
  error: "critical",
  warning: "warning",
  info: "info",
  // Providers, discovery and businesses
  approved: "ok",
  ok: "ok",
  draft: "neutral",
  retired: "neutral",
  paused: "warning",
  archived: "neutral",
  merged: "neutral",
  distinct: "neutral",
  superseded: "neutral",
  skipped: "neutral",
  rate_limited: "warning",
  timeout: "warning",
  abandoned: "warning",
  not_found: "neutral",
  not_sent: "neutral",
  auth_failed: "critical",
  invalid_response: "critical",
  up: "ok",
  degraded: "warning",
  down: "critical",
  // Review intelligence and opportunities
  identified: "neutral",
  assessed: "info",
  qualified: "ok",
  disqualified: "neutral",
  eligible: "ok",
  potentially_eligible: "warning",
  needs_review: "warning",
  ineligible: "neutral",
  not_eligible: "neutral",
  unverified: "warning",
  confirmed: "ok",
  corrected: "info",
  complete: "ok",
  sample: "warning",
  none: "neutral",
  observed: "ok",
  no_data_source: "neutral",
  // Outreach
  pending_verification: "warning",
  in_review: "info",
  pending_approval: "warning",
  sending: "info",
  sent: "info",
  delivered: "ok",
  bounced: "critical",
  complained: "critical",
  blocked: "critical",
  needs_attention: "warning",
  stopped: "neutral",
  // Commercial
  quote_sent: "info",
  counter_offer: "warning",
  escalated: "warning",
  accepted: "ok",
  declined: "neutral",
  expired: "neutral",
  terminated: "neutral",
  verified: "ok",
  rejected: "neutral",
  recorded: "neutral",
  // Review cases (status text always shown with the badge)
  customer_agreed: "info",
  awaiting_authorisation: "warning",
  awaiting_evidence: "warning",
  under_verification: "info",
  approved_for_reporting: "info",
  ready_for_submission: "warning",
  submitted: "info",
  awaiting_google_decision: "info",
  still_visible: "neutral",
  temporarily_unavailable: "info",
  removal_suspected: "warning",
  removal_verified: "ok",
  appeal_eligible: "warning",
  appeal_submitted: "info",
  appeal_resolved: "info",
  closed_successful: "ok",
  closed_unsuccessful: "neutral",
  present: "neutral",
  unavailable: "info",
  partial_results: "warning",
  provider_unavailable: "warning",
  request_failed: "warning",
  listing_unavailable: "warning",
  chargeable: "ok",
  invoiced: "info",
  void: "neutral",
  issued: "info",
  partially_paid: "warning",
  paid: "ok",
  overdue: "critical",
  disputed: "warning",
  written_off: "neutral",
  imported: "neutral",
  matched: "info",
  unmatched: "warning",
  exception: "critical",
  reconciled: "ok",
  proposed: "warning",
};

export function toneForStatus(status: string): Tone {
  return STATUS_TONES[status] ?? "neutral";
}

export function humanise(value: string): string {
  const text = value.replace(/[_.]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
