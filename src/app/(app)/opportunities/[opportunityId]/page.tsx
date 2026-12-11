import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { LeadEditor, NoteForm } from "@/components/opportunities/lead-editor";
import { DISQUALIFICATION_LABELS, OpportunityActions } from "@/components/opportunities/opportunity-actions";
import { ComplianceBadge, ScoreBreakdown, ScoreFlags } from "@/components/opportunities/score-display";
import { datasetLabel } from "@/components/reviews/review-intelligence-card";
import { AssessmentBadges, ReviewText, StarRating } from "@/components/reviews/review-text";
import { VerifyAssessmentDialog } from "@/components/reviews/verify-assessment-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  fetchMembers,
  fetchOpportunityDetail,
  fetchProfileNames,
  fetchScoringModels,
  QueryError,
  type OpportunityDetail,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Opportunity" };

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

  return (
    <>
      <PageHeader
        title={b.display_name}
        description={[industryName(b.industry_key), [b.suburb, b.state, b.postcode].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(" · ")}
        actions={
          canManage ? (
            <OpportunityActions
              opportunityId={o.id}
              status={o.status}
              complianceStatus={o.compliance_status}
              businessActive={b.status === "active"}
            />
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
        <SyntheticBadge synthetic={o.is_synthetic} />
        <Link href={`/businesses/${b.id}`} className="text-brand-link hover:underline">
          Business record
        </Link>
        <Link href={o.status === "qualified" ? "/leads" : "/opportunities"} className="text-brand-link hover:underline">
          {o.status === "qualified" ? "All leads" : "All opportunities"}
        </Link>
      </div>

      {o.status === "disqualified" ? (
        <Alert>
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

      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Compliance</CardTitle>
            <CardDescription>Decided from human-verified reviews only, separately from the score.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <ComplianceBadge status={o.compliance_status} />
            <ul className="list-disc space-y-1 pl-5 text-foreground-light">
              {o.compliance_reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p className="text-xs text-foreground-lighter">
              Checked <DateTime value={o.compliance_checked_at} />
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Score</CardTitle>
            <CardDescription>
              {detail.model ? `${detail.model.name} (version ${detail.model.version}, ${detail.model.status})` : "Not scored yet"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="text-3xl tabular-nums">{o.score ?? "—"}</div>
            <div className="text-foreground-light">
              Expected contribution {formatAudMicros(o.expected_value_micros)} from{" "}
              {o.expected_cases !== null ? o.expected_cases.toFixed(2) : "—"} expected case(s)
            </div>
            <ScoreFlags flags={o.score_flags} />
            {o.scored_at ? (
              <p className="text-xs text-foreground-lighter">
                Scored <DateTime value={o.scored_at} />
              </p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Reviews</CardTitle>
            <CardDescription>{ind ? datasetLabel(ind) : "Not analysed"}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {ind ? (
              <>
                <div>
                  {ind.confirmed_count} confirmed · {ind.flagged_count} awaiting a person
                  {ind.needs_review_count > 0 ? ` · ${ind.needs_review_count} need legal or records review` : ""}
                </div>
                <div className="text-foreground-light">
                  {ind.negative_count} negative of {ind.retrieved_count} retrieved
                  {ind.reported_rating !== null ? ` · listed ${ind.reported_rating.toFixed(1)} stars` : ""}
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {o.status === "qualified" ? (
        <Card>
          <CardHeader>
            <CardTitle>Lead</CardTitle>
            <CardDescription>
              Qualified {o.qualified_at ? <DateTime value={o.qualified_at} /> : null}
              {o.qualified_by ? ` by ${names.get(o.qualified_by) ?? "a member"}` : ""}.
              {o.qualification_note ? ` “${o.qualification_note}”` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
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
              <dl className="space-y-1 text-sm">
                <div>Owner: {o.owner_id ? (names.get(o.owner_id) ?? "A member") : "Nobody"}</div>
                <div>
                  Next action: {o.next_action ?? "None set"}
                  {o.next_action_due_at ? (
                    <>
                      {" "}
                      (due <DateTime value={o.next_action_due_at} />)
                    </>
                  ) : null}
                </div>
              </dl>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Potential cases</CardTitle>
          <CardDescription>
            Reviews the assessor flagged or a person confirmed. Nothing is described to the business as fake, illegal or
            removable until a person has confirmed it, and nothing is reported automatically.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {detail.cases.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No flagged reviews inside their retention period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-80">Review</TableHead>
                  <TableHead>Assessment</TableHead>
                  {can(org, "reviews.verify") ? <TableHead className="sr-only">Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.cases.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-lg whitespace-normal align-top text-sm">
                      <StarRating rating={c.rating} />
                      <p className="mt-1">
                        <ReviewText text={c.text} evidence={c.evidence} />
                      </p>
                    </TableCell>
                    <TableCell className="max-w-72 whitespace-normal align-top">
                      <AssessmentBadges assessment={c} />
                      {c.reasons[0] ? <div className="mt-1 text-xs text-foreground-lighter">{c.reasons[0]}</div> : null}
                      {c.verification_note ? (
                        <div className="mt-1 text-xs text-foreground-light">Note: {c.verification_note}</div>
                      ) : null}
                    </TableCell>
                    {can(org, "reviews.verify") ? (
                      <TableCell className="text-right align-top">
                        <VerifyAssessmentDialog assessment={c} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {latest ? (
        <Card>
          <CardHeader>
            <CardTitle>Latest score breakdown</CardTitle>
            <CardDescription>
              Scorer {latest.scorer_version}, <DateTime value={latest.scored_at} />. Probabilities are separate
              conditional estimates; only the documented funnel chain is multiplied.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScoreBreakdown score={latest} weights={weights} />
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Notes</CardTitle>
            <CardDescription>Notes are kept as written; they cannot be edited.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {canManage ? <NoteForm opportunityId={o.id} /> : null}
            {detail.notes.length === 0 ? (
              <p className="text-sm text-foreground-light">No notes yet.</p>
            ) : (
              <ul className="space-y-3">
                {detail.notes.map((n) => (
                  <li key={n.id} className="text-sm">
                    <p className="whitespace-pre-line">{n.body}</p>
                    <p className="text-xs text-foreground-lighter">
                      {n.author_id ? (names.get(n.author_id) ?? "A member") : "Unknown"} · <DateTime value={n.created_at} />
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Score history</CardTitle>
            <CardDescription>The last ten scores, each with the model version it used.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.scores.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">Not scored yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Scored</TableHead>
                    <TableHead className="text-right">Score</TableHead>
                    <TableHead className="text-right">Contribution</TableHead>
                    <TableHead>Model</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.scores.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <DateTime value={s.scored_at} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{s.score}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(s.expected_contribution_micros)}</TableCell>
                      <TableCell className="text-xs">
                        v{models.find((m) => m.id === s.model_version_id)?.version ?? "?"} · {humanise(s.compliance_status)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
