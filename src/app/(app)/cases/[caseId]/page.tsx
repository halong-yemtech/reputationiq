import {
  BadgeCheckIcon,
  BookOpenIcon,
  Building2Icon,
  CalendarClockIcon,
  CircleDollarSignIcon,
  ClipboardListIcon,
  EyeIcon,
  EyeOffIcon,
  FileSignatureIcon,
  FlagIcon,
  FolderPlusIcon,
  GavelIcon,
  HistoryIcon,
  InfoIcon,
  LinkIcon,
  PaperclipIcon,
  RadarIcon,
  RotateCcwIcon,
  ScaleIcon,
  SearchCheckIcon,
  SendIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
  TrophyIcon,
  UserPenIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ComponentProps } from "react";
import {
  AddEvidenceForm,
  CaseActionButton,
  DecisionForm,
  EvidenceReviewActions,
  JustificationForm,
  SubmissionForm,
  VerifyRemovalButton,
} from "@/components/cases/case-actions";
import { EvidenceKind, ReviewSnapshot } from "@/components/cases/evidence";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { LifecycleStepper } from "@/components/visual/lifecycle-stepper";
import { CASE_PHASES, caseProgress } from "@/lib/cases/lifecycle";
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

/** What a case at the decision step needs, in words. */
const ATTENTION_NOTES: Record<string, string> = {
  still_visible: "Still visible after submission. Checks continue at the agreed intervals.",
  rejected: "Google declined the report. Appeal only with new evidence or a clear policy reason, or close the case.",
  appeal_eligible: "Eligible for appeal. Submit one only if new evidence or a clear policy reason supports it.",
  appeal_submitted: "Appeal submitted. Waiting for Google's decision.",
  appeal_resolved: "Appeal resolved. Record the outcome.",
};

type TimelineItem = ComponentProps<typeof Timeline>["items"][number];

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
  const location = [d.business.suburb, d.business.state].filter(Boolean).join(" ");
  const editingJustification = canManage && ["awaiting_evidence", "under_verification"].includes(c.status);
  const progress = caseProgress(c.status, {
    prepared: Boolean(c.prepared_by || c.justification_by),
    approved: Boolean(c.approved_by),
    submitted: Boolean(c.submitted_at),
  });
  const progressNote =
    progress.state === "stopped"
      ? `${humanise(c.status)} at ${CASE_PHASES[progress.index]!.label.toLowerCase()}. Nothing is charged for this case.`
      : progress.state === "done"
        ? "Closed successfully: the removal was verified."
        : progress.state === "attention"
          ? (ATTENTION_NOTES[c.status] ?? `${humanise(c.status)}.`)
          : `Now: ${humanise(c.status).toLowerCase()}.`;

  const checkResults = [...new Set(d.checks.map((k) => k.returned_status))].sort();
  const checkCompleteness = [...new Set(d.checks.map((k) => k.completeness).filter((v): v is NonNullable<typeof v> => v !== null))].sort();
  const checkSources = [...new Set(d.checks.map((k) => k.verification_source))].sort();
  const checkRows: DataRow[] = d.checks.map((k) => ({
    id: k.id,
    search: `${humanise(k.returned_status)} ${k.detail ?? ""} ${humanise(k.verification_source)} ${k.provider_key ?? ""}`,
    facets: { result: k.returned_status, completeness: k.completeness, source: k.verification_source },
    sort: {
      checked: k.checked_at,
      result: k.returned_status,
      completeness: k.completeness,
      source: k.verification_source,
      pages: k.pages_fetched,
      next: k.next_check_at,
      cost: k.cost_micros,
    },
    export: {
      result: humanise(k.returned_status),
      completeness: k.completeness ? humanise(k.completeness) : null,
      source: `${humanise(k.verification_source)}${k.provider_key ? ` · ${k.provider_key}` : ""}`,
    },
    cells: {
      checked: (
        <span className="text-xs">
          <DateTime value={k.checked_at} />
        </span>
      ),
      result: (
        <div className="whitespace-normal">
          <StatusBadge tone={toneForStatus(k.returned_status)}>{humanise(k.returned_status)}</StatusBadge>
          {k.detail ? <div className="mt-0.5 text-xs text-foreground-lighter">{k.detail}</div> : null}
        </div>
      ),
      completeness: <span className="text-xs">{k.completeness ? humanise(k.completeness) : "—"}</span>,
      source: (
        <span className="text-xs">
          {humanise(k.verification_source)}
          {k.provider_key ? ` · ${k.provider_key}` : ""}
        </span>
      ),
      pages: <span className="text-xs tabular-nums">{k.pages_fetched.toLocaleString("en-AU")}</span>,
      next: k.next_check_at ? (
        <span className="text-xs">
          <DateTime value={k.next_check_at} />
        </span>
      ) : (
        "—"
      ),
      cost: <span className="text-xs tabular-nums">{formatAudMicros(k.cost_micros)}</span>,
    },
  }));

  // The case's history, oldest first.
  const history: TimelineItem[] = [
    { id: "opened", icon: FolderPlusIcon, title: "Case opened", meta: <DateTime value={c.created_at} /> },
    ...(c.prepared_by ? [{ id: "prepared", icon: UserPenIcon, title: `Prepared by ${who(c.prepared_by)}` }] : []),
    ...(c.approved_at
      ? [{ id: "approved", icon: BadgeCheckIcon, tone: "brand" as const, title: `Approved by ${who(c.approved_by)}`, meta: <DateTime value={c.approved_at} /> }]
      : []),
    ...d.submissions.map((s) => ({
      id: s.id,
      icon: s.kind === "appeal" ? GavelIcon : FlagIcon,
      title: `${humanise(s.kind)} submitted by hand via ${humanise(s.channel)}`,
      meta: (
        <>
          <DateTime value={s.confirmed_at} /> by {who(s.confirmed_by)}
        </>
      ),
      body: s.external_reference ? <span className="text-xs break-all">Google reference {s.external_reference}</span> : undefined,
    })),
    ...(c.official_decision_at
      ? [
          {
            id: "decision",
            icon: GavelIcon,
            tone: c.official_decision === "removed" ? ("brand" as const) : ("default" as const),
            title: `Google decision: ${humanise(c.official_decision ?? "unknown")}`,
            meta: (
              <>
                Recorded <DateTime value={c.official_decision_at} />
              </>
            ),
          },
        ]
      : []),
    ...(c.absent_since
      ? [
          {
            id: "absent",
            icon: EyeOffIcon,
            tone: "warning" as const,
            title: `Missing from ${c.absent_checks} complete check(s)`,
            meta: (
              <>
                Since <DateTime value={c.absent_since} />
              </>
            ),
          },
        ]
      : []),
    ...(c.next_check_at ? [{ id: "next", icon: CalendarClockIcon, title: "Next check", meta: <DateTime value={c.next_check_at} /> }] : []),
  ];

  return (
    <>
      <BackLink href="/cases">Review Cases</BackLink>
      <PageHeader
        title={`Case C-${c.case_number}`}
        description={location ? `${d.business.display_name} · ${location}` : d.business.display_name}
        meta={
          <>
            <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
            {c.appeal_status !== "none" ? <StatusBadge tone="info">Appeal {humanise(c.appeal_status).toLowerCase()}</StatusBadge> : null}
            {pendingEvidence > 0 ? <StatusBadge tone="warning">{pendingEvidence} evidence to verify</StatusBadge> : null}
          </>
        }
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
      <LifecycleStepper label="Case progress" steps={CASE_PHASES} index={progress.index} state={progress.state} note={progressNote} />
      {c.status_reason ? (
        <p className="flex items-start gap-2 text-sm text-foreground-light">
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
          <span>{c.status_reason}</span>
        </p>
      ) : null}

      {c.status === "awaiting_authorisation" ? (
        <Alert>
          <ShieldAlertIcon />
          <AlertTitle>Waiting for authority to act</AlertTitle>
          <AlertDescription>No evidence is prepared until the customer&apos;s authority to act for the business is verified on the agreement.</AlertDescription>
        </Alert>
      ) : null}
      {c.status === "removal_suspected" ? (
        <Alert>
          <SearchCheckIcon />
          <AlertTitle>A person must confirm this removal</AlertTitle>
          <AlertDescription>
            The review has been missing from complete checks for {d.verification_days}+ days. That is not proof of removal. Look at the listing yourself, then verify the
            removal, or record Google&apos;s written decision if you have one.
          </AlertDescription>
        </Alert>
      ) : null}
      {d.outcome?.reappeared_at ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>The review is showing again</AlertTitle>
          <AlertDescription>
            A check returned this review on <DateTime value={d.outcome.reappeared_at} relative={false} /> after its removal was verified. Apply the agreement terms before any
            billing step.
          </AlertDescription>
        </Alert>
      ) : null}

      <DetailLayout
        main={
          <>
            <SectionCard title="Case details" icon={ClipboardListIcon}>
              <DetailGrid>
                <DetailItem label="Business" icon={Building2Icon}>
                  <Link href={`/businesses/${c.business_id}`} className="text-brand-link hover:underline">
                    {d.business.display_name}
                  </Link>
                  {location ? <div className="text-xs text-foreground-lighter">{location}</div> : null}
                </DetailItem>
                <DetailItem label="Agreement" icon={FileSignatureIcon}>
                  {d.agreement ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <Link href={`/agreements/${d.agreement.id}`} className="text-brand-link hover:underline">
                        Agreement A-{d.agreement.number}
                      </Link>
                      <StatusBadge tone={toneForStatus(d.agreement.authority_status)}>Authority {d.agreement.authority_status}</StatusBadge>
                    </span>
                  ) : (
                    "—"
                  )}
                </DetailItem>
                <DetailItem label="Policy" icon={BookOpenIcon}>
                  {c.policy_key ? humanise(c.policy_key) : <span className="text-foreground-lighter">Not classified</span>}
                </DetailItem>
                <DetailItem label="Fee on verified removal" icon={CircleDollarSignIcon}>
                  <span className="tabular-nums">{formatAud(c.unit_price_cents)} + GST</span>
                </DetailItem>
                <DetailItem label="Last check" icon={EyeIcon}>
                  {c.last_check_at ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={toneForStatus(c.last_check_status ?? "unknown")}>{humanise(c.last_check_status ?? "unknown")}</StatusBadge>
                      <span className="text-xs text-foreground-lighter">
                        <DateTime value={c.last_check_at} />
                      </span>
                    </span>
                  ) : (
                    <span className="text-foreground-lighter">No checks yet</span>
                  )}
                </DetailItem>
                <DetailItem label="Next check" icon={CalendarClockIcon}>
                  {c.next_check_at ? <DateTime value={c.next_check_at} /> : "—"}
                </DetailItem>
              </DetailGrid>
            </SectionCard>

            <SectionCard
              title="Evidence"
              icon={PaperclipIcon}
              description={
                <>
                  Evidence is never edited. Each item is verified by someone other than the person who added it. {supporting} supporting item(s) verified
                  {pendingEvidence ? `, ${pendingEvidence} waiting` : ""}.
                </>
              }
            >
              <div className="space-y-4">
                {d.evidence.length === 0 ? (
                  <EmptyState icon={PaperclipIcon} title="No evidence yet" description="Evidence added to this case appears here." className="py-6" />
                ) : (
                  <ul className="space-y-3">
                    {d.evidence.map((e) => (
                      <li key={e.id} className="space-y-2 rounded-lg border border-border-strong p-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <EvidenceKind kind={e.kind} className="font-medium text-foreground" />
                            <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
                          </div>
                          {canVerify && e.status === "pending" && e.added_by !== me ? <EvidenceReviewActions evidenceId={e.id} /> : null}
                        </div>
                        <p className="whitespace-pre-wrap">{e.description}</p>
                        {e.kind === "review_snapshot" ? <ReviewSnapshot content={e.content} /> : null}
                        {e.reference ? (
                          <p className="flex items-start gap-1.5 text-xs break-all text-foreground-light">
                            <LinkIcon className="mt-0.5 size-3 shrink-0 text-foreground-lighter" aria-hidden />
                            <span>Reference: {e.reference}</span>
                          </p>
                        ) : null}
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
                      </li>
                    ))}
                  </ul>
                )}
                {canManage && EVIDENCE_OPEN.includes(c.status) ? (
                  <div className="space-y-3 rounded-lg border border-dashed border-border-strong bg-surface-100 p-4">
                    <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <PaperclipIcon className="size-4 text-foreground-lighter" aria-hidden /> Add evidence
                    </p>
                    <AddEvidenceForm caseId={c.id} />
                  </div>
                ) : null}
              </div>
            </SectionCard>

            {["awaiting_evidence", "under_verification"].includes(c.status) || c.justification ? (
              <SectionCard
                title="Report justification"
                icon={ScaleIcon}
                description={
                  c.justification_by || c.approved_by
                    ? `${c.justification_by ? `Written by ${who(c.justification_by)}. ` : ""}${c.approved_by ? `Approved by ${who(c.approved_by)}.` : ""}`
                    : undefined
                }
              >
                <div className="space-y-4">
                  {editingJustification ? (
                    <JustificationForm caseId={c.id} initial={c.justification ?? ""} policyKey={c.policy_key} />
                  ) : c.justification ? (
                    <p className="rounded-md bg-surface-100 p-3 text-sm whitespace-pre-wrap">{c.justification}</p>
                  ) : null}
                  {(canManage && c.status === "awaiting_evidence") || (canApprove && c.status === "under_verification") ? (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-4">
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
                            <p className="flex items-center gap-1.5 text-sm text-foreground-light">
                              <InfoIcon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
                              You prepared this case, so someone else approves it.
                            </p>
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
                  ) : null}
                </div>
              </SectionCard>
            ) : null}

            {canManage && (c.status === "ready_for_submission" || c.status === "appeal_eligible") ? (
              <SectionCard
                title={c.status === "ready_for_submission" ? "Submit the report" : "Submit the appeal"}
                icon={SendIcon}
                description="Submitted by a person through Google's official channel, for this review only."
              >
                <SubmissionForm
                  caseId={c.id}
                  kind={c.status === "ready_for_submission" ? "report" : "appeal"}
                  officialUrl={d.official_reporting_url}
                  justification={c.justification}
                />
              </SectionCard>
            ) : null}

            {canVerify && AWAITING_DECISION.includes(c.status) ? (
              <SectionCard title="Google's decision" icon={GavelIcon} description="Record a decision only when you have it in writing.">
                <div className="space-y-4">
                  {c.status === "removal_suspected" ? <VerifyRemovalButton caseId={c.id} days={d.verification_days} /> : null}
                  <DecisionForm caseId={c.id} />
                </div>
              </SectionCard>
            ) : null}

            {canApprove && c.status === "rejected" ? (
              <SectionCard title="After a declined report" icon={RotateCcwIcon}>
                <div className="flex flex-wrap gap-2">
                  <CaseActionButton
                    caseId={c.id}
                    action="appeal_eligible"
                    label="Appeal"
                    title="Mark the case for appeal"
                    description="Appeal only with new evidence or a clear policy reason. Say what supports the appeal."
                    success="Ready for an appeal submission."
                    needsReason
                  />
                </div>
              </SectionCard>
            ) : null}

            <section className="space-y-3">
              <SectionHeading
                title="Status checks"
                description="Permitted monitoring checks through the licensed provider. Only whether the review was returned is recorded."
              />
              <DataTable
                noun="checks"
                searchPlaceholder="Result, source or provider"
                columns={[
                  { key: "checked", header: "Checked", format: "date" },
                  { key: "result", header: "Result" },
                  { key: "completeness", header: "Completeness" },
                  { key: "source", header: "Source", hideBelow: "md" },
                  { key: "pages", header: "Pages", align: "right", format: "count", summary: "sum", hidden: true },
                  { key: "next", header: "Next check", format: "date", hidden: true },
                  { key: "cost", header: "Cost", align: "right", format: "aud_micros", summary: "sum" },
                ]}
                facets={[
                  ...(checkResults.length > 1
                    ? [{ key: "result", label: "Result", allLabel: "Any result", options: checkResults.map((r) => ({ value: r, label: humanise(r) })) }]
                    : []),
                  ...(checkCompleteness.length > 1
                    ? [
                        {
                          key: "completeness",
                          label: "Completeness",
                          allLabel: "Any completeness",
                          options: checkCompleteness.map((r) => ({ value: r, label: humanise(r) })),
                        },
                      ]
                    : []),
                  ...(checkSources.length > 1
                    ? [{ key: "source", label: "Source", allLabel: "Any source", options: checkSources.map((r) => ({ value: r, label: humanise(r) })) }]
                    : []),
                ]}
                rows={checkRows}
                pageSize={10}
                empty={
                  <EmptyState
                    icon={RadarIcon}
                    title="No checks yet"
                    description={
                      c.next_check_at ? (
                        <>
                          First check <DateTime value={c.next_check_at} />.
                        </>
                      ) : (
                        "Checks start once the report is submitted."
                      )
                    }
                    className="py-6"
                  />
                }
              />
            </section>
          </>
        }
        side={
          <>
            {d.outcome ? (
              <SectionCard title="Outcome" icon={TrophyIcon} description="One chargeable outcome per case.">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={toneForStatus(d.outcome.status)}>{humanise(d.outcome.status)}</StatusBadge>
                    <span className="text-xs text-foreground-light">{humanise(d.outcome.method)}</span>
                  </div>
                  <dl className="space-y-1.5 text-sm tabular-nums">
                    <div className="flex justify-between text-foreground-light">
                      <dt>Fee</dt>
                      <dd>{formatAud(d.outcome.unit_price_cents)}</dd>
                    </div>
                    <div className="flex justify-between text-foreground-light">
                      <dt>GST</dt>
                      <dd>{formatAud(d.outcome.gst_cents)}</dd>
                    </div>
                    <div className="flex justify-between border-t pt-1.5 font-medium text-foreground">
                      <dt>Total</dt>
                      <dd>{formatAud(d.outcome.total_cents)}</dd>
                    </div>
                  </dl>
                  <p className="text-xs text-foreground-lighter">
                    Verified <DateTime value={d.outcome.verified_at} /> by {who(c.outcome_verified_by)}
                  </p>
                </div>
              </SectionCard>
            ) : null}
            <SectionCard title="History" icon={HistoryIcon}>
              <div className="space-y-4">
                <Timeline items={history} />
                {c.provider_review_id ? <p className="border-t pt-3 text-xs break-all text-foreground-lighter">Provider review {c.provider_review_id}</p> : null}
              </div>
            </SectionCard>
          </>
        }
      />
    </>
  );
}
