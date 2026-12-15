import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import type { DealJourney } from "@/lib/data/queries";
import { JOURNEY_STAGES, journeyAttention, journeyOutcome, stageIndex, type JourneyOutcome } from "@/lib/journey/stages";
import { formatAudCents } from "@/lib/money";
import { cn } from "@/lib/utils";

export const OUTCOME_LABEL: Record<JourneyOutcome, { label: string; tone: Tone }> = {
  open: { label: "In progress", tone: "info" },
  won: { label: "Paid", tone: "ok" },
  lost: { label: "Closed", tone: "neutral" },
  stopped: { label: "Stopped", tone: "neutral" },
};

/** Eight segments, one per stage; reached stages fill, the current one is marked. Text carries the meaning too. */
export function JourneyStepper({ journey, className }: { journey: DealJourney; className?: string }) {
  const at = stageIndex(journey);
  const outcome = journeyOutcome(journey);
  return (
    <div className={cn("min-w-48", className)}>
      <div className="flex items-center gap-0.5" role="img" aria-label={`Stage ${at + 1} of ${JOURNEY_STAGES.length}`}>
        {JOURNEY_STAGES.map((s, i) => (
          <div
            key={s.key}
            title={`${s.label}${journey[s.field] ? `: ${new Date(journey[s.field]!).toLocaleDateString("en-AU")}` : ""}`}
            className={cn(
              "h-1.5 flex-1 rounded-full",
              i < at || (i === at && outcome === "won")
                ? "bg-success"
                : i === at
                  ? outcome === "lost" || outcome === "stopped"
                    ? "bg-foreground-lighter"
                    : "bg-brand-button"
                  : "bg-surface-200",
            )}
          />
        ))}
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">{at >= 0 ? JOURNEY_STAGES[at]!.label : "Not started"}</span>
        <span className="text-foreground-lighter">
          {at >= 0 ? <DateTime value={journey[JOURNEY_STAGES[at]!.field]} /> : null}
        </span>
      </div>
    </div>
  );
}

/** Businesses that reached each stage, with the step-to-step conversion. */
export function JourneyFunnel({ journeys }: { journeys: DealJourney[] }) {
  const reached = JOURNEY_STAGES.map((_, i) => journeys.filter((j) => stageIndex(j) >= i).length);
  const max = Math.max(1, reached[0] ?? 0);
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
      {JOURNEY_STAGES.map((s, i) => {
        const count = reached[i]!;
        const prev = i === 0 ? null : reached[i - 1]!;
        return (
          <li key={s.key} className="rounded-xl border bg-card p-3 shadow-card">
            <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-foreground-lighter">
              <span className="flex size-4 items-center justify-center rounded-full bg-surface-200 text-[10px] tabular-nums text-foreground-light">
                {i + 1}
              </span>
              {s.short}
            </div>
            <div className="mt-1.5 text-2xl font-semibold tabular-nums text-heading">{count.toLocaleString("en-AU")}</div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-200" aria-hidden>
              <div className="h-full rounded-full bg-brand-button" style={{ width: `${(count / max) * 100}%` }} />
            </div>
            <div className="mt-1.5 text-[11px] text-foreground-lighter">
              {prev === null ? s.label : prev === 0 ? "—" : `${Math.round((count / prev) * 100)}% of previous`}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Vertical timeline for one business, with links to each record. */
export function DealJourneyTimeline({ journey }: { journey: DealJourney }) {
  const at = stageIndex(journey);
  const attention = journeyAttention(journey);
  const outcome = journeyOutcome(journey);
  const link = (href: string, label: string) => (
    <Link href={href} className="text-brand-link hover:underline">
      {label}
    </Link>
  );
  const notes: Record<string, React.ReactNode> = {
    emailed: `${journey.emails_sent} campaign ${journey.emails_sent === 1 ? "email" : "emails"}${journey.delivered_at ? ", delivered" : ""}${journey.bounced ? ", bounced" : ""}`,
    replied: journey.conversation_id ? link(`/inbox/${journey.conversation_id}`, "Open conversation") : null,
    negotiating: journey.negotiation_id ? link(`/negotiations/${journey.negotiation_id}`, `Negotiation · ${journey.negotiation_status?.replace(/_/g, " ")}`) : null,
    agreed: journey.agreement_id ? link(`/agreements/${journey.agreement_id}`, `Agreement · ${journey.agreement_status?.replace(/_/g, " ")}`) : null,
    submitted: journey.cases_total > 0 ? `${journey.cases_submitted} of ${journey.cases_total} cases submitted` : null,
    verified: journey.removals_verified > 0 ? `${journey.removals_verified} removal${journey.removals_verified === 1 ? "" : "s"} verified` : null,
    invoiced: journey.invoice_id ? link(`/invoices/${journey.invoice_id}`, `${formatAudCents(journey.invoiced_cents)} · ${journey.invoice_status?.replace(/_/g, " ")}`) : null,
    paid: journey.paid_cents > 0 ? `${formatAudCents(journey.paid_cents)} received` : null,
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={OUTCOME_LABEL[outcome].tone}>{OUTCOME_LABEL[outcome].label}</StatusBadge>
        {attention ? <StatusBadge tone={attention.tone}>{attention.label}</StatusBadge> : null}
      </div>
      <ol className="relative space-y-0">
        {JOURNEY_STAGES.map((s, i) => {
          const date = journey[s.field];
          const done = Boolean(date) || i < at;
          return (
            <li key={s.key} className="relative flex gap-3 pb-3 last:pb-0">
              {i < JOURNEY_STAGES.length - 1 ? (
                <span aria-hidden className={cn("absolute left-[9px] top-5 h-[calc(100%-12px)] w-px", done ? "bg-success" : "bg-border")} />
              ) : null}
              <span
                aria-hidden
                className={cn(
                  "relative z-10 mt-0.5 flex size-[19px] shrink-0 items-center justify-center rounded-full border text-[10px]",
                  done ? "border-success/40 bg-success/15 text-success" : i === at + 1 ? "border-brand-button bg-card" : "bg-card text-foreground-lighter",
                )}
              >
                {done ? <CheckIcon className="size-3" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className={cn("text-sm", done ? "font-medium text-foreground" : "text-foreground-lighter")}>{s.label}</span>
                  <span className="text-xs text-foreground-lighter">{date ? <DateTime value={date} /> : done ? "done" : "—"}</span>
                </div>
                {done && notes[s.key] ? <div className="text-xs text-foreground-light">{notes[s.key]}</div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
