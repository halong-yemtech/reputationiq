"use client";

import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ReviewText, StarRating } from "./review-text";

type Span = { rule: string; label: string; start: number; end: number };

export interface ExcerptReview {
  rating: number;
  text: string | null;
  evidence: readonly Span[];
}

/** Code points shown before "Show full review". Reviews up to a quarter longer are shown whole. */
const LIMIT = 280;
/** How far a cut may move to land on a space instead of mid-word. */
const SNAP = 30;
/** Context kept before a highlighted passage that starts late in the review. */
const LEAD = 60;

const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);

/**
 * The part of a long review to show first: its opening, or the first
 * highlighted passage (with a little context) when that starts beyond the
 * opening, so the evidence a reviewer needs is always visible.
 */
export function excerptWindow(chars: readonly string[], evidence: readonly Span[], limit = LIMIT): { start: number; end: number } {
  const length = chars.length;
  if (length <= limit * 1.25) return { start: 0, end: length };
  const first = evidence
    .filter((s) => s.start >= 0 && s.end <= length && s.start < s.end)
    .reduce<Span | null>((m, s) => (!m || s.start < m.start ? s : m), null);
  let start = first && first.end > limit ? Math.max(0, first.start - LEAD) : 0;
  const mustEnd = first ? first.end : 0;
  let end = Math.min(length, Math.max(start + limit, mustEnd));
  if (start > 0) {
    for (let i = start; i < Math.min(start + SNAP, first?.start ?? end); i++) {
      if (isSpace(chars[i])) {
        start = i + 1;
        break;
      }
    }
  }
  if (end < length) {
    for (let i = end; i > Math.max(end - SNAP, start, mustEnd); i--) {
      if (isSpace(chars[i])) {
        end = i;
        break;
      }
    }
  }
  return { start, end };
}

/**
 * One review in a list: its yellow star rating, optional badges beside it,
 * and its text with the assessor's evidence highlighted. Long reviews show an
 * excerpt first; the full text expands in place. Rendered on the client so a
 * list ships each review's data once rather than its markup.
 */
export function ReviewExcerpt({ review, meta, limit = LIMIT }: { review: ExcerptReview; meta?: ReactNode; limit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const chars = review.text ? Array.from(review.text) : [];
  const { start, end } = excerptWindow(chars, review.evidence, limit);
  const truncated = start > 0 || end < chars.length;
  const excerptSpans = review.evidence
    .map((s) => ({ ...s, start: Math.max(s.start, start) - start, end: Math.min(s.end, end) - start }))
    .filter((s) => s.start < s.end);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <StarRating rating={review.rating} />
        {meta}
      </div>
      <p className="text-sm leading-relaxed text-foreground">
        {!truncated || expanded ? (
          <ReviewText text={review.text} evidence={review.evidence} />
        ) : (
          <>
            {start > 0 ? <span className="text-foreground-lighter">… </span> : null}
            <ReviewText text={chars.slice(start, end).join("")} evidence={excerptSpans} />
            {end < chars.length ? <span className="text-foreground-lighter"> …</span> : null}
          </>
        )}
      </p>
      {truncated ? (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 rounded text-xs font-medium text-brand-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {expanded ? <ChevronUpIcon className="size-3.5" aria-hidden /> : <ChevronDownIcon className="size-3.5" aria-hidden />}
          {expanded ? "Show less" : "Show full review"}
        </button>
      ) : null}
    </div>
  );
}
