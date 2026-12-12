import {
  BadgeCheckIcon,
  Building2Icon,
  CalculatorIcon,
  CalendarClockIcon,
  GaugeIcon,
  HistoryIcon,
  NotebookPenIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  StarIcon,
  UserRoundCheckIcon,
  UserRoundIcon,
  WalletIcon,
  XCircleIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StarRating as Stars } from "@/components/common/star-rating";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { LeadEditor, NoteForm } from "@/components/opportunities/lead-editor";
import { DISQUALIFICATION_LABELS } from "@/components/opportunities/labels";
import { OpportunityActions } from "@/components/opportunities/opportunity-actions";
import { ComplianceBadge, ScoreBreakdown, ScoreFlags } from "@/components/opportunities/score-display";
import { datasetLabel } from "@/components/reviews/review-intelligence-card";
import { RatingPopover } from "@/components/reviews/rating-popover";
import { AssessmentBadges, eligibilityLabel, ReviewText, StarRating } from "@/components/reviews/review-text";
import { VerifyAssessmentDialog } from "@/components/reviews/verify-assessment-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchMembers,
  fetchOpportunityDetail,
  fetchProfileNames,
  fetchScoringModels,
  QueryError,
  type OpportunityDetail,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { classificationLabel } from "@/lib/intelligence/classification";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Opportunity" };

const VERIFICATION_LABELS: Record<string, string> = {
  unverified: "Not verified",
  confirmed: "Confirmed by a person",
  corrected: "Corrected by a person",
};

async function load(id: string): Promise<OpportunityDetail | null> {
  try {
    return await fetchOpportunityDetail(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

export default async function OpportunityPage(props: PageProps<"/opportunities/[opportunityId]">) {
  const { opportunityId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  if (!isUuid(opportunityId)) notFound();
  const detail = await load(opportunityId);
  if (!detail) notFound();

  const o = detail.opportunity;
  const b = detail.business;
  const client = await createClient();
  const canManage = can(org, "opportunities.manage");
  const canVerify = can(org, "reviews.verify");
  const [members, models, names] = await Promise.all([
    canManage && o.status === "qualified" ? fetchMembers(client, org.organisation_id) : Promise.resolve([]),
    fetchScoringModels(client, org.organisation_id),
    fetchProfileNames(client, [
      ...detail.notes.flatMap((n) => (n.author_id ? [n.author_id] : [])),
      ...[o.owner_id, o.qualified_by, o.disqualified_by].filter((x): x is string => Boolean(x)),
    ]),
  ]);
  const latest = detail.scores[0] ?? null;
  const model = latest ? models.find((m) => m.id === latest.model_version_id) : undefined;
  const weights = (model?.config.weights as Record<string, number> | undefined) ?? null;
  const ind = detail.indicators;
  const qualified = o.status === "qualified";

  const caseRatings = [...new Set(detail.cases.map((c) => c.rating))].sort((a, b) => b - a);
  const caseClassifications = [...new Set(detail.cases.map((c) => c.effective_classification))].sort((a, b) =>
    classificationLabel(a).localeCompare(classificationLabel(b)),
  );
  const caseEligibility = [...new Set(detail.cases.map((c) => c.effective_eligibility))].sort();
  const caseVerification = [...new Set(detail.cases.map((c) => c.verification_status))].sort();
  const caseRows: DataRow[] = detail.cases.map((c) => ({
    id: c.id,
    search: `${c.text ?? ""} ${c.author_label ?? ""} ${classificationLabel(c.effective_classification)} ${eligibilityLabel(c.effective_eligibility)} ${c.reasons.join(" ")} ${c.verification_note ?? ""}`,
    facets: {
      rating: String(c.rating),
      classification: c.effective_classification,
      eligibility: c.effective_eligibility,
      verification: c.verification_status,
    },
    sort: {
      stars: c.rating,
      assessment: classificationLabel(c.effective_classification),
      age: c.review_age_days,
      published: c.published_at,
    },
    export: {
      review: c.text ?? "",
      assessment: `${classificationLabel(c.effective_classification)} (${eligibilityLabel(c.effective_eligibility)})`,
    },
    cells: {
      review: (
        <div className="max-w-lg text-sm whitespace-normal">
          <div className="flex flex-wrap items-center gap-2">
            <StarRating rating={c.rating} />
            <span className="text-xs text-foreground-lighter">
              {c.author_label ? `${c.author_label} · ` : ""}
              <DateTime value={c.published_at} relative={false} />
            </span>
          </div>
          <p className="mt-1.5">
            <ReviewText text={c.text} evidence={c.evidence} />
          </p>
        </div>
      ),
      stars: <span className="tabular-nums">{c.rating}</span>,
      assessment: (
        <div className="max-w-72 whitespace-normal">
          <AssessmentBadges assessment={c} />
          {c.reasons[0] ? <div className="mt-1 text-xs text-foreground-lighter">{c.reasons[0]}</div> : null}
          {c.verification_note ? <div className="mt-1 text-xs text-foreground-light">Note: {c.verification_note}</div> : null}
        </div>
      ),
      age: <span className="tabular-nums">{c.review_age_days.toLocaleString("en-AU")}</span>,
      published: <DateTime value={c.published_at} relative={false} />,
      verify: <VerifyAssessmentDialog assessment={c} />,
    },
  }));

  return (
    <>
      <div className="space-y-3">
        <BackLink href={qualified ? "/leads" : "/opportunities"}>{qualified ? "Leads" : "Potential Opportunities"}</BackLink>
        <PageHeader
          title={b.display_name}
          description={[industryName(b.industry_key), [b.suburb, b.state, b.postcode].filter(Boolean).join(" ")]
            .filter(Boolean)
            .join(" · ")}
          meta={
            <>
              <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
              <ComplianceBadge status={o.compliance_status} />
              <SyntheticBadge synthetic={o.is_synthetic} />
            </>
          }
          actions={
            <>
              <Button variant="outline" asChild>
                <Link href={`/businesses/${b.id}`}>
                  <Building2Icon /> Business record
                </Link>
              </Button>
              {canManage ? (
                <OpportunityActions
                  opportunityId={o.id}
                  status={o.status}
                  complianceStatus={o.compliance_status}
                  businessActive={b.status === "active"}
                />
              ) : null}
            </>
          }
        />
      </div>

      {o.status === "disqualified" ? (
        <Alert>
          <XCircleIcon />
          <AlertTitle>
            Disqualified:{" "}
            {DISQUALIFICATION_LABELS[o.disqualification_code as keyof typeof DISQUALIFICATION_LABELS] ??
              o.disqualification_code}
          </AlertTitle>
          <AlertDescription>
            {o.disqualification_reason}
            {o.disqualified_by ? ` (${names.get(o.disqualified_by) ?? "a member"})` : ""}{" "}
            {o.disqualified_at ? <DateTime value={o.disqualified_at} /> : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <StatCardGrid>
        <StatCard
          label="Score"
          value={o.score ?? "—"}
          icon={GaugeIcon}
          tone="brand"
          hint={detail.model ? `${detail.model.name} v${detail.model.version}` : "Not scored yet"}
        />
        <StatCard
          label="Expected contribution"
          value={formatAudMicros(o.expected_value_micros)}
          icon={WalletIcon}
          tone="info"
          hint={`From ${o.expected_cases !== null ? o.expected_cases.toFixed(2) : "—"} expected case(s); planning figure`}
        />
        <StatCard
          label="Confirmed reviews"
          value={ind ? ind.confirmed_count : "—"}
          icon={BadgeCheckIcon}
          tone={ind && ind.flagged_count > 0 ? "warning" : "default"}
          hint={ind ? `${ind.flagged_count} awaiting a person` : "Not analysed"}
        />
        <StatCard
          label="Listed rating"
          value={
            ind?.reported_rating !== null && ind?.reported_rating !== undefined ? (
              <span className="inline-flex items-center gap-2">
                {ind.reported_rating.toFixed(1)}
                <Stars value={ind.reported_rating} showValue={false} />
              </span>
            ) : (
              "—"
            )
          }
          icon={StarIcon}
          tone="rating"
          hint={ind ? `${ind.negative_count} negative of ${ind.retrieved_count} retrieved` : "Not analysed"}
        />
      </StatCardGrid>

      <DetailLayout
        main={
          <>
            {qualified ? (
              <SectionCard
                title="Lead"
                icon={UserRoundCheckIcon}
                description={
                  <>
                    Qualified {o.qualified_at ? <DateTime value={o.qualified_at} /> : null}
                    {o.qualified_by ? ` by ${names.get(o.qualified_by) ?? "a member"}` : ""}.
                    {o.qualification_note ? ` “${o.qualification_note}”` : ""}
                  </>
                }
              >
                {canManage ? (
                  <LeadEditor
                    opportunityId={o.id}
                    ownerId={o.owner_id}
                    nextAction={o.next_action}
                    nextActionDueAt={o.next_action_due_at}
                    members={members
                      .filter((m) => m.status === "active")
                      .map((m) => ({ id: m.profile.id, name: m.profile.full_name || m.profile.email || m.profile.id }))}
                  />
                ) : (
                  <DetailGrid columns={2}>
                    <DetailItem label="Owner" icon={UserRoundIcon}>
                      {o.owner_id ? (names.get(o.owner_id) ?? "A member") : "Nobody"}
                    </DetailItem>
                    <DetailItem label="Next action" icon={CalendarClockIcon}>
                      {o.next_action ?? "None set"}
                      {o.next_action_due_at ? (
                        <span className="block text-xs text-foreground-lighter">
                          Due <DateTime value={o.next_action_due_at} />
                        </span>
                      ) : null}
                    </DetailItem>
                  </DetailGrid>
                )}
              </SectionCard>
            ) : null}

            <section className="space-y-3">
              <SectionHeading
                title="Potential cases"
                description="Reviews the assessor flagged or a person confirmed. Nothing is described to the business as fake, illegal or removable until a person has confirmed it, and nothing is reported automatically."
              />
              <DataTable
                noun="reviews"
                searchPlaceholder="Review text, author or reason"
                columns={[
                  { key: "review", header: "Review", className: "min-w-80" },
                  { key: "stars", header: "Stars", align: "right", format: "number", summary: "avg", hidden: true },
                  { key: "assessment", header: "Assessment", sortable: true },
                  { key: "age", header: "Age (days)", align: "right", format: "count", summary: "avg", hidden: true },
                  { key: "published", header: "Published", format: "date", hidden: true },
                  ...(canVerify ? [{ key: "verify", header: "Actions", align: "right" as const, srOnlyHeader: true }] : []),
                ]}
                facets={[
                  ...(caseRatings.length > 1
                    ? [
                        {
                          key: "rating",
                          label: "Stars",
                          allLabel: "Any rating",
                          options: caseRatings.map((r) => ({ value: String(r), label: `${r} star${r === 1 ? "" : "s"}` })),
                        },
                      ]
                    : []),
                  ...(caseClassifications.length > 1
                    ? [
                        {
                          key: "classification",
                          label: "Classification",
                          allLabel: "Any classification",
                          options: caseClassifications.map((v) => ({ value: v, label: classificationLabel(v) })),
                        },
                      ]
                    : []),
                  ...(caseEligibility.length > 1
                    ? [{ key: "eligibility", label: "Eligibility", allLabel: "Any eligibility", options: caseEligibility.map((v) => ({ value: v, label: eligibilityLabel(v) })) }]
                    : []),
                  ...(caseVerification.length > 1
                    ? [
                        {
                          key: "verification",
                          label: "Verification",
                          allLabel: "Any verification",
                          options: caseVerification.map((v) => ({ value: v, label: VERIFICATION_LABELS[v] ?? humanise(v) })),
                        },
                      ]
                    : []),
                ]}
                rows={caseRows}
                defaultSort={{ key: "published", dir: "desc" }}
                pageSize={10}
                empty={<EmptyState icon={StarIcon} title="No flagged reviews" description="No flagged reviews inside their retention period." />}
              />
            </section>

            {latest ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <CalculatorIcon className="size-4 text-foreground-lighter" aria-hidden />
                    Latest score breakdown
                  </CardTitle>
                  <CardDescription>
                    Scorer {latest.scorer_version}, <DateTime value={latest.scored_at} />. Probabilities are separate
                    conditional estimates; only the documented funnel chain is multiplied.
                  </CardDescription>
                </CardHeader>
                {/* Not CardContent: the breakdown frames its own tables. */}
                <div className="px-(--card-px) py-(--card-py)">
                  <ScoreBreakdown score={latest} weights={weights} />
                </div>
              </Card>
            ) : null}

            <SectionCard title="Notes" icon={NotebookPenIcon} description="Notes are kept as written; they cannot be edited.">
              <div className="space-y-5">
                {canManage ? <NoteForm opportunityId={o.id} /> : null}
                {detail.notes.length === 0 ? (
                  <p className="text-sm text-foreground-lighter">No notes yet.</p>
                ) : (
                  <Timeline
                    items={detail.notes.map((n) => ({
                      id: n.id,
                      icon: NotebookPenIcon,
                      title: <span className="font-medium">{n.author_id ? (names.get(n.author_id) ?? "A member") : "Unknown"}</span>,
                      meta: <DateTime value={n.created_at} />,
                      body: <p className="whitespace-pre-line">{n.body}</p>,
                    }))}
                  />
                )}
              </div>
            </SectionCard>
          </>
        }
        side={
          <>
            <SectionCard
              title="Compliance"
              icon={ShieldCheckIcon}
              description="Decided from human-verified reviews only, separately from the score."
            >
              <div className="space-y-3 text-sm">
                <ComplianceBadge status={o.compliance_status} />
                {o.compliance_reasons.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-5 text-foreground-light">
                    {o.compliance_reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                ) : null}
                <p className="text-xs text-foreground-lighter">
                  Checked <DateTime value={o.compliance_checked_at} />
                </p>
              </div>
            </SectionCard>

            <SectionCard
              title="Scoring"
              icon={GaugeIcon}
              description={
                detail.model ? `${detail.model.name} (version ${detail.model.version}, ${detail.model.status})` : "Not scored yet"
              }
              actions={
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/opportunities/scoring">
                    <SlidersHorizontalIcon /> Models
                  </Link>
                </Button>
              }
            >
              <div className="space-y-3 text-sm">
                <p className="text-foreground-light">
                  Expected contribution {formatAudMicros(o.expected_value_micros)} from{" "}
                  {o.expected_cases !== null ? o.expected_cases.toFixed(2) : "—"} expected case(s)
                </p>
                <ScoreFlags flags={o.score_flags} />
                {o.scored_at ? (
                  <p className="text-xs text-foreground-lighter">
                    Scored <DateTime value={o.scored_at} />
                  </p>
                ) : null}
              </div>
            </SectionCard>

            <SectionCard title="Reviews" icon={StarIcon} description={ind ? datasetLabel(ind) : "Not analysed"}>
              {ind ? (
                <DetailGrid columns={2}>
                  <DetailItem label="Confirmed">{ind.confirmed_count}</DetailItem>
                  <DetailItem label="Awaiting a person">{ind.flagged_count}</DetailItem>
                  {ind.needs_review_count > 0 ? (
                    <DetailItem label="Need legal or records review" className="sm:col-span-2">
                      {ind.needs_review_count}
                    </DetailItem>
                  ) : null}
                  <DetailItem label="Negative">
                    {ind.negative_count} of {ind.retrieved_count} retrieved
                  </DetailItem>
                  <DetailItem label="Listed rating">
                    {ind.reported_rating !== null ? (
                      <RatingPopover
                        businessId={ind.business_id}
                        rating={ind.reported_rating}
                        count={ind.reported_review_count}
                        provider={ind.reported_provider_key}
                      />
                    ) : (
                      "—"
                    )}
                  </DetailItem>
                </DetailGrid>
              ) : (
                <p className="text-sm text-foreground-lighter">This business&apos;s reviews have not been analysed.</p>
              )}
            </SectionCard>

            <SectionCard title="Score history" icon={HistoryIcon} description="The last ten scores, each with the model version it used.">
              {detail.scores.length === 0 ? (
                <p className="text-sm text-foreground-lighter">Not scored yet.</p>
              ) : (
                <Timeline
                  items={detail.scores.map((s, i) => ({
                    id: String(s.id),
                    icon: GaugeIcon,
                    tone: i === 0 ? ("brand" as const) : ("default" as const),
                    title: (
                      <>
                        Score <span className="font-semibold tabular-nums">{s.score}</span>
                        <span className="text-foreground-lighter"> · </span>
                        <span className="tabular-nums">{formatAudMicros(s.expected_contribution_micros)}</span> contribution
                      </>
                    ),
                    meta: (
                      <>
                        <DateTime value={s.scored_at} /> · v{models.find((m) => m.id === s.model_version_id)?.version ?? "?"} ·{" "}
                        {humanise(s.compliance_status)}
                      </>
                    ),
                  }))}
                />
              )}
            </SectionCard>
          </>
        }
      />
    </>
  );
}
