"use client";

import { ExternalLinkIcon, RadioTowerIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { StarRating } from "@/components/common/star-rating";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { classificationLabel } from "@/lib/intelligence/classification";
import { rulesAssessor } from "@/lib/intelligence/rules-assessor";
import type { LiveListing } from "@/lib/providers/types";
import { cn } from "@/lib/utils";
import { loadLiveListing, loadPlaceLiveListing, type LiveListingResult } from "@/server/actions/live-listing";

/** A CRM business with a linked place, or a swept place that may not be in the CRM. */
export type LiveListingTarget = { businessId: string } | { organisationId: string; placeId: string };

/**
 * A business's listing as the provider shows it right now: rating, review
 * count and up to five reviews. Loaded only when a person asks (each load is
 * a provider call, paid outside the free allowance), kept only in this
 * component's memory, and shown with the provider's attribution. Policy
 * hints are worked out here in the browser and never saved.
 */
export function LiveListingPanel({ compact = false, ...target }: LiveListingTarget & { compact?: boolean }) {
  const [result, setResult] = useState<LiveListingResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const load = () =>
    startTransition(async () => {
      setError(null);
      const res = "businessId" in target ? await loadLiveListing(target) : await loadPlaceLiveListing(target);
      if (res.ok) setResult(res.data);
      else setError(res.error);
    });

  if (!result) {
    return (
      <div className={cn("space-y-2", compact ? "text-[13px]" : "text-sm")}>
        <p className="text-foreground-light">
          The live rating and up to five of the most relevant reviews, fetched now and not stored. Each load is one provider call.
        </p>
        <Button variant="outline" size="sm" onClick={load} disabled={pending}>
          {pending ? <Spinner /> : <RadioTowerIcon />} {pending ? "Loading…" : "Show live listing"}
        </Button>
        {error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }
  return <ListingView result={result} pending={pending} onReload={load} error={error} compact={compact} />;
}

function ListingView({
  result,
  pending,
  onReload,
  error,
  compact,
}: {
  result: LiveListingResult;
  pending: boolean;
  onReload: () => void;
  error: string | null;
  compact: boolean;
}) {
  const { listing } = result;
  const [hints, setHints] = useState(false);
  const fetchedAt = new Date(result.fetched_at);
  return (
    <div className={cn("space-y-3", compact ? "text-[13px]" : "text-sm")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StarRating value={listing.rating} count={listing.review_count} size="md" />
          {listing.is_synthetic ? <StatusBadge tone="info">Synthetic</StatusBadge> : <StatusBadge tone="ok">Live</StatusBadge>}
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => setHints((v) => !v)} aria-pressed={hints}>
            <ShieldAlertIcon /> {hints ? "Hide policy hints" : "Policy hints"}
          </Button>
          <Button variant="ghost" size="sm" onClick={onReload} disabled={pending} title="Fetch again (one more provider call)">
            {pending ? <Spinner /> : <RefreshCwIcon />} Reload
          </Button>
        </div>
      </div>
      {listing.name ? <p className="font-medium text-foreground">{listing.name}</p> : null}
      {error ? (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      {listing.reviews.length === 0 ? (
        <p className="text-foreground-lighter">The listing returned no reviews.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {listing.reviews.map((r, i) => (
            <LiveReviewItem key={`${r.author_name}:${i}`} review={r} index={i} hints={hints} />
          ))}
        </ul>
      )}
      <p className="text-xs text-foreground-lighter">
        {listing.attributions.map((a, i) => (
          <span key={i}>
            {i > 0 ? " · " : ""}
            {a.url ? (
              <a href={a.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                {a.text}
              </a>
            ) : (
              a.text
            )}
          </span>
        ))}
        {" · "}via {result.provider}, {fetchedAt.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}. Shown only; not stored.
        {listing.maps_url ? (
          <>
            {" "}
            <a href={listing.maps_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-brand-link hover:underline">
              Open in Google Maps <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
          </>
        ) : null}
      </p>
    </div>
  );
}

function LiveReviewItem({ review, index, hints }: { review: LiveListing["reviews"][number]; index: number; hints: boolean }) {
  const assessment = useMemo(() => {
    if (!hints) return null;
    return rulesAssessor.assess(
      {
        review_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        rating: review.rating,
        text: review.text,
        published_at: review.published_at ?? new Date().toISOString(),
      },
      new Date(),
    );
  }, [hints, index, review]);
  return (
    <li className="space-y-1 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StarRating value={review.rating} size="xs" />
          {review.author_url ? (
            <a href={review.author_url} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-foreground hover:underline">
              {review.author_name}
            </a>
          ) : (
            <span className="text-xs font-medium text-foreground">{review.author_name}</span>
          )}
        </div>
        {review.relative_time ? <span className="text-xs text-foreground-lighter">{review.relative_time}</span> : null}
      </div>
      {review.text ? (
        <p className="whitespace-pre-line text-foreground-light">{review.text}</p>
      ) : (
        <p className="text-foreground-lighter italic">Rating only, no text.</p>
      )}
      {assessment ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
          <StatusBadge tone={assessment.potential_violation ? "warning" : assessment.eligibility === "needs_review" ? "info" : "neutral"}>
            {assessment.potential_violation ? "Possible policy issue" : assessment.eligibility === "needs_review" ? "Needs a closer look" : "No issue found"}
          </StatusBadge>
          <span className="text-foreground-lighter">{classificationLabel(assessment.classification)}</span>
        </div>
      ) : null}
    </li>
  );
}
