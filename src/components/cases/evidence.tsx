import {
  BookOpenIcon,
  CameraIcon,
  FileIcon,
  GavelIcon,
  MessageSquareQuoteIcon,
  StarIcon,
  type LucideIcon,
} from "lucide-react";
import { DateTime } from "@/components/common/date-time";
import { StarRating } from "@/components/common/star-rating";
import { humanise } from "@/components/common/status-badge";
import { cn } from "@/lib/utils";

/*
 * Presentation helpers for case evidence, shared by the case record and
 * Evidence Management. Server-safe (no "use client").
 */

const KIND_ICONS: Record<string, LucideIcon> = {
  review_snapshot: StarIcon,
  policy_reference: BookOpenIcon,
  screenshot: CameraIcon,
  customer_statement: MessageSquareQuoteIcon,
  official_decision: GavelIcon,
  other: FileIcon,
};

/** Icon and label for an evidence kind. */
export function EvidenceKind({ kind, className }: { kind: string; className?: string }) {
  const Icon = KIND_ICONS[kind] ?? FileIcon;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <Icon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
      {humanise(kind)}
    </span>
  );
}

/** The review as it was captured: stars, author, date and text. */
export function ReviewSnapshot({ content, className }: { content: Record<string, unknown> | null; className?: string }) {
  if (!content) return null;
  const rating = typeof content.rating === "number" ? content.rating : null;
  const text = typeof content.text === "string" ? content.text : "";
  const author = typeof content.author_label === "string" ? content.author_label : "";
  const published = typeof content.published_at === "string" ? content.published_at : null;
  return (
    <blockquote className={cn("space-y-1.5 rounded-md border-l-2 border-rating/60 bg-surface-100 px-3 py-2 text-foreground-light", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-lighter">
        {rating !== null ? <StarRating value={rating} precision={0} size="xs" /> : null}
        {author ? <span>{author}</span> : null}
        {published ? (
          <span>
            <DateTime value={published} relative={false} />
          </span>
        ) : null}
      </div>
      <p className="text-sm whitespace-pre-wrap">{text || "(no text)"}</p>
    </blockquote>
  );
}
