import { CalendarClockIcon, ClockIcon, HourglassIcon, SigmaIcon, TargetIcon, TimerIcon, TimerOffIcon, UsersIcon } from "lucide-react";
import type { Metadata } from "next";
import { AnalyticsToolbar, OptionLinks } from "@/components/analytics/common";
import { StepCurveChart, type StepSeries } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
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
  const [sp, client] = await Promise.all([props.searchParams, createClient()]);
  const requested = first(sp.kind) ?? "";
  const kind: DurationKind = (DURATION_KINDS as readonly string[]).includes(requested) ? (requested as DurationKind) : "email_to_reply";
  const info = DURATION_INFO[kind];
  const d = await fetchDurations(client, org.organisation_id, kind);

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
  const hasPrimary = causes.includes(info.primary);
  const primaryIntervals = hasPrimary && n > 0 ? bootstrapCif(observations, info.primary, HORIZONS, { replicates: n > 5000 ? 200 : 1000 }) : null;
  const others = causes.filter((c) => c !== info.primary);
  const km = kaplanMeier(observations.map((o) => ({ time: o.time, event: o.cause !== null })));
  const sparseFrom = km.steps.find((s) => s.atRisk < KM_MIN_AT_RISK)?.time ?? null;
  const completed = describe(observations.filter((o) => o.cause === info.primary).map((o) => o.time));
  const primaryName = outcomeLabel(info.primary);

  const horizonTable =
    cif.causes.length > 0 ? (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Within</TableHead>
            {hasPrimary ? <TableHead>{primaryName} (95% bootstrap interval)</TableHead> : null}
            {others.map((c) => (
              <TableHead key={c}>{outcomeLabel(c)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {HORIZONS.map((h, i) => (
            <TableRow key={h}>
              <TableCell>{h} days</TableCell>
              {hasPrimary ? (
                <TableCell className="tabular-nums">
                  {pct(cifAt(cif, info.primary, h))}
                  {primaryIntervals ? ` (${pct(primaryIntervals[i]!.low)}–${pct(primaryIntervals[i]!.high)})` : ""}
                </TableCell>
              ) : null}
              {others.map((c) => (
                <TableCell key={c} className="tabular-nums">
                  {pct(cifAt(cif, c, h))}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ) : null;

  return (
    <>
      <PageHeader
        title="Statistical Reports"
        description="How long each step takes, measured without ignoring the units still in progress: open units are censored, and competing outcomes (an unsubscribe instead of a reply) are kept apart with cumulative incidence rather than treated as failures or dropped."
      />
      <AnalyticsToolbar aside={<SyntheticBadge synthetic={d.is_synthetic} />}>
        <OptionLinks
          label="Interval"
          options={DURATION_KINDS.map((k) => ({ value: k, label: DURATION_INFO[k].label }))}
          current={kind}
          href={(k) => (k === "email_to_reply" ? "/analytics/reports" : `/analytics/reports?kind=${k}`)}
        />
      </AnalyticsToolbar>

      <StatCardGrid>
        <StatCard
          label="Units observed"
          value={n.toLocaleString("en-AU")}
          icon={UsersIcon}
          tone="brand"
          hint={`${open.toLocaleString("en-AU")} still open (censored)`}
        />
        <StatCard
          label="Median time to any outcome"
          value={km.median === null ? "Not reached" : days(km.median)}
          icon={TimerIcon}
          tone="info"
          hint="Kaplan–Meier, counting open units"
        />
        <StatCard
          label={`${primaryName} within 30 days`}
          value={hasPrimary ? pct(cifAt(cif, info.primary, 30)) : "—"}
          icon={TargetIcon}
          tone={hasPrimary ? "brand" : "default"}
          hint={primaryIntervals ? `95% bootstrap ${pct(primaryIntervals[2]!.low)}–${pct(primaryIntervals[2]!.high)}` : "No outcomes yet"}
        />
        <StatCard
          label={`Median among ${primaryName.toLowerCase()} only`}
          value={days(completed.median)}
          icon={HourglassIcon}
          tone={completed.n > 0 ? "warning" : "default"}
          hint="Completed units only: biased short"
        />
      </StatCardGrid>

      <ChartCard
        title={`Cumulative incidence: ${info.label.toLowerCase()}`}
        description={
          <>
            Share of units with each outcome by days since the {info.start} (Aalen–Johansen), n = {n.toLocaleString("en-AU")}. Curves stop
            rising when units are still open, not because they failed.
            {sparseFrom !== null ? (
              <>
                {" "}
                From day {sparseFrom.toFixed(0)} fewer than {KM_MIN_AT_RISK} units remain at risk; the curves past that point rest on very
                few units.
              </>
            ) : null}
          </>
        }
        table={horizonTable ?? undefined}
      >
        {n === 0 ? (
          <EmptyState icon={TimerOffIcon} title="No units yet" description="No units have started this interval yet." />
        ) : cif.causes.length === 0 ? (
          <EmptyState
            icon={ClockIcon}
            title="No outcome yet"
            description={`All ${n.toLocaleString("en-AU")} units are still open; no outcome has happened yet.`}
          />
        ) : (
          <StepCurveChart series={series} xLabel={`Days since ${info.start}`} />
        )}
      </ChartCard>

      <div className="grid gap-4 xl:grid-cols-2">
        {horizonTable ? (
          <SectionCard
            title="Incidence at fixed horizons"
            icon={CalendarClockIcon}
            description={
              primaryIntervals
                ? `Share of all units with each outcome within the horizon; ${primaryName.toLowerCase()} with a 95% bootstrap interval.`
                : "Share of all units with each outcome within the horizon."
            }
          >
            {horizonTable}
          </SectionCard>
        ) : null}
        <SectionCard
          title="Among completed units only"
          icon={SigmaIcon}
          className={horizonTable ? undefined : "xl:col-span-2"}
          description={
            <>
              Descriptive statistics for units that reached &ldquo;{primaryName.toLowerCase()}&rdquo;. They exclude open units, so they
              understate typical durations; use the curves above for planning.
            </>
          }
          actions={completed.n > 0 && completed.n < 30 ? <StatusBadge tone="warning">Low evidence: fewer than 30 completed units</StatusBadge> : null}
        >
          {completed.n === 0 ? (
            <EmptyState icon={HourglassIcon} title="No unit has completed yet" description={`Statistics appear once a unit reaches “${primaryName.toLowerCase()}”.`} />
          ) : (
            <DetailGrid columns={4}>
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
                <DetailItem key={label} label={label!}>
                  <span className="tabular-nums">{value}</span>
                </DetailItem>
              ))}
            </DetailGrid>
          )}
        </SectionCard>
      </div>
    </>
  );
}
