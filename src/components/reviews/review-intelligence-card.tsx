import {
  CalendarClockIcon,
  CircleAlertIcon,
  CrosshairIcon,
  DatabaseIcon,
  InfoIcon,
  ListChecksIcon,
  ShieldAlertIcon,
  StarIcon,
  ThumbsDownIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { BusinessReviewIntelligence, ReviewIndicators } from "@/lib/data/queries";
import { classificationLabel, CONFIDENCE_LEVELS } from "@/lib/intelligence/classification";
import { AnalyseReviewsButton } from "./analysis-controls";
import { RatingBreakdown } from "./rating-breakdown";
import { ReviewExcerpt, type ExcerptReview } from "./review-excerpt";
import { AssessmentBadges, eligibilityLabel } from "./review-text";
import { VerifyAssessmentDialog, type VerifiableAssessment } from "./verify-assessment-dialog";

const n = (v: number) => v.toLocaleString("en-AU");

function Tile({ label, icon: Icon, value, hint }: { label: string; icon: LucideIcon; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-lg border bg-surface-100 p-3">
      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground-lighter">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </div>
      <div className="mt-1.5 text-lg font-semibold text-foreground tabular-nums">{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-foreground-lighter">{hint}</div> : null}
    </div>
  );
}

/** Says plainly whether the numbers describe every review or only what the provider returned. */
export function datasetLabel(ind: Pick<ReviewIndicators, "dataset" | "retrieved_count" | "reported_review_count">): string {
  if (ind.dataset === "none") return "No reviews retrieved";
  if (ind.dataset === "complete") return `All ${ind.retrieved_count} reviews`;
  return ind.reported_review_count !== null
    ? `Sample: ${ind.retrieved_count} of ${ind.reported_review_count} listed reviews`
    : `Sample of ${ind.retrieved_count} reviews`;
}

export function ReviewIntelligenceCard({
  businessId,
  data,
  opportunityId,
  canAnalyse,
  canVerify,
}: {
  businessId: string;
  data: BusinessReviewIntelligence;
  opportunityId: string | null;
  canAnalyse: boolean;
  canVerify: boolean;
}) {
  const ind = data.indicators;
  const latest = data.retrievals[0];
  const active = latest && (latest.status === "queued" || latest.status === "running");
  const hasData = Boolean(ind && ind.dataset !== "none");
  return (
    <div className="space-y-4">
      <SectionCard
        title="Review intelligence"
        icon={StarIcon}
        description="Reviews retrieved under the provider's licence and kept only for its retention period. Figures describe the retrieved reviews only; a sample is never scaled up to the whole listing."
        actions={
          opportunityId || (canAnalyse && !active) ? (
            <div className="flex flex-wrap justify-end gap-2">
              {opportunityId ? (
                <Button variant="outline" size="sm" asChild>
                  <Link href={`/opportunities/${opportunityId}`}>
                    <CrosshairIcon /> View opportunity
                  </Link>
                </Button>
              ) : null}
              {canAnalyse && !active ? <AnalyseReviewsButton businessId={businessId} hasData={hasData} /> : null}
            </div>
          ) : null
        }
        contentClassName="space-y-4"
      >
        {active ? (
          <div className="flex items-start gap-2 rounded-lg border bg-surface-100 px-3 py-2 text-sm text-foreground-light" role="status">
            <Spinner className="mt-0.5 shrink-0" />
            <span>
              Retrieval {latest.status}: {latest.pages_fetched} page(s) so far.{" "}
              {latest.waiting_reason ? <span>{latest.waiting_reason}</span> : null}
            </span>
          </div>
        ) : null}
        {latest?.status === "failed" && latest.error ? (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Last retrieval failed: {latest.error}</span>
          </div>
        ) : null}
        {!ind || ind.dataset === "none" ? (
          <EmptyState
            icon={StarIcon}
            className="py-8"
            title={latest ? "No reviews are stored for this business" : "Reviews have not been analysed yet"}
            description={
              canAnalyse
                ? "Analysing retrieves the listing's reviews through the licensed provider and assesses each one."
                : undefined
            }
          />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Tile
                label="Dataset"
                icon={DatabaseIcon}
                value={<StatusBadge tone={toneForStatus(ind.dataset)}>{ind.dataset === "complete" ? "Complete" : "Sample"}</StatusBadge>}
                hint={datasetLabel(ind)}
              />
              <Tile
                label="Negative (1–2 stars)"
                icon={ThumbsDownIcon}
                value={
                  <>
                    {n(ind.negative_count)}
                    {ind.negative_share !== null ? (
                      <span className="text-sm font-normal text-foreground-lighter"> · {(ind.negative_share * 100).toFixed(0)}%</span>
                    ) : null}
                  </>
                }
                hint={`${ind.recent_negative_count} in the last 90 days${ind.dataset === "sample" ? ", of the sample" : ""}`}
              />
              <Tile
                label="Potential violations"
                icon={ShieldAlertIcon}
                value={
                  <>
                    {n(ind.flagged_count)}
                    <span className="text-sm font-normal text-foreground-lighter"> flagged · {n(ind.confirmed_count)} confirmed</span>
                  </>
                }
                hint={ind.needs_review_count > 0 ? `${ind.needs_review_count} need legal or records review` : "Flags need a person to confirm"}
              />
              <Tile
                label="Assessed"
                icon={ListChecksIcon}
                value={
                  <>
                    {n(ind.assessed_count)}
                    <span className="text-sm font-normal text-foreground-lighter"> of {n(ind.retrieved_count)}</span>
                  </>
                }
                hint={ind.last_assessed_at ? <DateTime value={ind.last_assessed_at} /> : undefined}
              />
            </div>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,26rem)_1fr]">
              <RatingBreakdown indicators={ind} />
              <div className="space-y-2 text-xs text-foreground-light">
                {ind.latest_review_at ? (
                  <p className="flex items-start gap-1.5">
                    <CalendarClockIcon className="mt-px size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
                    <span>
                      Latest review <DateTime value={ind.latest_review_at} />; median age {ind.median_review_age_days ?? "—"} days.
                    </span>
                  </p>
                ) : null}
                <p className="flex items-start gap-1.5">
                  <InfoIcon className="mt-px size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
                  <span>Reviews a later retrieval did not return are marked &ldquo;not returned&rdquo;, never assumed removed.</span>
                </p>
              </div>
            </div>
          </>
        )}
      </SectionCard>
      {data.reviews.length > 0 ? <ReviewsTable reviews={data.reviews} canVerify={canVerify} /> : null}
    </div>
  );
}

type StoredReview = BusinessReviewIntelligence["reviews"][number];

const VERIFICATION_FACET = [
  { value: "unverified", label: "Not verified" },
  { value: "confirmed", label: "Confirmed by a person" },
  { value: "corrected", label: "Corrected by a person" },
];

/** The stored reviews (newest first): searchable, filterable by stars and assessment, with verification for reviewers. */
function ReviewsTable({ reviews, canVerify }: { reviews: StoredReview[]; canVerify: boolean }) {
  const outcomes = [...new Set(reviews.map((r) => r.assessment?.effective_eligibility ?? "awaiting"))].sort();
  const classifications = [...new Set(reviews.flatMap((r) => (r.assessment ? [r.assessment.effective_classification] : [])))].sort((a, b) =>
    classificationLabel(a).localeCompare(classificationLabel(b)),
  );
  const providers = [...new Set(reviews.map((r) => r.provider_key))].sort();
  const notReturned = reviews.some((r) => r.last_observation === "not_returned");
  const rows: DataRow[] = reviews.map((r) => {
    const a = r.assessment;
    // One object for both the review cell and the verify dialog, so the page sends the text once.
    const verifiable: VerifiableAssessment | null = a
      ? {
          id: a.id,
          classification: a.classification,
          verification_status: a.verification_status,
          reasons: a.reasons,
          evidence: a.evidence,
          rating: r.rating,
          text: r.text,
        }
      : null;
    const review: ExcerptReview = verifiable ?? { rating: r.rating, text: r.text, evidence: [] };
    return {
      id: r.id,
      search: `${r.text ?? ""} ${r.author_label ?? ""} ${a ? `${classificationLabel(a.effective_classification)} ${eligibilityLabel(a.effective_eligibility)} ${a.reasons.join(" ")}` : ""}`,
      facets: {
        rating: String(r.rating),
        outcome: a?.effective_eligibility ?? "awaiting",
        classification: a?.effective_classification ?? null,
        verification: a?.verification_status ?? null,
        observation: r.last_observation,
        provider: r.provider_key,
      },
      sort: {
        stars: r.rating,
        assessment: a ? classificationLabel(a.effective_classification) : null,
        // Ranked so sorting reads low → medium → high; the CSV carries the word.
        confidence: a ? (CONFIDENCE_LEVELS as readonly string[]).indexOf(a.confidence) : null,
        published: r.published_at,
        last_seen: r.last_observed_at,
        kept: r.retain_until,
      },
      export: {
        review: r.text ?? "",
        assessment: a ? `${classificationLabel(a.effective_classification)} (${eligibilityLabel(a.effective_eligibility)})` : "Awaiting assessment",
        confidence: a ? humanise(a.confidence) : null,
      },
      cells: {
        review: (
          <div className="max-w-xl min-w-72 whitespace-normal">
            <ReviewExcerpt
              review={review}
              meta={
                <>
                  <SyntheticBadge synthetic={r.is_synthetic} />
                  {r.last_observation === "not_returned" ? <StatusBadge tone="neutral">Not returned by the last retrieval</StatusBadge> : null}
                  {r.author_label ? (
                    <span className="inline-flex items-center gap-1 text-xs text-foreground-lighter">
                      <UserIcon className="size-3" aria-hidden />
                      {r.author_label}
                    </span>
                  ) : null}
                </>
              }
            />
          </div>
        ),
        assessment: a ? (
          <div className="max-w-72 whitespace-normal">
            <AssessmentBadges assessment={a} />
            {a.reasons[0] ? <div className="mt-1.5 text-xs text-foreground-lighter">{a.reasons[0]}</div> : null}
            <div className="mt-1 text-xs text-foreground-lighter">
              {humanise(a.confidence)} confidence · {a.assessor_key} {a.assessor_version}
            </div>
          </div>
        ) : (
          <span className="text-xs text-foreground-light">Awaiting assessment</span>
        ),
        stars: <span className="tabular-nums">{r.rating}</span>,
        confidence: a ? <span className="text-xs">{humanise(a.confidence)}</span> : "—",
        published: <DateTime value={r.published_at} />,
        last_seen: <DateTime value={r.last_observed_at} />,
        kept: <DateTime value={r.retain_until} relative={false} />,
        verify: canVerify && verifiable ? <VerifyAssessmentDialog assessment={verifiable} /> : null,
      },
    };
  });

  return (
    <section className="space-y-3">
      <SectionHeading
        title="Reviews"
        description={`The ${n(reviews.length)} most recently published stored reviews. Review text is shown as data, with the assessor's evidence highlighted.`}
      />
      <DataTable
        noun="reviews"
        searchPlaceholder="Search review text or author"
        columns={[
          { key: "review", header: "Review" },
          { key: "stars", header: "Stars", align: "right", format: "number", summary: "avg", hidden: true },
          { key: "assessment", header: "Assessment", sortable: true },
          { key: "confidence", header: "Confidence", hidden: true },
          { key: "published", header: "Published", sortable: true, hideBelow: "md", format: "date" },
          { key: "last_seen", header: "Last returned", format: "date", hidden: true },
          { key: "kept", header: "Kept until", format: "date", hidden: true },
          ...(canVerify ? [{ key: "verify", header: "Verify", align: "right" as const, srOnlyHeader: true }] : []),
        ]}
        facets={[
          {
            key: "rating",
            label: "Stars",
            allLabel: "Any rating",
            options: [5, 4, 3, 2, 1].map((s) => ({ value: String(s), label: `${s} star${s === 1 ? "" : "s"}` })),
          },
          {
            key: "outcome",
            label: "Assessment",
            allLabel: "Any assessment",
            options: outcomes.map((o) => ({ value: o, label: o === "awaiting" ? "Awaiting assessment" : eligibilityLabel(o) })),
          },
          ...(classifications.length > 1
            ? [
                {
                  key: "classification",
                  label: "Classification",
                  allLabel: "Any classification",
                  options: classifications.map((c) => ({ value: c, label: classificationLabel(c) })),
                },
              ]
            : []),
          { key: "verification", label: "Verification", allLabel: "Any verification", options: VERIFICATION_FACET },
          ...(providers.length > 1 ? [{ key: "provider", label: "Provider", allLabel: "Any provider", options: providers.map((p) => ({ value: p, label: p })) }] : []),
          ...(notReturned
            ? [
                {
                  key: "observation",
                  label: "Last retrieval",
                  allLabel: "Returned or not",
                  options: [
                    { value: "returned", label: "Returned by the last retrieval" },
                    { value: "not_returned", label: "Not returned by the last retrieval" },
                  ],
                },
              ]
            : []),
        ]}
        rows={rows}
        defaultSort={{ key: "published", dir: "desc" }}
        pageSize={10}
        empty={<EmptyState icon={StarIcon} title="No reviews stored" />}
      />
    </section>
  );
}
