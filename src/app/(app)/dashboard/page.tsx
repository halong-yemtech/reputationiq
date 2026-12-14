import {
  ActivityIcon,
  CircleAlertIcon,
  CrosshairIcon,
  HandCoinsIcon,
  HandshakeIcon,
  LandmarkIcon,
  MessageSquareReplyIcon,
  RadarIcon,
  ReceiptTextIcon,
  SendIcon,
  ServerCogIcon,
  StarIcon,
  TrophyIcon,
  WalletIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard, DonutChart, Sparkline, TrendChart } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { SegmentedLinks } from "@/components/common/segmented-links";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise, StatusBadge } from "@/components/common/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchDashboardTrends, fetchExecutiveSummary, TREND_WINDOWS, type DashboardTrends } from "@/lib/data/queries";
import { SegmentedBar, type BarSeries } from "@/components/visual/segmented-bar";
import { CASE_STAGES, caseStage } from "@/lib/cases/lifecycle";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Executive Dashboard" };

/** Case stages in lifecycle order, then the unsuccessful endings; colours follow the stage. */
const CASE_STAGE_SERIES: BarSeries[] = [...CASE_STAGES, { key: "closed", label: "Closed" }].map((stage, i) => ({
  key: stage.key,
  label: stage.label,
  color: SERIES_COLORS[i]!,
}));

const n = (v: number) => v.toLocaleString("en-AU");
type Day = DashboardTrends["series"][number];
type Metric = Exclude<keyof Day, "date">;

const sum = (days: Day[], key: Metric) => days.reduce((s, d) => s + d[key], 0);
const change = (current: number, previous: number) => (previous === 0 ? null : (current - previous) / previous);

export default async function ExecutiveDashboardPage(props: PageProps<"/dashboard">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;

  const raw = Number((await props.searchParams).days);
  const days = (TREND_WINDOWS as readonly number[]).includes(raw) ? raw : 30;
  const client = await createClient();
  // Twice the window, so each figure can be compared with the period before it.
  const [s, trends] = await Promise.all([
    fetchExecutiveSummary(client, org.organisation_id),
    fetchDashboardTrends(client, org.organisation_id, days * 2),
  ]);
  const previous = trends.series.slice(0, trends.series.length - days);
  const current = trends.series.slice(-days);
  const period = `previous ${days} days`;
  const spark = (key: Metric) => current.map((d) => d[key]);
  const kpi = (key: Metric) => ({ value: sum(current, key), change: change(sum(current, key), sum(previous, key)) });

  const discovered = kpi("businesses");
  const flagged = kpi("flagged");
  const sent = kpi("emails_sent");
  const replies = kpi("replies");
  const removals = kpi("removals");
  const invoiced = kpi("invoiced_cents");
  const collected = kpi("collected_cents");
  const cases = kpi("cases_submitted");
  const chartData = current.map((d) => ({ ...d }));
  const caseStages: Record<string, number> = Object.fromEntries(CASE_STAGE_SERIES.map((x) => [x.key, 0]));
  for (const r of trends.cases_by_status) {
    const key = caseStage(r.status) ?? "closed";
    caseStages[key] = (caseStages[key] ?? 0) + r.count;
  }
  const caseTotal = trends.cases_by_status.reduce((sum, r) => sum + r.count, 0);

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["invoice", "review_case", "agreement", "email_message"]} intervalMs={60_000} />
      <PageHeader
        title="Executive Dashboard"
        description="Acquisition, sales, service delivery and finance at a glance. Counts are measured from records; expected revenue is a model estimate and labelled as one."
        meta={
          <>
            {s.is_live ? <StatusBadge tone="ok">Live data</StatusBadge> : null}
            <span className="text-xs text-foreground-lighter">
              Updated <DateTime value={s.as_of} />
            </span>
          </>
        }
        actions={
          <SegmentedLinks
            label="Period"
            value={String(days)}
            options={TREND_WINDOWS.map((d) => ({ value: String(d), label: `${d} days`, href: `/dashboard?days=${d}` }))}
          />
        }
      >
        <StatCardGrid>
          <StatCard
            label="Businesses discovered"
            value={n(discovered.value)}
            icon={RadarIcon}
            tone="brand"
            change={{ value: discovered.change, label: period }}
            chart={<Sparkline values={spark("businesses")} slot={0} />}
            href="/businesses"
          />
          <StatCard
            label="Reviews flagged for a dispute"
            value={n(flagged.value)}
            icon={StarIcon}
            tone="rating"
            change={{ value: flagged.change, label: period }}
            hint={`${n(sum(current, "assessments"))} reviews assessed`}
            href="/reviews/assessments?eligibility=potentially_eligible"
          />
          <StatCard
            label="Emails sent"
            value={n(sent.value)}
            icon={SendIcon}
            tone="info"
            change={{ value: sent.change, label: period }}
            hint={`${n(replies.value)} replies · ${sent.value ? Math.round((replies.value / sent.value) * 100) : 0}% reply rate`}
            chart={<Sparkline values={spark("emails_sent")} slot={0} />}
            href="/email/queue"
          />
          <StatCard
            label="Verified removals"
            value={n(removals.value)}
            icon={TrophyIcon}
            tone="brand"
            change={{ value: removals.change, label: period }}
            hint={`${n(cases.value)} cases submitted`}
            chart={<Sparkline values={spark("removals")} slot={2} />}
            href="/outcomes"
          />
          <StatCard
            label="Invoiced (incl. GST)"
            value={formatAudCents(invoiced.value)}
            icon={ReceiptTextIcon}
            change={{ value: invoiced.change, label: period }}
            href="/invoices"
          />
          <StatCard
            label="Collected"
            value={formatAudCents(collected.value)}
            icon={LandmarkIcon}
            tone="brand"
            change={{ value: collected.change, label: period }}
            chart={<Sparkline values={spark("collected_cents")} slot={2} />}
            href="/payments"
          />
          <StatCard
            label="Receivables outstanding"
            value={formatAudCents(s.receivables_cents)}
            icon={HandCoinsIcon}
            tone={s.receivables_cents > 0 ? "warning" : "default"}
            hint="Issued invoices not yet paid"
            href="/receivables"
          />
          <StatCard
            label="Expected revenue (estimate)"
            value={formatAudMicros(s.expected_revenue_micros)}
            icon={WalletIcon}
            hint="Open opportunities × modelled probabilities"
            href="/opportunities"
          />
        </StatCardGrid>
      </PageHeader>


      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Discovery and review analysis"
          description={`Per day, last ${days} days`}
          legend={[
            { label: "Businesses discovered", color: SERIES_COLORS[0] },
            { label: "Reviews flagged", color: SERIES_COLORS[1] },
          ]}
          table={<SeriesTable days={current} columns={[["businesses", "Discovered"], ["assessments", "Assessed"], ["flagged", "Flagged"]]} />}
        >
          <TrendChart
            data={chartData}
            series={[
              { key: "businesses", label: "Businesses discovered", slot: 0 },
              { key: "flagged", label: "Reviews flagged", slot: 1 },
            ]}
          />
        </ChartCard>
        <ChartCard
          title="Outreach"
          description={`Emails sent and replies received per day, last ${days} days`}
          legend={[
            { label: "Emails sent", color: SERIES_COLORS[0] },
            { label: "Replies", color: SERIES_COLORS[1] },
          ]}
          table={<SeriesTable days={current} columns={[["emails_sent", "Sent"], ["replies", "Replies"]]} />}
        >
          <TrendChart
            kind="bar"
            data={chartData}
            series={[
              { key: "emails_sent", label: "Emails sent", slot: 0 },
              { key: "replies", label: "Replies", slot: 1 },
            ]}
          />
        </ChartCard>
        <ChartCard
          title="Revenue"
          description={`Invoiced and collected per day, incl. GST, last ${days} days`}
          legend={[
            { label: "Invoiced", color: SERIES_COLORS[0] },
            { label: "Collected", color: SERIES_COLORS[2] },
          ]}
          table={
            <SeriesTable
              days={current}
              money
              columns={[
                ["invoiced_cents", "Invoiced"],
                ["collected_cents", "Collected"],
              ]}
            />
          }
        >
          <TrendChart
            kind="bar"
            format="aud_cents"
            data={chartData}
            series={[
              { key: "invoiced_cents", label: "Invoiced", slot: 0 },
              { key: "collected_cents", label: "Collected", slot: 2 },
            ]}
          />
        </ChartCard>
        <ChartCard
          title="Review cases by stage"
          description={`${n(caseTotal)} cases, by where each is in its lifecycle`}
          table={<BreakdownTable rows={trends.cases_by_status.map((r) => ({ label: humanise(r.status), value: r.count }))} />}
        >
          {caseTotal > 0 ? (
            <div className="space-y-4 px-2 py-2">
              <SegmentedBar label="Review cases by stage" series={CASE_STAGE_SERIES} values={caseStages} height="lg" />
              <p className="text-xs text-foreground-lighter">
                The table lists every status. Closed counts cases closed unsuccessful or not eligible.
              </p>
            </div>
          ) : (
            <p className="px-2 py-8 text-center text-sm text-foreground-lighter">No cases yet.</p>
          )}
        </ChartCard>
        <ChartCard
          title="Opportunity pipeline"
          description="Opportunities by stage"
          table={<BreakdownTable rows={trends.opportunities_by_status.map((r) => ({ label: humanise(r.status), value: r.count }))} />}
        >
          <BarList items={trends.opportunities_by_status.map((r) => ({ label: humanise(r.status), value: r.count }))} />
        </ChartCard>
        <ChartCard
          title="Review eligibility"
          description={`Reviews assessed in the last ${days * 2} days, by outcome`}
          table={<BreakdownTable rows={trends.assessments_by_eligibility.map((r) => ({ label: humanise(r.eligibility), value: r.count }))} />}
        >
          <DonutChart
            centerLabel="reviews"
            items={trends.assessments_by_eligibility.map((r) => ({ label: humanise(r.eligibility), value: r.count }))}
          />
        </ChartCard>
      </div>

      <section className="space-y-3">
        <SectionHeading title="Operations" description="Right now and over the last 24 hours" />
        <StatCardGrid className="xl:grid-cols-5">
          <StatCard label="Active negotiations" value={n(s.active_negotiations)} icon={HandshakeIcon} href="/negotiations" />
          <StatCard
            label="Active cases"
            value={n(s.active_cases)}
            icon={CrosshairIcon}
            hint={`${n(s.cases_awaiting_verification)} awaiting verification`}
            href="/cases"
          />
          <StatCard label="Provider requests today" value={n(s.api_requests_today)} icon={ServerCogIcon} href="/providers" />
          <StatCard
            label="Jobs (24 h)"
            value={n(s.jobs_succeeded_24h)}
            icon={ActivityIcon}
            tone={s.jobs_failed_24h > 0 ? "critical" : "default"}
            hint={`${n(s.jobs_failed_24h)} dead-lettered`}
            href="/automation"
          />
          <StatCard
            label="Open exceptions"
            value={n(s.open_exceptions)}
            icon={s.open_exceptions > 0 ? CircleAlertIcon : MessageSquareReplyIcon}
            tone={s.open_exceptions > 0 ? "warning" : "default"}
            href="/exceptions"
          />
        </StatCardGrid>
      </section>
    </>
  );
}

function SeriesTable({ days, columns, money = false }: { days: Day[]; columns: [Metric, string][]; money?: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          {columns.map(([, label]) => (
            <TableHead key={label} className="text-right">
              {label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...days].reverse().map((d) => (
          <TableRow key={d.date}>
            <TableCell>{new Date(`${d.date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}</TableCell>
            {columns.map(([key, label]) => (
              <TableCell key={label} className="text-right tabular-nums">
                {money ? formatAudCents(d[key]) : n(d[key])}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function BreakdownTable({ rows }: { rows: { label: string; value: number }[] }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Count</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{n(r.value)}</TableCell>
            <TableCell className="text-right tabular-nums">{total ? Math.round((r.value / total) * 100) : 0}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
