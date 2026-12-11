import type { Metadata } from "next";
import { StatGrid, StatTile } from "@/components/analytics/common";
import { PairedColumnsChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { LiveRefresh } from "@/components/common/live-refresh";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { monthLabel } from "@/lib/analytics/labels";
import { fetchExecutiveSummary, fetchProfitability } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Executive Dashboard" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function ExecutiveDashboardPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const client = await createClient();
  const [s, profit] = await Promise.all([
    fetchExecutiveSummary(client, org.organisation_id),
    fetchProfitability(client, org.organisation_id, 6),
  ]);
  const microsToCents = (m: number) => Math.round(m / 10_000);

  return (
    <>
      <LiveRefresh organisationId={org.organisation_id} entityTypes={["invoice", "review_case", "agreement", "email_message"]} intervalMs={60_000} />
      <PageHeader
        title="Executive Dashboard"
        description="Today and this month across acquisition, sales, service delivery, finance and operations. Counts are measured from records; expected revenue is a model estimate and labelled as one."
      />
      <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-light">
        {s.is_live ? (
          <StatusBadge tone="ok">Live data</StatusBadge>
        ) : (
          <StatusBadge tone="info">Simulation: includes synthetic records</StatusBadge>
        )}
        <span>
          As of <DateTime value={s.as_of} />
        </span>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-foreground">Acquisition</h2>
        <StatGrid>
          <StatTile label="Businesses discovered today" value={n(s.businesses_today)} detail={`${n(s.businesses_month)} this month`} href="/businesses" />
          <StatTile label="Qualified opportunities" value={n(s.qualified_opportunities)} href="/opportunities" />
          <StatTile label="Emails sent today" value={n(s.emails_sent_today)} detail={`${n(s.emails_delivered_today)} delivered · ${n(s.emails_queued)} queued`} href="/email/queue" />
          <StatTile label="Replies today" value={n(s.replies_today)} detail={`${n(s.positive_replies_today)} positive`} href="/inbox" />
        </StatGrid>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-foreground">Sales and service</h2>
        <StatGrid>
          <StatTile label="Active negotiations" value={n(s.active_negotiations)} href="/negotiations" />
          <StatTile label="Agreements this month" value={n(s.agreements_month)} href="/agreements" />
          <StatTile label="Expected revenue (estimate)" value={formatAudMicros(s.expected_revenue_micros)} detail="Open opportunities × modelled probabilities" href="/opportunities" />
          <StatTile label="Active cases" value={n(s.active_cases)} detail={`${n(s.cases_awaiting_verification)} awaiting verification`} href="/cases" />
          <StatTile label="Cases submitted this month" value={n(s.cases_submitted_month)} href="/cases?view=reporting" />
          <StatTile
            label="Verified removals this month"
            value={n(s.cases_verified_month)}
            detail={`${n(s.cases_rejected_month)} rejected by Google`}
            href="/outcomes"
          />
        </StatGrid>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-foreground">Finance</h2>
        <StatGrid>
          <StatTile label="Invoiced this month (ex GST)" value={formatAudCents(s.invoiced_ex_gst_cents_month)} detail={`${n(s.invoices_issued_month)} invoices`} href="/invoices" />
          <StatTile label="Collected this month" value={formatAudCents(s.collected_cents_month)} detail="Matched bank transfers, incl. GST" href="/payments" />
          <StatTile label="Receivables" value={formatAudCents(s.receivables_cents)} href="/receivables" />
          <StatTile label="Costs this month" value={formatAudMicros(s.costs_micros_month)} detail={`${formatAudMicros(s.api_cost_micros_month)} provider APIs`} href="/expenses" />
        </StatGrid>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-foreground">Operations</h2>
        <StatGrid>
          <StatTile label="Provider requests today" value={n(s.api_requests_today)} href="/providers" />
          <StatTile label="Jobs succeeded (24 h)" value={n(s.jobs_succeeded_24h)} href="/automation" />
          <StatTile label="Jobs dead-lettered (24 h)" value={n(s.jobs_failed_24h)} href="/automation" />
          <StatTile label="Open exceptions" value={n(s.open_exceptions)} href="/exceptions" />
        </StatGrid>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Collected cash and costs by month</CardTitle>
          <CardDescription>Both ex GST, in AUD. Details and the monthly table are on the Profitability page.</CardDescription>
        </CardHeader>
        <CardContent>
          <PairedColumnsChart
            caption="Collected ex GST and recorded operational costs, last six months"
            series={["Collected ex GST", "Costs"]}
            format="aud_cents"
            rows={profit.months.map((m) => ({ label: monthLabel(m.month), values: [m.collected_ex_gst_cents, microsToCents(m.costs_micros)] }))}
          />
        </CardContent>
      </Card>
    </>
  );
}
