import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { BulkAnalysisDialog } from "@/components/reviews/analysis-controls";
import { AssessmentsTable } from "@/components/reviews/assessments-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchAssessments, fetchRecentRetrievals } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review Analysis Queue" };

export default async function ReviewQueuePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "reviews.read")) return <AccessDenied permission="reviews.read" />;

  const client = await createClient();
  const [queue, retrievals] = await Promise.all([
    fetchAssessments(client, org.organisation_id, { queue: "verification" }, 100),
    fetchRecentRetrievals(client, org.organisation_id, 50),
  ]);
  const canVerify = can(org, "reviews.verify");

  return (
    <>
      <PageHeader
        title="Review Analysis Queue"
        description="Flags from the assessor wait here for a person. Confirming a potential violation is what makes a business eligible for a dispute; nothing is reported automatically."
        actions={can(org, "reviews.analyse") ? <BulkAnalysisDialog organisationId={org.organisation_id} /> : null}
      />
      <Card>
        <CardHeader>
          <CardTitle>Awaiting verification</CardTitle>
          <CardDescription>
            {queue.rows.length === 0
              ? "Nothing to verify."
              : `${queue.rows.length}${queue.next_cursor ? "+" : ""} flagged review(s), newest first.`}{" "}
            <Link href="/reviews/assessments" className="text-brand-link hover:underline">
              All assessments
            </Link>
          </CardDescription>
        </CardHeader>
        {queue.rows.length > 0 ? (
          <CardContent>
            <AssessmentsTable rows={queue.rows} canVerify={canVerify} />
          </CardContent>
        ) : null}
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Recent retrievals</CardTitle>
          <CardDescription>
            A sample means the provider returned fewer reviews than the listing reports, or the page limit was reached:
            it is never scaled up to the whole listing.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {retrievals.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No reviews have been retrieved yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Dataset</TableHead>
                  <TableHead className="text-right">Reviews</TableHead>
                  <TableHead className="text-right">Pages</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead>Requested</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {retrievals.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="max-w-64 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/businesses/${r.business_id}`} className="text-brand-link hover:underline">
                          {r.business?.display_name ?? "Business"}
                        </Link>
                        <SyntheticBadge synthetic={r.is_synthetic} />
                      </div>
                      <div className="text-xs text-foreground-lighter">
                        {humanise(r.trigger)} · {r.provider_key}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
                      {r.error ? <div className="mt-1 text-xs text-destructive">{r.error}</div> : null}
                      {r.waiting_reason && r.status === "running" ? (
                        <div className="mt-1 text-xs text-foreground-light">{r.waiting_reason}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {r.completeness ? (
                        <StatusBadge tone={toneForStatus(r.completeness)}>
                          {r.completeness === "complete" ? "Complete" : "Sample"}
                        </StatusBadge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.reviews_returned}
                      {r.reported_review_count !== null ? (
                        <span className="text-foreground-light"> of {r.reported_review_count}</span>
                      ) : null}
                      {r.reviews_new + r.reviews_changed > 0 ? (
                        <div className="text-xs text-foreground-lighter">
                          {r.reviews_new} new, {r.reviews_changed} changed
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.pages_fetched} / {r.max_pages}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(r.cost_micros)}</TableCell>
                    <TableCell>
                      <DateTime value={r.created_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
