import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { BusinessReviewIntelligence, ReviewIndicators } from "@/lib/data/queries";
import { AnalyseReviewsButton } from "./analysis-controls";
import { AssessmentBadges, ReviewText, StarRating } from "./review-text";
import { VerifyAssessmentDialog } from "./verify-assessment-dialog";

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-surface-100 p-3">
      <div className="text-xs text-foreground-light">{label}</div>
      <div className="mt-1 text-lg tabular-nums">{value}</div>
      {hint ? <div className="text-xs text-foreground-lighter">{hint}</div> : null}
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

function StarDistribution({ ind }: { ind: ReviewIndicators }) {
  const counts = [ind.star_5, ind.star_4, ind.star_3, ind.star_2, ind.star_1];
  const max = Math.max(1, ...counts);
  return (
    <dl className="space-y-1 text-xs">
      {counts.map((n, i) => (
        <div key={5 - i} className="grid grid-cols-[3rem_1fr_2.5rem] items-center gap-2">
          <dt className="text-foreground-light">{5 - i} star</dt>
          <dd className="h-2 rounded-full bg-surface-200" aria-hidden>
            <div className="h-2 rounded-full bg-foreground-lighter" style={{ width: `${(100 * n) / max}%` }} />
          </dd>
          <dd className="text-right tabular-nums">{n}</dd>
        </div>
      ))}
    </dl>
  );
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
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>Review intelligence</CardTitle>
          <CardDescription>
            Reviews retrieved under the provider&apos;s licence and kept only for its retention period. Figures describe
            the retrieved reviews only; a sample is never scaled up to the whole listing.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {opportunityId ? (
            <Link href={`/opportunities/${opportunityId}`} className="text-sm text-brand-link hover:underline">
              View opportunity
            </Link>
          ) : null}
          {canAnalyse && !active ? <AnalyseReviewsButton businessId={businessId} hasData={Boolean(ind && ind.dataset !== "none")} /> : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {active ? (
          <p className="text-sm text-foreground-light">
            Retrieval {latest.status}: {latest.pages_fetched} page(s) so far.{" "}
            {latest.waiting_reason ? <span>{latest.waiting_reason}</span> : null}
          </p>
        ) : null}
        {latest?.status === "failed" && latest.error ? (
          <p className="text-sm text-destructive">Last retrieval failed: {latest.error}</p>
        ) : null}
        {!ind || ind.dataset === "none" ? (
          <p className="text-sm text-foreground-light">
            {latest ? "No reviews are stored for this business." : "Reviews have not been analysed yet."}
          </p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Dataset"
                value={<StatusBadge tone={toneForStatus(ind.dataset)}>{ind.dataset === "complete" ? "Complete" : "Sample"}</StatusBadge>}
                hint={datasetLabel(ind)}
              />
              <Stat
                label="Negative (1–2 stars)"
                value={`${ind.negative_count}${ind.negative_share !== null ? ` · ${(ind.negative_share * 100).toFixed(0)}%` : ""}`}
                hint={`${ind.recent_negative_count} in the last 90 days${ind.dataset === "sample" ? ", of the sample" : ""}`}
              />
              <Stat
                label="Potential violations"
                value={`${ind.flagged_count} flagged · ${ind.confirmed_count} confirmed`}
                hint={ind.needs_review_count > 0 ? `${ind.needs_review_count} need legal or records review` : "Flags need a person to confirm"}
              />
              <Stat
                label="Assessed"
                value={`${ind.assessed_count} of ${ind.retrieved_count}`}
                hint={ind.last_assessed_at ? <DateTime value={ind.last_assessed_at} /> : undefined}
              />
            </div>
            <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
              <StarDistribution ind={ind} />
              <div className="text-xs text-foreground-light">
                {ind.reported_rating !== null ? (
                  <p>
                    The listing reports {ind.reported_rating.toFixed(1)} stars from {ind.reported_review_count ?? 0} reviews
                    (via {ind.reported_provider_key}).
                  </p>
                ) : null}
                {ind.latest_review_at ? (
                  <p>
                    Latest review <DateTime value={ind.latest_review_at} />; median age {ind.median_review_age_days ?? "—"} days.
                  </p>
                ) : null}
                <p>Reviews a later retrieval did not return are marked &ldquo;not returned&rdquo;, never assumed removed.</p>
              </div>
            </div>
          </>
        )}
      </CardContent>
      {data.reviews.length > 0 ? (
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-80">Review</TableHead>
                <TableHead>Assessment</TableHead>
                <TableHead>Published</TableHead>
                {canVerify ? <TableHead className="sr-only">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.reviews.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="max-w-lg whitespace-normal align-top text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <StarRating rating={r.rating} />
                      <SyntheticBadge synthetic={r.is_synthetic} />
                      {r.last_observation === "not_returned" ? (
                        <StatusBadge tone="neutral">Not returned by the last retrieval</StatusBadge>
                      ) : null}
                    </div>
                    <p className="mt-1">
                      <ReviewText text={r.text} evidence={r.assessment?.evidence ?? []} />
                    </p>
                    {r.author_label ? <div className="mt-1 text-xs text-foreground-lighter">{r.author_label}</div> : null}
                  </TableCell>
                  <TableCell className="max-w-72 whitespace-normal align-top">
                    {r.assessment ? (
                      <>
                        <AssessmentBadges assessment={r.assessment} />
                        {r.assessment.reasons[0] ? (
                          <div className="mt-1 text-xs text-foreground-lighter">{r.assessment.reasons[0]}</div>
                        ) : null}
                        <div className="mt-1 text-xs text-foreground-lighter">
                          {humanise(r.assessment.confidence)} confidence · {r.assessment.assessor_key} {r.assessment.assessor_version}
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-foreground-light">Awaiting assessment</span>
                    )}
                  </TableCell>
                  <TableCell className="align-top">
                    <DateTime value={r.published_at} />
                  </TableCell>
                  {canVerify ? (
                    <TableCell className="text-right align-top">
                      {r.assessment ? (
                        <VerifyAssessmentDialog
                          assessment={{ ...r.assessment, rating: r.rating, text: r.text }}
                        />
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      ) : null}
    </Card>
  );
}
