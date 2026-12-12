"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useState, type ReactNode } from "react";
import { StarRating } from "@/components/common/star-rating";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { BUSINESS_REVIEWS_LIMIT, fetchBusinessReviews, fetchReviewIndicators } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { RatingBreakdown, RatingHeadline } from "./rating-breakdown";
import { ReviewBrowser } from "./review-browser";

const STALE_MS = 60_000;

/**
 * A business's rating that opens a side drawer with its reviews: every stored
 * review, filtered by star score (with each score's count), searched or
 * sorted, and how the average is worked out. Both load when the pointer or
 * focus reaches the rating, so they are usually ready by the time it opens.
 */
export function RatingPopover({
  businessId,
  name,
  rating,
  count,
  provider,
  size = "sm",
}: {
  businessId: string;
  /** The business's name, for the drawer's title. */
  name?: string;
  rating: number | null;
  count?: number | null;
  /** Where the shown rating came from, e.g. the latest snapshot's provider. */
  provider?: string | null;
  size?: "xs" | "sm" | "md";
}) {
  const supabase = useMemo(() => createClient(), []);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"reviews" | "breakdown">("reviews");
  const panelId = useId();
  const indicatorsQuery = {
    queryKey: ["review-indicators", businessId] as const,
    queryFn: () => fetchReviewIndicators(supabase, businessId),
    staleTime: STALE_MS,
  };
  const reviewsQuery = {
    queryKey: ["business-reviews", businessId] as const,
    queryFn: () => fetchBusinessReviews(supabase, businessId),
    staleTime: STALE_MS,
  };
  const indicators = useQuery({ ...indicatorsQuery, enabled: open });
  const reviews = useQuery({ ...reviewsQuery, enabled: open && Boolean(indicators.data) });
  const prefetch = () => {
    void queryClient.prefetchQuery(indicatorsQuery);
    void queryClient.prefetchQuery(reviewsQuery);
  };

  if (rating === null) return <StarRating value={null} />;

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTab("reviews");
      }}
    >
      <SheetTrigger asChild>
        <button
          type="button"
          onPointerEnter={prefetch}
          onFocus={prefetch}
          className="-mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-surface-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-200"
          aria-label={`Rated ${rating.toFixed(1)}${count ? ` from ${count.toLocaleString("en-AU")} reviews` : ""}. Show the reviews and how the rating is made up`}
        >
          <StarRating value={rating} count={count} size={size} />
          <ChevronRightIcon className="size-3 text-foreground-lighter" aria-hidden />
        </button>
      </SheetTrigger>
      <SheetContent side="right" className="gap-0 overflow-hidden p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <div className="shrink-0 border-b px-4 py-3 pr-12">
          <SheetTitle className="truncate text-base">{name ?? "Reviews"}</SheetTitle>
          <SheetDescription className="text-xs">Reviews on record and how the rating is made up</SheetDescription>
        </div>
        {indicators.isPending ? (
          <div className="flex items-center gap-2 p-4 py-6 text-[13px] text-foreground-lighter">
            <Spinner /> Loading the reviews…
          </div>
        ) : indicators.isError ? (
          <p className="p-4 text-[13px] text-foreground-light">The reviews could not be loaded. Try again in a moment.</p>
        ) : indicators.data ? (
          <>
            <div className="flex items-center justify-between gap-3 border-b bg-surface-75 px-4 py-3">
              <RatingHeadline indicators={indicators.data} compact />
              <Link
                href={`/businesses/${businessId}`}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand-link hover:underline"
              >
                Open business <ArrowRightIcon className="size-3" aria-hidden />
              </Link>
            </div>
            <div role="tablist" aria-label="Rating views" className="flex shrink-0 gap-1 border-b px-4 pt-2">
              <Tab selected={tab === "reviews"} onSelect={() => setTab("reviews")} controls={`${panelId}-reviews`}>
                Reviews
                {reviews.data ? <span className="text-foreground-lighter tabular-nums">{reviews.data.length.toLocaleString("en-AU")}</span> : null}
              </Tab>
              <Tab selected={tab === "breakdown"} onSelect={() => setTab("breakdown")} controls={`${panelId}-breakdown`}>
                Rating breakdown
              </Tab>
            </div>
            {tab === "reviews" ? (
              <div id={`${panelId}-reviews`} role="tabpanel" className="flex min-h-0 flex-1 flex-col">
                {reviews.isPending ? (
                  <ReviewsSkeleton />
                ) : reviews.isError ? (
                  <p className="px-4 py-6 text-[13px] text-foreground-light">The reviews could not be loaded. Try again in a moment.</p>
                ) : (
                  <ReviewBrowser reviews={reviews.data} capped={reviews.data.length >= BUSINESS_REVIEWS_LIMIT} className="flex-1" />
                )}
              </div>
            ) : (
              <div id={`${panelId}-breakdown`} role="tabpanel" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-3">
                <RatingBreakdown indicators={indicators.data} compact headline={false} />
              </div>
            )}
          </>
        ) : (
          <div className="space-y-3 p-4 text-[13px]">
            <StarRating value={rating} count={count} size="md" />
            <p className="text-foreground-light">
              Listed rating{provider ? ` via ${provider}` : ""}. This business&apos;s reviews have not been retrieved yet, so there are no
              reviews to show or break down by stars.
            </p>
            <Link href={`/businesses/${businessId}`} className="text-brand-link hover:underline">
              Open the business to retrieve its reviews
            </Link>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Tab({ selected, onSelect, controls, children }: { selected: boolean; onSelect: () => void; controls: string; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      aria-controls={controls}
      onClick={onSelect}
      className={cn(
        "-mb-px inline-flex items-center gap-1.5 border-b-2 px-2 pb-2 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        selected ? "border-brand text-foreground" : "border-transparent text-foreground-lighter hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ReviewsSkeleton() {
  return (
    <div className="space-y-3 px-4 py-3" aria-busy="true" aria-label="Loading the reviews">
      <Skeleton className="h-8 w-full rounded-lg" />
      <div className="flex gap-1.5">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-12 rounded-lg" />
        ))}
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="flex gap-2.5 pt-2">
          <Skeleton className="size-7 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}
