import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  AddEvidenceForm,
  CaseActionButton,
  DecisionForm,
  EvidenceReviewActions,
  JustificationForm,
  SubmissionForm,
  VerifyRemovalButton,
} from "@/components/cases/case-actions";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchProfileNames, fetchReviewCase, QueryError, type CaseDetail } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review case" };

async function load(id: string): Promise<CaseDetail | null> {
  try {
    return await fetchReviewCase(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

const MONITORED = ["awaiting_google_decision", "still_visible", "temporarily_unavailable", "removal_suspected", "appeal_submitted", "removal_verified"];
const AWAITING_DECISION = ["awaiting_google_decision", "still_visible", "temporarily_unavailable", "removal_suspected", "appeal_submitted"];
const CLOSABLE = [
  "customer_agreed", "awaiting_authorisation", "awaiting_evidence", "under_verification", "approved_for_reporting",
  "ready_for_submission", "still_visible", "rejected", "appeal_eligible", "appeal_resolved",
];
const EVIDENCE_OPEN = [
  "awaiting_evidence", "under_verification", "awaiting_google_decision", "still_visible", "temporarily_unavailable",
  "removal_suspected", "rejected", "appeal_eligible", "appeal_submitted",
];

const snapshotText = (content: Record<string, unknown> | null) => {
  if (!content) return null;
  const rating = typeof content.rating === "number" ? `${content.rating}★` : "";
  const text = typeof content.text === "string" ? content.text : "";
  const author = typeof content.author_label === "string" ? content.author_label : "";
  return { rating, text, author, published: typeof content.published_at === "string" ? content.published_at : null };
};

export default async function CasePage(props: PageProps<"/cases/[caseId]">) {
  const { caseId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  if (!isUuid(caseId)) notFound();
  const d = await load(caseId);
  if (!d) notFound();
  const c = d.case;
  const me = session.userId;
  const people = await fetchProfileNames(
    await createClient(),
    [
      c.justification_by, c.prepared_by, c.approved_by, c.submitted_by, c.outcome_verified_by,
      ...d.evidence.flatMap((e) => [e.added_by, e.verified_by]),
      ...d.submissions.map((s) => s.confirmed_by),
    ].filter((x): x is string => Boolean(x)),
  );
  const who = (id: string | null) => (id ? (id === me ? "you" : (people.get(id) ?? "a member")) : "the system");
  const canManage = can(org, "cases.manage");
  const canVerify = can(org, "cases.verify");
  const canApprove = can(org, "cases.approve");
  const pendingEvidence = d.evidence.filter((e) => e.status === "pending").length;
  const supporting = d.evidence.filter((e) => e.kind !== "review_snapshot" && e.status === "verified").length;
  const iPrepared = c.prepared_by === me || c.justification_by === me;

  return (
    <>
      <PageHeader
        title={`Case C-${c.case_number}`}
        description={d.business.display_name}
        actions={
          <>
            {canManage && MONITORED.includes(c.status) ? (
              <CaseActionButton
                caseId={c.id}
                action="request_check"
                label="Check now"
                title="Check the review now"
                description="Queues a status check through the licensed provider. Checks are limited to one an hour per case."
                success="Check queued."
                needsReason={false}
                variant="outline"
              />
            ) : null}
            {canApprove && CLOSABLE.includes(c.status) ? (
              <CaseActionButton
                caseId={c.id}
                action="close"
                label="Close case"
                title="Close the case as unsuccessful"
                description="Nothing is charged for a closed case. The record and evidence are kept."
                success="Case closed."
                needsReason
                destructive
                variant="outline"
              />
            ) : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
        <SyntheticBadge synthetic={c.is_synthetic} />
        {d.agreement ? (
          <Link href={`/agreements/${d.agreement.id}`} className="text-brand-link hover:underline">
            Agreement A-{d.agreement.number}
          </Link>
        ) : null}
        <Link href={`/businesses/${c.business_id}`} className="text-brand-link hover:underline">
          Business
        </Link>
        {c.policy_key ? <span className="text-foreground-light">Policy: {humanise(c.policy_key)}</span> : null}
        <span className="text-foreground-light tabular-nums">Fee on verified removal: {formatAud(c.unit_price_cents)} + GST</span>
      </div>
      {c.status_reason ? <p className="text-sm text-foreground-light">{c.status_reason}</p> : null}

      {c.status === "awaiting_authorisation" ? (
        <Alert>
          <AlertTitle>Waiting for authority to act</AlertTitle>
          <AlertDescription>No evidence is prepared until the customer&apos;s authority to act for the business is verified on the agreement.</AlertDescription>
        </Alert>
      ) : null}
      {c.status === "removal_suspected" ? (
        <Alert>
          <AlertTitle>A person must confirm this removal</AlertTitle>
          <AlertDescription>
            The review has been missing from complete checks for {d.verification_days}+ days. That is not proof of removal. Look at the listing yourself, then verify the
            removal, or record Google&apos;s written decision if you have one.
          </AlertDescription>
        </Alert>
      ) : null}
      {d.outcome?.reappeared_at ? (
        <Alert variant="destructive">
          <AlertTitle>The review is showing again</AlertTitle>
          <AlertDescription>
            A check returned this review on <DateTime value={d.outcome.reappeared_at} relative={false} /> after its removal was verified. Apply the agreement terms before any
            billing step.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Evidence</CardTitle>
              <CardDescription>
                Evidence is never edited. Each item is verified by someone other than the person who added it. {supporting} supporting item(s) verified
                {pendingEvidence ? `, ${pendingEvidence} waiting` : ""}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {d.evidence.map((e) => {
                const snap = e.kind === "review_snapshot" ? snapshotText(e.content) : null;
                return (
                  <div key={e.id} className="space-y-2 rounded-md border border-border-strong p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{humanise(e.kind)}</span>
                        <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
                      </div>
                      {canVerify && e.status === "pending" && e.added_by !== me ? <EvidenceReviewActions evidenceId={e.id} /> : null}
                    </div>
                    <p className="whitespace-pre-wrap">{e.description}</p>
                    {snap ? (
                      <blockquote className="border-l-2 border-border-strong pl-3 text-foreground-light">
                        <div className="text-xs text-foreground-lighter">
                          {snap.rating} {snap.author ? `· ${snap.author}` : ""} {snap.published ? "· " : ""}
                          {snap.published ? <DateTime value={snap.published} relative={false} /> : null}
                        </div>
                        <p className="whitespace-pre-wrap">{snap.text || "(no text)"}</p>
                      </blockquote>
                    ) : null}
                    {e.reference ? <p className="text-xs break-all text-foreground-light">Reference: {e.reference}</p> : null}
                    <p className="text-xs text-foreground-lighter">
                      Added <DateTime value={e.created_at} /> by {who(e.added_by)}
                      {e.verified_at ? (
                        <>
                          {" "}
                          · {humanise(e.status)} <DateTime value={e.verified_at} /> by {who(e.verified_by)}
                        </>
                      ) : null}
                      {e.verification_note ? `: ${e.verification_note}` : ""}
                      {e.content_sha256 ? ` · hash ${e.content_sha256.slice(0, 12)}…` : ""}
                    </p>
                  </div>
                );
              })}
              {canManage && EVIDENCE_OPEN.includes(c.status) ? <AddEvidenceForm caseId={c.id} /> : null}
            </CardContent>
          </Card>

          {["awaiting_evidence", "under_verification"].includes(c.status) || c.justification ? (
            <Card>
              <CardHeader>
                <CardTitle>Report justification</CardTitle>
                <CardDescription>
                  {c.justification_by ? `Written by ${who(c.justification_by)}. ` : ""}
                  {c.approved_by ? `Approved by ${who(c.approved_by)}.` : ""}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {canManage && ["awaiting_evidence", "under_verification"].includes(c.status) ? (
                  <JustificationForm caseId={c.id} initial={c.justification ?? ""} policyKey={c.policy_key} />
                ) : (
                  <p className="text-sm whitespace-pre-wrap">{c.justification}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  {canManage && c.status === "awaiting_evidence" ? (
                    <CaseActionButton
                      caseId={c.id}
                      action="submit_for_verification"
                      label="Submit for verification"
                      title="Submit for verification"
                      description="Another person reviews the evidence and the justification. You cannot approve a case you prepared."
                      success="Submitted for verification."
                      needsReason={false}
                    />
                  ) : null}
                  {canApprove && c.status === "under_verification" ? (
                    <>
                      {!iPrepared ? (
                        <CaseActionButton
                          caseId={c.id}
                          action="approve"
                          label="Approve for reporting"
                          title="Approve this case for reporting"
                          description="Confirm the evidence supports the justification and that the review appears to breach the stated Google policy. No removal is guaranteed."
                          success="Approved. The case is in the reporting queue."
                          needsReason={false}
                        />
                      ) : (
                        <p className="text-sm text-foreground-light">You prepared this case, so someone else approves it.</p>
                      )}
                      <CaseActionButton
                        caseId={c.id}
                        action="return_for_evidence"
                        label="Return for evidence"
                        title="Return the case for more evidence"
                        description="Say what is missing."
                        success="Returned for evidence."
                        needsReason
                        variant="outline"
                      />
                      <CaseActionButton
                        caseId={c.id}
                        action="not_eligible"
                        label="Not eligible"
                        title="Mark the case not eligible"
                        description="The review does not appear to breach Google's policy, or the evidence cannot show it. Nothing is reported or charged."
                        success="Marked not eligible."
                        needsReason
                        destructive
                        variant="outline"
                      />
                    </>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ) : null}

          {canManage && (c.status === "ready_for_submission" || c.status === "appeal_eligible") ? (
            <Card>
              <CardHeader>
                <CardTitle>{c.status === "ready_for_submission" ? "Submit the report" : "Submit the appeal"}</CardTitle>
                <CardDescription>Submitted by a person through Google&apos;s official channel, for this review only.</CardDescription>
              </CardHeader>
              <CardContent>
                <SubmissionForm
                  caseId={c.id}
                  kind={c.status === "ready_for_submission" ? "report" : "appeal"}
                  officialUrl={d.official_reporting_url}
                  justification={c.justification}
                />
              </CardContent>
            </Card>
          ) : null}

          {canVerify && AWAITING_DECISION.includes(c.status) ? (
            <Card>
              <CardHeader>
                <CardTitle>Google&apos;s decision</CardTitle>
                <CardDescription>Record a decision only when you have it in writing.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {c.status === "removal_suspected" ? <VerifyRemovalButton caseId={c.id} days={d.verification_days} /> : null}
                <DecisionForm caseId={c.id} />
              </CardContent>
            </Card>
          ) : null}

          {canApprove && c.status === "rejected" ? (
            <Card>
              <CardHeader>
                <CardTitle>After a declined report</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <CaseActionButton
                  caseId={c.id}
                  action="appeal_eligible"
                  label="Appeal"
                  title="Mark the case for appeal"
                  description="Appeal only with new evidence or a clear policy reason. Say what supports the appeal."
                  success="Ready for an appeal submission."
                  needsReason
                />
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Status checks</CardTitle>
              <CardDescription>Permitted monitoring checks through the licensed provider. Only whether the review was returned is recorded.</CardDescription>
            </CardHeader>
            <CardContent>
              {d.checks.length === 0 ? (
                <p className="p-4 text-sm text-foreground-light">
                  No checks yet.{c.next_check_at ? " " : ""}
                  {c.next_check_at ? (
                    <>
                      First check <DateTime value={c.next_check_at} />.
                    </>
                  ) : null}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Checked</TableHead>
                      <TableHead>Result</TableHead>
                      <TableHead>Completeness</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead className="text-right">Cost</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.checks.map((k) => (
                      <TableRow key={k.id}>
                        <TableCell className="text-xs">
                          <DateTime value={k.checked_at} />
                        </TableCell>
                        <TableCell>
                          <StatusBadge tone={toneForStatus(k.returned_status)}>{humanise(k.returned_status)}</StatusBadge>
                          {k.detail ? <div className="text-xs text-foreground-lighter">{k.detail}</div> : null}
                        </TableCell>
                        <TableCell className="text-xs">{k.completeness ? humanise(k.completeness) : "—"}</TableCell>
                        <TableCell className="text-xs">
                          {humanise(k.verification_source)}
                          {k.provider_key ? ` · ${k.provider_key}` : ""}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{formatAudMicros(k.cost_micros)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          {d.outcome ? (
            <Card>
              <CardHeader>
                <CardTitle>Outcome</CardTitle>
                <CardDescription>One chargeable outcome per case.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <div className="flex items-center gap-2">
                  <StatusBadge tone={toneForStatus(d.outcome.status)}>{humanise(d.outcome.status)}</StatusBadge>
                  <span className="text-foreground-light">{humanise(d.outcome.method)}</span>
                </div>
                <div className="tabular-nums">
                  {formatAud(d.outcome.unit_price_cents)} + {formatAud(d.outcome.gst_cents)} GST = {formatAud(d.outcome.total_cents)}
                </div>
                <div className="text-xs text-foreground-lighter">
                  Verified <DateTime value={d.outcome.verified_at} /> by {who(c.outcome_verified_by)}
                </div>
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Record</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <div>
                Opened <DateTime value={c.created_at} />
              </div>
              {c.prepared_by ? <div>Prepared by {who(c.prepared_by)}</div> : null}
              {c.approved_at ? (
                <div>
                  Approved <DateTime value={c.approved_at} /> by {who(c.approved_by)}
                </div>
              ) : null}
              {d.submissions.map((s) => (
                <div key={s.id}>
                  {humanise(s.kind)} submitted by hand via {humanise(s.channel)} <DateTime value={s.confirmed_at} /> by {who(s.confirmed_by)}
                  {s.external_reference ? ` · ref ${s.external_reference}` : ""}
                </div>
              ))}
              {c.official_decision_at ? (
                <div>
                  Google decision: {humanise(c.official_decision ?? "unknown")} (recorded <DateTime value={c.official_decision_at} />)
                </div>
              ) : null}
              {c.absent_since ? (
                <div>
                  Missing from {c.absent_checks} complete check(s) since <DateTime value={c.absent_since} />
                </div>
              ) : null}
              {c.next_check_at ? (
                <div>
                  Next check <DateTime value={c.next_check_at} />
                </div>
              ) : null}
              {c.provider_review_id ? <div className="break-all text-foreground-lighter">Provider review {c.provider_review_id}</div> : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
