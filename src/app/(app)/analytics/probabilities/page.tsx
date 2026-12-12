import { BrainCircuitIcon, EyeIcon, LayersIcon, ListChecksIcon, SigmaIcon, SlidersHorizontalIcon, TriangleAlertIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { RateIntervalChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { RefreshEstimatesButton } from "@/components/opportunities/refresh-estimates-button";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { pct } from "@/lib/analytics/labels";
import { fetchProbabilityEstimates, fetchScoringModels, type ProbabilityEstimateRow } from "@/lib/data/queries";
import { industryName, stateName } from "@/lib/discovery/reference";
import { PROBABILITY_STAGES } from "@/lib/intelligence/stages";
import { formatEstimate, isLowEvidence } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Probability Models" };

const n = (v: number) => v.toLocaleString("en-AU");

/** "67% (16–99%), n = 1, low evidence": never a bare rate from a handful of outcomes. */
function estimateText(e: ProbabilityEstimateRow): string {
  return formatEstimate(e.posterior_mean, { low: e.ci_low, high: e.ci_high }, e.successes + e.failures);
}

function segmentName(e: ProbabilityEstimateRow): string {
  if (e.segment_type === "industry") return industryName(e.segment_key) || e.segment_key;
  if (e.segment_type === "state") return stateName(e.segment_key) || e.segment_key;
  return "Overall";
}

const stageLabel = (key: string) => PROBABILITY_STAGES.find((s) => s.key === key)?.label ?? key;
const lowEvidence = (e: ProbabilityEstimateRow) => isLowEvidence(e.successes + e.failures, { low: e.ci_low, high: e.ci_high });

export default async function ProbabilityModelsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const client = await createClient();
  // The estimates belong to the active model, so they can only be fetched once it is known.
  const models = await fetchScoringModels(client, org.organisation_id);
  const active = models.find((m) => m.status === "active");
  const estimates = active ? await fetchProbabilityEstimates(client, org.organisation_id, active.id) : [];
  const orgRows = new Map(estimates.filter((e) => e.segment_type === "organisation").map((e) => [e.stage, e]));
  const segments = estimates.filter((e) => e.segment_type !== "organisation" && e.successes + e.failures > 0);
  const computedAt = estimates.reduce<string | null>((max, e) => (!max || e.computed_at > max ? e.computed_at : max), null);
  const synthetic = estimates.some((e) => e.is_synthetic);

  const stageRows = PROBABILITY_STAGES.flatMap((s) => {
    const e = orgRows.get(s.key);
    return e ? [{ stage: s, e }] : [];
  });
  const observed = stageRows.filter(({ e }) => e.data_status === "observed").length;
  const lowCount = stageRows.filter(({ e }) => lowEvidence(e)).length;
  const chartRows = stageRows.map(({ stage, e }) => ({
    label: stage.label,
    mean: e.posterior_mean,
    low: e.ci_low,
    high: e.ci_high,
    n: e.successes + e.failures,
  }));

  const segmentStages = [...new Set(segments.map((e) => e.stage))];
  const segmentTableRows: DataRow[] = segments.map((e) => ({
    id: `${e.stage}:${e.segment_type}:${e.segment_key}`,
    search: `${stageLabel(e.stage)} ${segmentName(e)} ${e.segment_key} ${e.segment_type}`,
    facets: { stage: e.stage, type: e.segment_type, evidence: lowEvidence(e) ? "low" : "adequate" },
    sort: {
      stage: stageLabel(e.stage),
      segment: segmentName(e),
      successes: e.successes,
      failures: e.failures,
      resolved: e.successes + e.failures,
      pending: e.pending,
      estimate: e.posterior_mean,
      low: e.ci_low,
      high: e.ci_high,
    },
    export: { segment: `${segmentName(e)} (${e.segment_type === "industry" ? "industry" : "state"})` },
    cells: {
      resolved: <span className="tabular-nums">{n(e.successes + e.failures)}</span>,
      pending: <span className="tabular-nums">{n(e.pending)}</span>,
      low: <span className="tabular-nums">{pct(e.ci_low)}</span>,
      high: <span className="tabular-nums">{pct(e.ci_high)}</span>,
      stage: stageLabel(e.stage),
      segment: (
        <div>
          <span className="text-foreground">{segmentName(e)}</span>
          <div className="text-xs text-foreground-lighter">{e.segment_type === "industry" ? "Industry" : "State"}</div>
        </div>
      ),
      successes: <span className="tabular-nums">{n(e.successes)}</span>,
      failures: <span className="tabular-nums">{n(e.failures)}</span>,
      estimate: (
        <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
          {estimateText(e)}
          {lowEvidence(e) ? <StatusBadge tone="warning">Low evidence</StatusBadge> : null}
        </span>
      ),
      prior: (
        <span className="text-xs text-foreground-light tabular-nums">
          Beta({e.prior_alpha.toFixed(2)}, {e.prior_beta.toFixed(2)})
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Probability Models"
        description="Separate Beta-Binomial estimates for each stage of the funnel, each conditional on the stage before it. Every estimate shows its 95% credible interval and sample size; small samples are flagged rather than shown as certainties."
        meta={
          <>
            {active ? (
              <StatusBadge tone="ok">
                Model v{active.version} ({active.name})
              </StatusBadge>
            ) : (
              <StatusBadge tone="warning">No active scoring model</StatusBadge>
            )}
            {computedAt ? (
              <span className="text-xs text-foreground-lighter">
                Computed <DateTime value={computedAt} />
              </span>
            ) : null}
            <SyntheticBadge synthetic={synthetic} />
          </>
        }
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/opportunities/scoring">
                <SlidersHorizontalIcon /> Priors and weights
              </Link>
            </Button>
            <RefreshEstimatesButton organisationId={org.organisation_id} />
          </>
        }
      />

      <StatCardGrid>
        <StatCard
          label="Active model"
          value={active ? `v${active.version}` : "None"}
          icon={BrainCircuitIcon}
          tone={active ? "brand" : "warning"}
          hint={active ? active.name : "Activate a model to compute estimates"}
          href="/opportunities/scoring"
        />
        <StatCard
          label="Stages observed"
          value={`${n(observed)} of ${n(stageRows.length || PROBABILITY_STAGES.length)}`}
          icon={EyeIcon}
          tone="info"
          hint="Others use only their configured prior"
        />
        <StatCard
          label="Low-evidence stage estimates"
          value={n(lowCount)}
          icon={TriangleAlertIcon}
          tone={lowCount > 0 ? "warning" : "default"}
          hint="Few outcomes or a wide interval"
        />
        <StatCard
          label="Segments with outcomes"
          value={n(segments.length)}
          icon={LayersIcon}
          hint="Industry and state estimates, shrunk towards the overall rate"
        />
      </StatCardGrid>

      {estimates.length === 0 ? (
        <SectionCard title="Stage estimates" icon={SigmaIcon}>
          <EmptyState
            icon={SigmaIcon}
            title="No estimates yet"
            description="They are computed hourly, after a model is activated, or when you refresh."
          />
        </SectionCard>
      ) : (
        <>
          <ChartCard
            title="Stage probabilities"
            description="Posterior mean per stage with its 95% credible interval (whiskers). A stage with no resolved outcomes shows its prior, and its wide interval says how little that tells you."
            table={
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Stage</TableHead>
                    <TableHead className="text-right">Posterior mean</TableHead>
                    <TableHead className="text-right">95% credible interval</TableHead>
                    <TableHead className="text-right">Resolved outcomes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {chartRows.map((r) => (
                    <TableRow key={r.label}>
                      <TableCell>{r.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{pct(r.mean)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {pct(r.low)}–{pct(r.high)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.n)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            }
          >
            <RateIntervalChart rows={chartRows} labelWidth={180} />
          </ChartCard>

          <SectionCard
            title="Stage estimates"
            icon={ListChecksIcon}
            description={
              <>
                Posterior Beta(α + successes, β + failures). Every stage is now observed from the system&apos;s own records; a stage
                with no resolved outcomes yet rests on its configured prior, and its interval shows how little that says.
              </>
            }
          >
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
                {stageRows.map(({ stage: s, e }) => (
                  <TableRow key={s.key}>
                    <TableCell className="max-w-72 whitespace-normal">
                      <span className="font-medium text-foreground">{s.label}</span>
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
                    <TableCell className="text-right tabular-nums">{n(e.successes)}</TableCell>
                    <TableCell className="text-right tabular-nums">{n(e.failures)}</TableCell>
                    <TableCell className="text-right tabular-nums">{n(e.pending)}</TableCell>
                    <TableCell className="tabular-nums">{estimateText(e)}</TableCell>
                    <TableCell className="text-right text-xs text-foreground-light tabular-nums">
                      Beta({e.prior_alpha}, {e.prior_beta})
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SectionCard>
        </>
      )}

      <section className="space-y-3">
        <SectionHeading
          title="Segments with observed outcomes"
          description={
            <>
              Each segment&apos;s prior borrows strength from the overall rate (empirical-Bayes shrinkage), so a segment
              with one success from one observation is never shown as a 100% rate.
            </>
          }
        />
        <DataTable
          noun="segment estimates"
          searchPlaceholder="Industry, state or stage"
          columns={[
            { key: "stage", header: "Stage" },
            { key: "segment", header: "Segment" },
            { key: "successes", header: "Successes", align: "right", format: "count", summary: "sum" },
            { key: "failures", header: "Failures", align: "right", format: "count", summary: "sum" },
            { key: "resolved", header: "Resolved", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "pending", header: "Pending", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "estimate", header: "Estimate (95% credible interval)", format: "percent" },
            { key: "low", header: "Interval low", align: "right", format: "percent", hidden: true },
            { key: "high", header: "Interval high", align: "right", format: "percent", hidden: true },
            { key: "prior", header: "Shrinkage prior", align: "right", hideBelow: "lg" },
          ]}
          facets={[
            {
              key: "stage",
              label: "Stage",
              allLabel: "Any stage",
              options: PROBABILITY_STAGES.filter((s) => segmentStages.includes(s.key)).map((s) => ({ value: s.key, label: s.label })),
            },
            {
              key: "type",
              label: "Segment type",
              allLabel: "Industries and states",
              options: [
                { value: "industry", label: "Industries" },
                { value: "state", label: "States" },
              ],
            },
            {
              key: "evidence",
              label: "Evidence",
              allLabel: "Any evidence",
              options: [
                { value: "low", label: "Low evidence" },
                { value: "adequate", label: "Adequate evidence" },
              ],
            },
          ]}
          rows={segmentTableRows}
          empty={
            <EmptyState
              icon={LayersIcon}
              title="No segment has observed outcomes yet"
              description="Segment estimates appear once an industry or state has resolved outcomes for a stage."
            />
          }
        />
      </section>
    </>
  );
}
