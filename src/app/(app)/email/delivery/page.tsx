import { AtSignIcon, MailCheckIcon, MailXIcon, MegaphoneIcon, MessageSquareWarningIcon, SendIcon, SettingsIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { BreakdownTable } from "@/components/commercial/breakdown-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchDeliveryStats } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { wilsonInterval } from "@/lib/statistics/beta";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Delivery Monitoring" };

const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const n = (v: number) => v.toLocaleString("en-AU");

/** "4.0% (1.2–12%) of 50": a rate always with its interval and denominator. */
function rate(successes: number, trials: number): string {
  if (trials === 0) return "no data";
  const i = wilsonInterval(successes, trials);
  return i ? `${pct(successes / trials)} (${pct(i.low)}–${pct(i.high)}) of ${trials}` : "no data";
}

/** Just the share, for a stat card (its hint carries the interval). */
const share = (successes: number, trials: number) => (trials === 0 ? "—" : pct(successes / trials));

export default async function DeliveryPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const stats = await fetchDeliveryStats(await createClient(), org.organisation_id, 30);

  const totals = stats.by_identity.reduce(
    (t, r) => ({
      sent: t.sent + r.sent,
      delivered: t.delivered + r.delivered,
      bounced: t.bounced + r.bounced_hard,
      complained: t.complained + r.complained,
    }),
    { sent: 0, delivered: 0, bounced: 0, complained: 0 },
  );
  const byIdentity = stats.by_identity.map((r) => ({ label: r.label, value: r.sent })).sort((a, b) => b.value - a.value);
  const byCampaign = stats.by_campaign.map((r) => ({ label: r.name, value: r.sent })).sort((a, b) => b.value - a.value);

  // Rates sort and analyse as fractions; the cells keep the interval and denominator.
  const fraction = (successes: number, trials: number) => (trials > 0 ? successes / trials : null);
  const identityStatuses = [...new Set(stats.by_identity.map((r) => r.status))].sort();
  const identityRows: DataRow[] = stats.by_identity.map((r) => ({
    id: r.identity_id,
    search: `${r.label} ${humanise(r.status)}`,
    facets: { status: r.status },
    sort: {
      identity: r.label,
      status: r.status,
      sent: r.sent,
      delivered: fraction(r.delivered, r.sent),
      bounced: fraction(r.bounced_hard, r.sent),
      complained: fraction(r.complained, r.sent),
      delivered_n: r.delivered,
      bounced_n: r.bounced_hard,
      soft_n: r.bounced_soft,
      complained_n: r.complained,
      opened: r.track_opens ? fraction(r.opened, r.sent) : null,
      clicked: r.track_clicks ? fraction(r.clicked, r.sent) : null,
    },
    export: { status: humanise(r.status) },
    cells: {
      identity: (
        <div>
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{r.label}</span>
          </div>
          <StatusBadge tone={toneForStatus(r.status)} className="mt-1">
            {humanise(r.status)}
          </StatusBadge>
        </div>
      ),
      status: <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>,
      sent: <span className="tabular-nums">{n(r.sent)}</span>,
      delivered: <span className="text-xs tabular-nums">{rate(r.delivered, r.sent)}</span>,
      bounced: <span className="text-xs tabular-nums">{rate(r.bounced_hard, r.sent)}</span>,
      complained: <span className="text-xs tabular-nums">{rate(r.complained, r.sent)}</span>,
      delivered_n: <span className="tabular-nums">{n(r.delivered)}</span>,
      bounced_n: <span className="tabular-nums">{n(r.bounced_hard)}</span>,
      soft_n: <span className="tabular-nums">{n(r.bounced_soft)}</span>,
      complained_n: <span className="tabular-nums">{n(r.complained)}</span>,
      opened: r.track_opens ? (
        <span className="text-xs tabular-nums">{rate(r.opened, r.sent)}</span>
      ) : (
        <span className="text-xs text-foreground-lighter">Not tracked</span>
      ),
      clicked: r.track_clicks ? (
        <span className="text-xs tabular-nums">{rate(r.clicked, r.sent)}</span>
      ) : (
        <span className="text-xs text-foreground-lighter">Not tracked</span>
      ),
    },
  }));

  const campaignStatuses = [...new Set(stats.by_campaign.map((r) => r.status))].sort();
  const campaignRows: DataRow[] = stats.by_campaign.map((r) => ({
    id: r.campaign_id,
    search: `${r.name} ${humanise(r.status)}`,
    facets: { status: r.status },
    sort: {
      campaign: r.name,
      status: r.status,
      businesses: r.enrolled,
      active: r.active,
      sent: r.sent,
      delivered: fraction(r.delivered, r.sent),
      replied: fraction(r.replied, r.enrolled),
      unsubscribed: r.unsubscribed,
      blocked: r.blocked,
      spent: r.spent_micros,
      budget: r.budget_micros,
      opened: r.opened,
      clicked: r.clicked,
    },
    export: { status: humanise(r.status) },
    cells: {
      campaign: (
        <div>
          <Link href={`/email/campaigns/${r.campaign_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
            {r.name}
          </Link>
          <div className="mt-1 flex flex-wrap gap-1">
            <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
            {r.test_mode ? <StatusBadge tone="info">Test inbox only</StatusBadge> : null}
          </div>
        </div>
      ),
      status: <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>,
      businesses: (
        <div className="tabular-nums">
          {n(r.enrolled)}
          <div className="text-xs text-foreground-lighter">{n(r.active)} active</div>
        </div>
      ),
      active: <span className="tabular-nums">{n(r.active)}</span>,
      sent: <span className="tabular-nums">{n(r.sent)}</span>,
      delivered: <span className="text-xs tabular-nums">{rate(r.delivered, r.sent)}</span>,
      replied: <span className="text-xs tabular-nums">{rate(r.replied, r.enrolled)}</span>,
      unsubscribed: <span className="tabular-nums">{n(r.unsubscribed)}</span>,
      opened: <span className="tabular-nums">{n(r.opened)}</span>,
      clicked: <span className="tabular-nums">{n(r.clicked)}</span>,
      blocked: <span className={r.blocked > 0 ? "text-warning tabular-nums" : "tabular-nums"}>{n(r.blocked)}</span>,
      spent: (
        <span className="text-xs tabular-nums">
          {formatAudMicros(r.spent_micros)} / {formatAudMicros(r.budget_micros)}
        </span>
      ),
      budget: <span className="text-xs tabular-nums">{formatAudMicros(r.budget_micros)}</span>,
    },
  }));

  return (
    <>
      <PageHeader
        title="Delivery Monitoring"
        description={`Campaign email over the last ${stats.days} days. Rates show a 95% interval and the number of emails behind them. A suspended identity stops sending; traffic is never moved to another domain to get around a problem.`}
        meta={<Badge variant="outline">Last {stats.days} days</Badge>}
        actions={
          <Button variant="outline" asChild>
            <Link href="/admin/email">
              <SettingsIcon /> Email Settings
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Emails sent" value={n(totals.sent)} icon={SendIcon} tone="brand" hint={`Across ${n(stats.by_identity.length)} sending identities`} href="/email/queue?status=sent" />
          <StatCard label="Delivered" value={share(totals.delivered, totals.sent)} icon={MailCheckIcon} tone="info" hint={rate(totals.delivered, totals.sent)} />
          <StatCard
            label="Hard bounces"
            value={share(totals.bounced, totals.sent)}
            icon={MailXIcon}
            tone={totals.bounced > 0 ? "warning" : "default"}
            hint={rate(totals.bounced, totals.sent)}
            href="/email/queue?status=bounced"
          />
          <StatCard
            label="Complaints"
            value={share(totals.complained, totals.sent)}
            icon={MessageSquareWarningIcon}
            tone={totals.complained > 0 ? "critical" : "default"}
            hint={rate(totals.complained, totals.sent)}
            href="/email/queue?status=complained"
          />
        </StatCardGrid>
      </PageHeader>

      {totals.sent > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard
            title="Emails sent by identity"
            description={`Last ${stats.days} days`}
            table={<BreakdownTable label="Identity" valueHeader="Sent" rows={byIdentity} />}
          >
            <BarList items={byIdentity} empty="Nothing sent yet." />
          </ChartCard>
          <ChartCard
            title="Emails sent by campaign"
            description={`Last ${stats.days} days`}
            table={<BreakdownTable label="Campaign" valueHeader="Sent" rows={byCampaign} />}
          >
            <BarList items={byCampaign} empty="Nothing sent yet." />
          </ChartCard>
        </div>
      ) : null}

      <section className="space-y-3">
        <SectionHeading
          title="Sending identities"
          description={
            <>
              Manage identities in{" "}
              <Link href="/admin/email" className="text-brand-link hover:underline">
                Email Settings
              </Link>
              .
            </>
          }
        />
        <DataTable
          noun="identities"
          searchPlaceholder="Identity"
          columns={[
            { key: "identity", header: "Identity", sortable: true },
            { key: "status", header: "Status", hidden: true },
            { key: "sent", header: "Sent", align: "right", format: "count", summary: "sum" },
            { key: "delivered", header: "Delivered", format: "percent" },
            { key: "bounced", header: "Hard bounces", format: "percent" },
            { key: "complained", header: "Complaints", format: "percent" },
            { key: "delivered_n", header: "Delivered (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "bounced_n", header: "Hard bounces (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "soft_n", header: "Soft bounces (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "complained_n", header: "Complaints (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "opened", header: "Opened", format: "percent", hideBelow: "lg" },
            { key: "clicked", header: "Clicked", format: "percent", hideBelow: "lg" },
          ]}
          facets={
            identityStatuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: identityStatuses.map((v) => ({ value: v, label: humanise(v) })) }]
              : []
          }
          rows={identityRows}
          defaultSort={{ key: "sent", dir: "desc" }}
          empty={
            <EmptyState
              icon={AtSignIcon}
              title="No sending identities"
              description="Add and approve a sending identity before any campaign can send."
              action={
                <Button variant="outline" asChild>
                  <Link href="/admin/email">Go to Email Settings</Link>
                </Button>
              }
            />
          }
        />
      </section>

      <section className="space-y-3">
        <SectionHeading title="Campaigns" description="Replies and unsubscribes count businesses whose sequence stopped for that reason." />
        <DataTable
          noun="campaigns"
          searchPlaceholder="Campaign name"
          columns={[
            { key: "campaign", header: "Campaign", sortable: true },
            { key: "status", header: "Status", hidden: true },
            { key: "businesses", header: "Businesses", align: "right", format: "count", summary: "sum" },
            { key: "active", header: "Active", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "sent", header: "Sent", align: "right", format: "count", summary: "sum" },
            { key: "delivered", header: "Delivered", format: "percent" },
            { key: "replied", header: "Replied", format: "percent" },
            { key: "unsubscribed", header: "Unsubscribed", align: "right", format: "count", summary: "sum" },
            { key: "opened", header: "Opened (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "clicked", header: "Clicked (emails)", align: "right", format: "count", summary: "sum", hidden: true },
            { key: "blocked", header: "Blocked", align: "right", format: "count", summary: "sum" },
            { key: "spent", header: "Spent", align: "right", format: "aud_micros", summary: "sum" },
            { key: "budget", header: "Budget", align: "right", format: "aud_micros", summary: "sum", hidden: true },
          ]}
          facets={
            campaignStatuses.length > 1
              ? [{ key: "status", label: "Status", allLabel: "Any status", options: campaignStatuses.map((v) => ({ value: v, label: humanise(v) })) }]
              : []
          }
          rows={campaignRows}
          defaultSort={{ key: "sent", dir: "desc" }}
          empty={
            <EmptyState
              icon={MegaphoneIcon}
              title="No campaigns"
              description="Delivery figures appear here once a campaign has sent email."
              action={
                <Button variant="outline" asChild>
                  <Link href="/email/campaigns">Go to Campaigns</Link>
                </Button>
              }
            />
          }
        />
      </section>
    </>
  );
}
