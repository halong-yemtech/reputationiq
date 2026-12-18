import { StatusBadge, type Tone } from "@/components/common/status-badge";
import {
  GOOGLE_EMAIL_KIND_LABELS,
  GOOGLE_EMAIL_STATUS_LABELS,
  GOOGLE_MATCH_LABELS,
  type GoogleEmailKind,
  type GoogleEmailStatus,
  type GoogleMatchMethod,
} from "@/lib/google/report-email";

/*
 * How Google's emails read in lists: what Google says, where the email stands
 * and how it was matched. Status always carries text; colour only supports it.
 */

const KIND_TONES: Record<GoogleEmailKind, Tone> = {
  removed: "ok",
  not_removed: "neutral",
  needs_info: "warning",
  received: "info",
  in_review: "info",
  unknown: "warning",
};

const STATUS_TONES: Record<GoogleEmailStatus, Tone> = {
  pending: "warning",
  info: "info",
  confirmed: "ok",
  dismissed: "neutral",
};

/** "Google says: Removed". */
export function GoogleKindBadge({ kind, prefix = false }: { kind: GoogleEmailKind; prefix?: boolean }) {
  return (
    <StatusBadge tone={KIND_TONES[kind]}>
      {prefix ? "Google says: " : ""}
      {prefix ? GOOGLE_EMAIL_KIND_LABELS[kind].toLowerCase() : GOOGLE_EMAIL_KIND_LABELS[kind]}
    </StatusBadge>
  );
}

export function GoogleEmailStatusBadge({ status }: { status: GoogleEmailStatus }) {
  return <StatusBadge tone={STATUS_TONES[status]}>{GOOGLE_EMAIL_STATUS_LABELS[status]}</StatusBadge>;
}

export function GoogleMatchBadge({ method }: { method: GoogleMatchMethod | null }) {
  return method ? (
    <StatusBadge tone="neutral">{GOOGLE_MATCH_LABELS[method]}</StatusBadge>
  ) : (
    <StatusBadge tone="warning">Needs matching</StatusBadge>
  );
}

/** "2★ review by Jane D., 3 Dec 2026": one reported review, as a confirmation lists it. */
export function reportedReviewLabel(i: { rating: number; author_label: string | null; published_at: string }): string {
  const date = new Date(i.published_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  return `${i.rating}★ review by ${i.author_label ?? "an anonymous reviewer"}, ${date}`;
}
