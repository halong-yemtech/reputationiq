import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AssessmentListRow } from "@/lib/data/queries";
import { humanise } from "@/components/common/status-badge";
import { AssessmentBadges, ReviewText, StarRating } from "./review-text";
import { VerifyAssessmentDialog } from "./verify-assessment-dialog";

/** Current assessments with the review they assessed; verification actions for reviewers. */
export function AssessmentsTable({ rows, canVerify }: { rows: AssessmentListRow[]; canVerify: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Business</TableHead>
          <TableHead className="min-w-80">Review</TableHead>
          <TableHead>Assessment</TableHead>
          <TableHead>Confidence</TableHead>
          <TableHead>Assessed</TableHead>
          {canVerify ? <TableHead className="sr-only">Actions</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((a) => (
          <TableRow key={a.id}>
            <TableCell className="max-w-56 whitespace-normal align-top">
              <Link href={`/businesses/${a.business.id}`} className="font-medium text-brand-link hover:underline">
                {a.business.display_name}
              </Link>
              <div className="text-xs text-foreground-lighter">
                {[a.business.suburb, a.business.state].filter(Boolean).join(" ") || "—"}
              </div>
            </TableCell>
            <TableCell className="max-w-md whitespace-normal align-top text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <StarRating rating={a.rating} />
                <SyntheticBadge synthetic={a.is_synthetic} />
                <span className="text-xs text-foreground-lighter">{a.review_age_days} days old</span>
              </div>
              <p className="mt-1">
                <ReviewText text={a.text} evidence={a.evidence} />
              </p>
            </TableCell>
            <TableCell className="max-w-72 whitespace-normal align-top">
              <AssessmentBadges assessment={a} />
              <div className="mt-1 text-xs text-foreground-light">
                {humanise(a.sentiment)} sentiment
                {a.complaint_category !== "none" ? ` · ${humanise(a.complaint_category)}` : ""}
              </div>
              {a.reasons[0] ? <div className="mt-1 text-xs text-foreground-lighter">{a.reasons[0]}</div> : null}
            </TableCell>
            <TableCell className="align-top">
              {humanise(a.confidence)}
              {a.required_verification !== "none" ? (
                <div className="text-xs text-warning">Needs {humanise(a.required_verification).toLowerCase()}</div>
              ) : null}
            </TableCell>
            <TableCell className="align-top text-xs">
              <DateTime value={a.assessed_at} />
              <div className="font-mono text-foreground-lighter">
                {a.assessor_key} {a.assessor_version}
              </div>
            </TableCell>
            {canVerify ? (
              <TableCell className="text-right align-top">
                <VerifyAssessmentDialog assessment={a} />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
