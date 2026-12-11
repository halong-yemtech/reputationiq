import type { Metadata } from "next";
import { OptionLinks, StatGrid, StatTile } from "@/components/analytics/common";
import { StepCurveChart, type StepSeries } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DURATION_INFO, outcomeLabel, pct } from "@/lib/analytics/labels";
import { DURATION_KINDS, fetchDurations, type DurationKind } from "@/lib/data/queries";
import { bootstrapCif, cifAt, cumulativeIncidence, describe, KM_MIN_AT_RISK, kaplanMeier } from "@/lib/statistics/survival";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Statistical Reports" };

const HORIZONS = [7, 14, 30, 60, 90, 180] as const;
const MAX_CHART_CAUSES = 3;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const days = (v: number | null) => (v === null ? "—" : `${v.toFixed(v < 10 ? 1 : 0)} days`);

export default async function StatisticalReportsPage(props: PageProps<"/analytics/reports">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const requested = first((await props.searchParams).kind) ?? "";
  const kind: DurationKind = (DURATION_KINDS as readonly string[]).includes(requested) ? (requested as DurationKind) : "email_to_reply";
  const info = DURATION_INFO[kind];
  const d = await fetchDurations(await createClient(), org.organisation_id, kind);

  const observations = d.rows.map(([time, cause]) => ({ time, cause }));
  const n = observations.length;
  const open = observations.filter((o) => o.cause === null).length;
  const cif = cumulativeIncidence(observations);
  // Primary outcome first, then the most frequent; the rest fold into "Other" on the chart.
  const causeCounts = new Map<string, number>();
  for (const o of observations) if (o.cause) causeCounts.set(o.cause, (causeCounts.get(o.cause) ?? 0) + 1);
  const causes = [...cif.causes].sort((a, b) => (a === info.primary ? -1 : b === info.primary ? 1 : (causeCounts.get(b) ?? 0) - (causeCounts.get(a) ?? 0)));
  const shown = causes.length > MAX_CHART_CAUSES ? causes.slice(0, MAX_CHART_CAUSES - 1) : causes;
  const folded = causes.filter((c) => !shown.includes(c));
  const maxTime = Math.max(1, ...observations.map((o) => o.time));
  const grid = Array.from({ length: 121 }, (_, i) => (maxTime * i) / 120);
  const series: StepSeries[] = [
    ...shown.map((c) => ({ key: c, label: outcomeLabel(c), points: grid.map((t) => ({ t, y: cifAt(cif, c, t) })) })),
    ...(folded.length > 0
      ? [{ key: "other", label: "Other outcomes", points: grid.map((t) => ({ t, y: folded.reduce((s, c) => s + cifAt(cif, c, t), 0) })) }]
      : []),
  ];
  const primaryIntervals =
    causes.includes(info.primary) && n > 0 ? bootstrapCif(observations, info.primary, HORIZONS, { replicates: n > 5000 ? 200 : 1000 }) : null;
  const km = kaplanMeier(observations.map((o) => ({ time: o.time, event: o.cause !== null })));
  const sparseFrom = km.steps.find((s) => s.atRisk < KM_MIN_AT_RISK)?.time ?? null;
  const completed = describe(observations.filter((o) => o.cause === info.primary).map((o) => o.time));

  return (
    <>
      <PageHeader
        title="Statistical Reports"
        description="How long each step takes, measured without ignoring the units still in progress: open units are censored, and competing outcomes (an unsubscribe instead of a reply) are kept apart with cumulative incidence rather than treated as failures or dropped."
      />
      <div className="flex flex-wrap items-center gap-4">
        <OptionLinks
          label="Interval"
          options={DURATION_KINDS.map((k) => ({ value: k, label: DURATION_INFO[k].label }))}
          current={kind}
          href={(k) => (k === "email_to_reply" ? "/analytics/reports" : `/analytics/reports?kind=${k}`)}
        />
        <SyntheticBadge synthetic={d.is_synthetic} />
      </div>
      <StatGrid>
        <StatTile label="Units observed" value={n.toLocaleString("en-AU")} detail={`${open.toLocaleString("en-AU")} still open (censored)`} />
        <StatTile
          label={`Median time to any outcome`}
          value={km.median === null ? "Not reached" : days(km.median)}
          detail="Kaplan–Meier, counting open units"
        />
        <StatTile
          label={`${outcomeLabel(info.primary)} within 30 days`}
          value={causes.includes(info.primary) ? pct(cifAt(cif, info.primary, 30)) : "—"}
          detail={primaryIntervals ? `95% bootstrap ${pct(primaryIntervals[2]!.low)}–${pct(primaryIntervals[2]!.high)}` : "No outcomes yet"}
        />
        <StatTile
          label={`Median among ${outcomeLabel(info.primary).toLowerCase()} only`}
          value={days(completed.median)}
          detail="Completed units only: biased short"
        />
      </StatGrid>
      <Card>
        <CardHeader>
          <CardTitle>Cumulative incidence: {info.label.toLowerCase()}</CardTitle>
          <CardDescription>
            Share of units with each outcome by days since the {info.start} (Aalen–Johansen). Curves stop rising when units are still open, not
            because they failed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {n === 0 ? (
            <p className="text-sm text-foreground-light">No units have started this interval yet.</p>
          ) : cif.causes.length === 0 ? (
            <p className="text-sm text-foreground-light">All {n} units are still open; no outcome has happened yet.</p>
          ) : (
            <StepCurveChart series={series} caption={`Cumulative incidence by outcome, n = ${n}`} xLabel={`Days since ${info.start}`} />
          )}
          {sparseFrom !== null ? (
            <p className="text-xs text-foreground-lighter">
              From day {sparseFrom.toFixed(0)} fewer than {KM_MIN_AT_RISK} units remain at risk; the curves past that point rest on very few units.
            </p>
          ) : null}
          {primaryIntervals ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Within</TableHead>
                  <TableHead>{outcomeLabel(info.primary)} (95% bootstrap interval)</TableHead>
                  {causes
                    .filter((c) => c !== info.primary)
                    .map((c) => (
                      <TableHead key={c}>{outcomeLabel(c)}</TableHead>
                    ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {HORIZONS.map((h, i) => (
                  <TableRow key={h}>
                    <TableCell>{h} days</TableCell>
                    <TableCell className="tabular-nums">
                      {pct(cifAt(cif, info.primary, h))} ({pct(primaryIntervals[i]!.low)}–{pct(primaryIntervals[i]!.high)})
                    </TableCell>
                    {causes
                      .filter((c) => c !== info.primary)
                      .map((c) => (
                        <TableCell key={c} className="tabular-nums">
                          {pct(cifAt(cif, c, h))}
                        </TableCell>
                      ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Among completed units only</CardTitle>
          <CardDescription>
            Descriptive statistics for units that reached &ldquo;{outcomeLabel(info.primary).toLowerCase()}&rdquo;. They exclude open units, so
            they understate typical durations; use the curves above for planning.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {completed.n === 0 ? (
            <p className="text-sm text-foreground-light">No unit has completed yet.</p>
          ) : (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
              {[
                ["Completed", completed.n.toLocaleString("en-AU")],
                ["Mean", days(completed.mean)],
                ["Standard deviation", days(completed.sd)],
                ["Median", days(completed.median)],
                ["25th percentile", days(completed.p25)],
                ["75th percentile", days(completed.p75)],
                ["90th percentile", days(completed.p90)],
                ["95th percentile", days(completed.p95)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-foreground-lighter">{label}</dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {completed.n > 0 && completed.n < 30 ? (
            <div className="mt-3">
              <StatusBadge tone="warning">Low evidence: fewer than 30 completed units</StatusBadge>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
