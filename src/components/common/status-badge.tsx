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
};

export function toneForStatus(status: string): Tone {
  return STATUS_TONES[status] ?? "neutral";
}

export function humanise(value: string): string {
  const text = value.replace(/[_.]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
