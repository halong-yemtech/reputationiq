import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { RefreshEstimatesButton } from "@/components/opportunities/refresh-estimates-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchProbabilityEstimates, fetchScoringModels, type ProbabilityEstimateRow } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { PROBABILITY_STAGES } from "@/lib/intelligence/stages";
import { formatEstimate } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Probability Models" };

/** "67% (16–99%), n = 1, low evidence": never a bare rate from a handful of outcomes. */
function estimateText(e: ProbabilityEstimateRow): string {
  return formatEstimate(e.posterior_mean, { low: e.ci_low, high: e.ci_high }, e.successes + e.failures);
}

function segmentName(e: ProbabilityEstimateRow): string {
  if (e.segment_type === "industry") return industryName(e.segment_key) || e.segment_key;
  if (e.segment_type === "state") return stateName(e.segment_key) || e.segment_key;
  return "Organisation";
}

export default async function ProbabilityModelsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const client = await createClient();
  const models = await fetchScoringModels(client, org.organisation_id);
  const active = models.find((m) => m.status === "active");
  const estimates = active ? await fetchProbabilityEstimates(client, org.organisation_id, active.id) : [];
  const orgRows = new Map(estimates.filter((e) => e.segment_type === "organisation").map((e) => [e.stage, e]));
  const segments = estimates.filter((e) => e.segment_type !== "organisation" && e.successes + e.failures > 0);
  const computedAt = estimates.reduce<string | null>((max, e) => (!max || e.computed_at > max ? e.computed_at : max), null);
  const synthetic = estimates.some((e) => e.is_synthetic);

  return (
    <>
      <PageHeader
        title="Probability Models"
        description="Separate Beta-Binomial estimates for each stage of the funnel, each conditional on the stage before it. Every estimate shows its 95% credible interval and sample size; small samples are flagged rather than shown as certainties."
        actions={<RefreshEstimatesButton organisationId={org.organisation_id} />}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-light">
        {active ? (
          <span>
            Model v{active.version} ({active.name}).{" "}
            <Link href="/opportunities/scoring" className="text-brand-link hover:underline">
              Priors and weights
            </Link>
          </span>
        ) : (
          <span>No active scoring model.</span>
        )}
        {computedAt ? (
          <span>
            · Computed <DateTime value={computedAt} />
          </span>
        ) : null}
        <SyntheticBadge synthetic={synthetic} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Stage estimates</CardTitle>
          <CardDescription>
            Posterior Beta(α + successes, β + failures). Every stage is now observed from the system&apos;s own records; a
            stage with no resolved outcomes yet rests on its configured prior, and its interval shows how little that says.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {estimates.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No estimates yet. They are computed hourly, after a model is activated, or when you refresh.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stage</TableHead>
                  <TableHead>Data</TableHead>
                  <TableHead className="text-right">Successes</TableHead>
                  <TableHead className="text-right">Failures</TableHead>
                  <TableHead className="text-right">Pending</TableHead>
                  <TableHead>Estimate (95% credible interval)</TableHead>
                  <TableHead className="text-right">Prior</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {PROBABILITY_STAGES.map((s) => {
                  const e = orgRows.get(s.key);
                  if (!e) return null;
                  return (
                    <TableRow key={s.key}>
                      <TableCell className="max-w-72 whitespace-normal">
                        {s.label}
                        <div className="text-xs text-foreground-lighter">
                          {s.condition} (per {s.unit.replace("_", " ")})
                        </div>
                      </TableCell>
                      <TableCell>
                        {e.data_status === "observed" ? (
                          <StatusBadge tone="ok">Observed</StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral">Prior only</StatusBadge>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{e.successes}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.failures}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.pending}</TableCell>
                      <TableCell className="tabular-nums">{estimateText(e)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums text-foreground-light">
                        Beta({e.prior_alpha}, {e.prior_beta})
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Segments with observed outcomes</CardTitle>
          <CardDescription>
            Each segment&apos;s prior borrows strength from the rest of the organisation (empirical-Bayes shrinkage), so
            a segment with one success from one observation is never shown as a 100% rate.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {segments.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No segment has observed outcomes yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stage</TableHead>
                  <TableHead>Segment</TableHead>
                  <TableHead className="text-right">Successes</TableHead>
                  <TableHead className="text-right">Failures</TableHead>
                  <TableHead>Estimate (95% credible interval)</TableHead>
                  <TableHead className="text-right">Shrinkage prior</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {segments.map((e) => (
                  <TableRow key={`${e.stage}:${e.segment_type}:${e.segment_key}`}>
                    <TableCell>{PROBABILITY_STAGES.find((s) => s.key === e.stage)?.label ?? e.stage}</TableCell>
                    <TableCell>
                      {segmentName(e)}
                      <div className="text-xs text-foreground-lighter">{e.segment_type === "industry" ? "Industry" : "State"}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.successes}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.failures}</TableCell>
                    <TableCell className="tabular-nums">{estimateText(e)}</TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-foreground-light">
                      Beta({e.prior_alpha.toFixed(2)}, {e.prior_beta.toFixed(2)})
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
