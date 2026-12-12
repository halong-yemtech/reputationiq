"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { StarRating } from "@/components/common/star-rating";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { fetchReviewIndicators } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";
import { RatingBreakdown } from "./rating-breakdown";

const STALE_MS = 60_000;

/**
 * A business's rating that opens its breakdown: reviews by star rating and
 * how the average is worked out. The breakdown loads when the pointer or
 * focus reaches the rating, so it is usually ready by the time it opens.
 */
export function RatingPopover({
  businessId,
  rating,
  count,
  provider,
  size = "sm",
}: {
  businessId: string;
  rating: number | null;
  count?: number | null;
  /** Where the shown rating came from, e.g. the latest snapshot's provider. */
  provider?: string | null;
  size?: "xs" | "sm" | "md";
}) {
  const supabase = useMemo(() => createClient(), []);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const queryKey = ["review-indicators", businessId] as const;
  const queryFn = () => fetchReviewIndicators(supabase, businessId);
  const query = useQuery({ queryKey, queryFn, enabled: open, staleTime: STALE_MS });
  const prefetch = () => void queryClient.prefetchQuery({ queryKey, queryFn, staleTime: STALE_MS });

  if (rating === null) return <StarRating value={null} />;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onPointerEnter={prefetch}
          onFocus={prefetch}
          className="-mx-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-surface-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-200"
          aria-label={`Rated ${rating.toFixed(1)}${count ? ` from ${count.toLocaleString("en-AU")} reviews` : ""}. Show how the rating is made up`}
        >
          <StarRating value={rating} count={count} size={size} />
          <ChevronDownIcon className="size-3 text-foreground-lighter" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))]">
        {query.isPending ? (
          <div className="flex items-center gap-2 py-6 text-[13px] text-foreground-lighter">
            <Spinner /> Loading the breakdown…
          </div>
        ) : query.isError ? (
          <p className="py-4 text-[13px] text-foreground-light">The breakdown could not be loaded. Try again in a moment.</p>
        ) : query.data ? (
          <RatingBreakdown indicators={query.data} compact />
        ) : (
          <div className="space-y-3 text-[13px]">
            <StarRating value={rating} count={count} size="md" />
            <p className="text-foreground-light">
              Listed rating{provider ? ` via ${provider}` : ""}. This business&apos;s reviews have not been retrieved yet, so there is no
              breakdown by stars.
            </p>
            <Link href={`/businesses/${businessId}`} className="text-brand-link hover:underline">
              Open the business to retrieve its reviews
            </Link>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
