import type { ReactNode } from "react";
import { StatusBadge, toneForStatus } from "@/components/common/status-badge";
import type { Assessment } from "@/lib/data/queries";
import { classificationLabel } from "@/lib/intelligence/classification";

type Span = Assessment["evidence"][number];

/**
 * Review text as data: rendered as text (never markup), with the assessor's
 * evidence spans highlighted. Offsets are Unicode code points, matching the
 * assessor and the database's char_length().
 */
export function ReviewText({ text, evidence = [] }: { text: string | null; evidence?: readonly Span[] }) {
  if (!text) return <span className="text-foreground-lighter italic">Rating only, no text</span>;
  const chars = Array.from(text);
  const spans = evidence
    .filter((s) => s.start >= 0 && s.end <= chars.length && s.start < s.end)
    .toSorted((a, b) => a.start - b.start || b.end - a.end);
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const s of spans) {
    if (s.start < pos) continue; // overlapping spans: the first one wins
    if (s.start > pos) parts.push(chars.slice(pos, s.start).join(""));
    parts.push(
      <mark key={`${s.start}-${s.end}`} title={s.label} className="rounded-sm bg-warning/20 px-0.5 text-foreground">
        {chars.slice(s.start, s.end).join("")}
      </mark>,
    );
    pos = s.end;
  }
  if (pos < chars.length) parts.push(chars.slice(pos).join(""));
  return <span className="whitespace-pre-line break-words">{parts}</span>;
}

/** 1–5 stars as text, so the rating reads without colour or glyph support. */
export function StarRating({ rating }: { rating: number }) {
  return (
    <span className="whitespace-nowrap tabular-nums" aria-label={`${rating} out of 5 stars`}>
      <span aria-hidden>{"★".repeat(rating)}</span>
      <span aria-hidden className="text-foreground-lighter">
        {"★".repeat(5 - rating)}
      </span>
    </span>
  );
}

const ELIGIBILITY_LABELS: Record<string, string> = {
  potentially_eligible: "Potential violation",
  needs_review: "Needs legal or records review",
  not_eligible: "Not grounds for a dispute",
};

export function eligibilityLabel(value: string): string {
  return ELIGIBILITY_LABELS[value] ?? value;
}

const VERIFICATION_LABELS: Record<string, string> = {
  unverified: "Not verified",
  confirmed: "Confirmed by a person",
  corrected: "Corrected by a person",
};

/** Classification, eligibility and verification for one assessment; the person's decision wins over the assessor's. */
export function AssessmentBadges({ assessment }: { assessment: Assessment }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <StatusBadge tone={toneForStatus(assessment.effective_eligibility)}>
        {classificationLabel(assessment.effective_classification)}
      </StatusBadge>
      <span className="text-xs text-foreground-light">{eligibilityLabel(assessment.effective_eligibility)}</span>
      <StatusBadge tone={toneForStatus(assessment.verification_status)}>
        {VERIFICATION_LABELS[assessment.verification_status] ?? assessment.verification_status}
      </StatusBadge>
      {assessment.verification_status === "corrected" ? (
        <span className="text-xs text-foreground-lighter">
          Assessor said: {classificationLabel(assessment.classification)}
        </span>
      ) : null}
    </div>
  );
}
