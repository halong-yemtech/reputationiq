import { InfoIcon, StarIcon } from "lucide-react";
import { StarRating } from "@/components/common/star-rating";
import type { ReviewIndicators } from "@/lib/data/queries";
import { cn } from "@/lib/utils";

/*
 * How a business's rating is made up: how many reviews gave each number of
 * stars, and the arithmetic that turns them into an average. The listing's
 * own figure is calculated by the provider over every review it counts, so
 * when we hold a sample (or the provider returned fewer reviews than it
 * counts) the breakdown says so and never presents its average as the
 * listing's. A review that was not returned is never assumed removed.
 */

export type StarCounts = Pick<ReviewIndicators, "star_1" | "star_2" | "star_3" | "star_4" | "star_5">;

export interface RatingMath {
  rows: { stars: 1 | 2 | 3 | 4 | 5; count: number; share: number }[];
  reviews: number;
  points: number;
  /** Exact average of the counted reviews, or null with none. */
  average: number | null;
}

const STARS = [5, 4, 3, 2, 1] as const;
const n = (v: number) => v.toLocaleString("en-AU");
/** One decimal place, halves away from zero, as ratings are shown. */
const oneDecimal = (v: number) => Math.round(v * 10 + Number.EPSILON) / 10;

export function ratingMath(counts: StarCounts): RatingMath {
  const by = { 1: counts.star_1, 2: counts.star_2, 3: counts.star_3, 4: counts.star_4, 5: counts.star_5 };
  const reviews = STARS.reduce((sum, s) => sum + by[s], 0);
  const points = STARS.reduce((sum, s) => sum + s * by[s], 0);
  return {
    rows: STARS.map((stars) => ({ stars, count: by[stars], share: reviews > 0 ? by[stars] / reviews : 0 })),
    reviews,
    points,
    average: reviews > 0 ? points / reviews : null,
  };
}

/** What the breakdown can and cannot say about the listing's own figure. */
function comparison(ind: ReviewIndicators, math: RatingMath): string {
  const listed = ind.reported_rating;
  const listedCount = ind.reported_review_count;
  const avg = math.average;
  if (avg === null) {
    return listed !== null
      ? `No reviews have been retrieved for this business yet, so the ${listed.toFixed(1)} listed by ${ind.reported_provider_key ?? "the provider"} cannot be broken down. Retrieve its reviews from the business page.`
      : "No reviews have been retrieved for this business yet.";
  }
  const exact = avg.toFixed(2);
  if (listed === null) return `The listing reports no overall rating, so this is the average of the ${n(math.reviews)} retrieved reviews.`;
  if (ind.dataset === "sample") {
    return `These ${n(math.reviews)} reviews are a sample${listedCount !== null ? ` of the ${n(listedCount)} on the listing` : ""}, so their average (${exact}) is an estimate and can differ from the listed ${listed.toFixed(1)}. Retrieve every review for the full breakdown.`;
  }
  if (listedCount !== null && listedCount !== math.reviews) {
    return `The listing counts ${n(listedCount)} reviews and the provider returned ${n(math.reviews)}, so this average (${exact}) can differ from the listed ${listed.toFixed(1)}, which the provider works out over all of them.`;
  }
  if (oneDecimal(avg) === oneDecimal(listed)) {
    return `These are all ${n(math.reviews)} reviews on the listing: their average, ${exact}, rounds to the listed ${listed.toFixed(1)}.`;
  }
  return `These are all ${n(math.reviews)} reviews the provider returned. Their average is ${exact}; the provider lists ${listed.toFixed(1)}, a figure it calculates itself.`;
}

/**
 * The rating, reviews by star rating (count and share, never colour alone),
 * the calculation that produces the average, and how it relates to the
 * listing's figure.
 */
/** The listed rating (or the retrieved reviews' average) with its stars and where it comes from. */
export function RatingHeadline({ indicators: ind, compact = false }: { indicators: ReviewIndicators; compact?: boolean }) {
  const math = ratingMath(ind);
  const headline = ind.reported_rating ?? math.average;
  return (
    <div className="flex items-center gap-3">
      <span className={cn("font-semibold tracking-tight text-foreground tabular-nums", compact ? "text-3xl" : "text-4xl")}>
        {headline !== null ? headline.toFixed(1) : "—"}
      </span>
      <div className="min-w-0 space-y-0.5">
        <StarRating value={headline} showValue={false} size="md" />
        <p className="text-xs text-foreground-lighter">
          {ind.reported_rating !== null
            ? `Listed rating · ${n(ind.reported_review_count ?? 0)} reviews${ind.reported_provider_key ? ` · via ${ind.reported_provider_key}` : ""}`
            : `Average of ${n(math.reviews)} retrieved reviews`}
        </p>
      </div>
    </div>
  );
}

export function RatingBreakdown({
  indicators: ind,
  compact = false,
  headline = true,
  className,
}: {
  indicators: ReviewIndicators;
  /** Tighter layout for popovers. */
  compact?: boolean;
  /** Leave out the rating at the top, when it is shown elsewhere. */
  headline?: boolean;
  className?: string;
}) {
  const math = ratingMath(ind);
  const max = Math.max(1, ...math.rows.map((r) => r.count));
  const terms = math.rows.map((r) => `${r.stars} × ${n(r.count)}`).join(" + ");

  return (
    <div className={cn("space-y-4", className)}>
      {headline ? <RatingHeadline indicators={ind} compact={compact} /> : null}

      {math.reviews > 0 ? (
        <>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground-light">
              {ind.dataset === "sample" ? `${n(math.reviews)} retrieved reviews (a sample) by stars` : `${n(math.reviews)} retrieved reviews by stars`}
            </p>
            <dl className="space-y-1.5" aria-label="Retrieved reviews by star rating">
              {math.rows.map((r) => (
                <div key={r.stars} className="grid grid-cols-[2.75rem_1fr_5.5rem] items-center gap-2 text-xs">
                  <dt className="flex items-center gap-1 text-foreground-light tabular-nums">
                    {r.stars}
                    <StarIcon className="size-3 fill-rating text-rating" aria-hidden />
                    <span className="sr-only"> star{r.stars === 1 ? "" : "s"}</span>
                  </dt>
                  <dd className="h-2 overflow-hidden rounded-full bg-surface-200" aria-hidden>
                    <div className="h-full rounded-full bg-rating" style={{ width: `${(100 * r.count) / max}%` }} />
                  </dd>
                  <dd className="text-right text-foreground tabular-nums">
                    {n(r.count)}
                    <span className="ml-1.5 inline-block w-9 text-foreground-lighter">{Math.round(r.share * 100)}%</span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="space-y-1.5 rounded-lg border bg-surface-100 p-3 text-xs">
            <p className="font-medium text-foreground">How the average is worked out</p>
            <p className="font-mono text-[11px] leading-relaxed break-words text-foreground-light">
              ({terms}) = {n(math.points)} stars
              <br />
              {n(math.points)} ÷ {n(math.reviews)} review{math.reviews === 1 ? "" : "s"} ={" "}
              <span className="font-semibold text-foreground">{math.average!.toFixed(2)}</span>
              {" "}→ {oneDecimal(math.average!).toFixed(1)}
            </p>
          </div>
        </>
      ) : null}

      <p className="flex items-start gap-1.5 text-xs text-foreground-light">
        <InfoIcon className="mt-px size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
        <span>{comparison(ind, math)}</span>
      </p>
    </div>
  );
}
