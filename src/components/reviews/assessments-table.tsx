import { BotIcon, MapPinIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { SortableHead } from "@/components/common/sortable-head";
import { humanise } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AssessmentListRow } from "@/lib/data/queries";
import { ReviewExcerpt, type ExcerptReview } from "./review-excerpt";
import { AssessmentBadges } from "./review-text";
import { VerifyAssessmentDialog, type VerifiableAssessment } from "./verify-assessment-dialog";

/** Only what the review cell and the verify dialog need, built once per row so the page sends it once. */
function verifiable(a: AssessmentListRow): VerifiableAssessment {
  return {
    id: a.id,
    classification: a.classification,
    verification_status: a.verification_status,
    reasons: a.reasons,
    evidence: a.evidence,
    rating: a.rating,
    text: a.text,
  };
}

/** Current assessments with the review they assessed; verification actions for reviewers. */
export function AssessmentsTable({ rows, canVerify }: { rows: AssessmentListRow[]; canVerify: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Business</TableHead>
          <TableHead className="min-w-80">Review</TableHead>
          <TableHead>Assessment</TableHead>
          <TableHead className="hidden lg:table-cell">Confidence</TableHead>
          <SortableHead className="hidden md:table-cell">Assessed</SortableHead>
          {canVerify ? <TableHead className="sr-only">Actions</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((a) => {
          // Reviewers get one object shared by the review cell and the verify dialog; others only what the cell shows.
          const verify = canVerify ? verifiable(a) : null;
          const review: ExcerptReview = verify ?? { rating: a.rating, text: a.text, evidence: a.evidence };
          return (
            <TableRow key={a.id}>
              <TableCell className="max-w-56 align-top whitespace-normal">
                <Link href={`/businesses/${a.business.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                  {a.business.display_name}
                </Link>
                <div className="mt-0.5 flex items-center gap-1 text-xs text-foreground-lighter">
                  <MapPinIcon className="size-3 shrink-0" aria-hidden />
                  {[a.business.suburb, a.business.state].filter(Boolean).join(" ") || "—"}
                </div>
              </TableCell>
              <TableCell className="max-w-md align-top whitespace-normal">
                <ReviewExcerpt
                  review={review}
                  meta={
                    <>
                      <SyntheticBadge synthetic={a.is_synthetic} />
                      <span className="text-xs text-foreground-lighter">{a.review_age_days} days old</span>
                    </>
                  }
                />
              </TableCell>
              <TableCell className="max-w-72 align-top whitespace-normal">
                <AssessmentBadges assessment={a} />
                <div className="mt-1.5 text-xs text-foreground-light">
                  {humanise(a.sentiment)} sentiment
                  {a.complaint_category !== "none" ? ` · ${humanise(a.complaint_category)}` : ""}
                </div>
                {a.reasons[0] ? <div className="mt-1 text-xs text-foreground-lighter">{a.reasons[0]}</div> : null}
                <div className="mt-1 text-xs text-foreground-lighter lg:hidden">
                  {humanise(a.confidence)} confidence
                  {a.required_verification !== "none" ? (
                    <span className="text-warning"> · needs {humanise(a.required_verification).toLowerCase()}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="hidden align-top lg:table-cell">
                {humanise(a.confidence)}
                {a.required_verification !== "none" ? (
                  <div className="mt-0.5 flex items-center gap-1 text-xs text-warning">
                    <TriangleAlertIcon className="size-3 shrink-0" aria-hidden />
                    Needs {humanise(a.required_verification).toLowerCase()}
                  </div>
                ) : null}
              </TableCell>
              <TableCell className="hidden align-top text-xs md:table-cell">
                <DateTime value={a.assessed_at} />
                <div className="mt-0.5 flex items-center gap-1 font-mono text-foreground-lighter">
                  <BotIcon className="size-3 shrink-0" aria-hidden />
                  {a.assessor_key} {a.assessor_version}
                </div>
              </TableCell>
              {verify ? (
                <TableCell className="text-right align-top">
                  <VerifyAssessmentDialog assessment={verify} />
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
