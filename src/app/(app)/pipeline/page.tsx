import { ArrowRightIcon, FileSignatureIcon, HandshakeIcon, MailIcon, UserPlusIcon, UsersRoundIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { ChartCard } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { BreakdownTable } from "@/components/commercial/breakdown-table";
import { Button } from "@/components/ui/button";
import { Board, type BoardColumn } from "@/components/visual/board";
import { SegmentedBar, type BarSeries } from "@/components/visual/segmented-bar";
import { StageFlow } from "@/components/visual/stage-flow";
import { formatAud } from "@/lib/commercial/pricing";
import { SERIES_COLORS } from "@/lib/chart-colors";
import { fetchNegotiations, fetchSalesPipeline, type NegotiationListRow } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Sales Pipeline" };

/** Open negotiation stages, left to right; escalated and expired need a person. */
const BOARD: { status: NegotiationListRow["status"]; title: string; description: string; tone?: "warning" | "neutral" | "info" }[] = [
  { status: "active", title: "In conversation", description: "Talking, no quote yet", tone: "info" },
  { status: "quote_sent", title: "Quote sent", description: "Waiting for the customer" },
  { status: "counter_offer", title: "Counter offer", description: "Customer proposed other terms", tone: "info" },
  { status: "escalated", title: "Escalated", description: "Needs a person", tone: "warning" },
  { status: "expired", title: "Expired", description: "Quote lapsed; follow up or close" },
];
const CARDS_PER_COLUMN = 6;

/** Agreement statuses folded into four readable groups, in lifecycle order. */
const AGREEMENT_GROUPS: { key: string; label: string; statuses: string[] }[] = [
  { key: "pending", label: "Drafted or sent", statuses: ["draft", "sent"] },
  { key: "signed", label: "Signed and active", statuses: ["accepted", "active"] },
  { key: "completed", label: "Completed", statuses: ["completed"] },
  { key: "ended", label: "Ended unsigned or early", statuses: ["expired", "declined", "terminated"] },
];
const OUTCOMES: { key: string; label: string }[] = [
  { key: "accepted", label: "Accepted" },
  { key: "declined", label: "Declined" },
];

const n = (v: number) => v.toLocaleString("en-AU");
const series = (items: readonly { key: string; label: string }[]): BarSeries[] =>
  items.map((item, i) => ({ key: item.key, label: item.label, color: SERIES_COLORS[i]! }));

export default async function PipelinePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const client = await createClient();
  const [p, open] = await Promise.all([
    fetchSalesPipeline(client, org.organisation_id),
    fetchNegotiations(client, org.organisation_id, "open"),
  ]);

  const openNegotiations = BOARD.reduce((s, c) => s + (p.negotiations[c.status] ?? 0), 0);
  const agreed = (p.agreements.accepted ?? 0) + (p.agreements.active ?? 0);
  const agreementValues = Object.fromEntries(
    AGREEMENT_GROUPS.map((g) => [g.key, g.statuses.reduce((s, k) => s + (p.agreements[k] ?? 0), 0)]),
  );
  const outcomeValues = Object.fromEntries(OUTCOMES.map((o) => [o.key, p.negotiations[o.key] ?? 0]));
  const totalAgreements = Object.values(agreementValues).reduce((s, v) => s + v, 0);
  const totalOutcomes = Object.values(outcomeValues).reduce((s, v) => s + v, 0);

  const columns: BoardColumn[] = BOARD.map((col) => {
    const rows = open.filter((r) => r.status === col.status);
    const quoted = rows.reduce((s, r) => s + (r.latest_quote_total_cents ?? 0), 0);
    return {
      key: col.status,
      title: col.title,
      description: col.description,
      tone: col.tone,
      // The list is capped, so the column count comes from the totals.
      count: Math.max(p.negotiations[col.status] ?? 0, rows.length),
      total: quoted > 0 ? formatAud(quoted) : undefined,
      moreHref: col.status === "escalated" ? "/negotiations?view=escalated" : "/negotiations",
      cards: rows.slice(0, CARDS_PER_COLUMN).map((r) => ({
        id: r.id,
        href: `/negotiations/${r.id}`,
        title: r.business.display_name,
        label: `${r.business.display_name}, ${humanise(r.status)}`,
        subtitle: [r.business.suburb, r.business.state].filter(Boolean).join(" ") || undefined,
        aside: r.latest_quote_total_cents !== null ? formatAud(r.latest_quote_total_cents) : undefined,
        meta:
          r.pending_drafts > 0 || r.escalation_reason || r.is_synthetic ? (
            <>
              {r.pending_drafts > 0 ? (
                <StatusBadge tone="warning">
                  {r.pending_drafts} {r.pending_drafts === 1 ? "draft" : "drafts"} to approve
                </StatusBadge>
              ) : null}
              {r.escalation_reason ? <StatusBadge tone="critical">{humanise(r.escalation_reason)}</StatusBadge> : null}
              {r.is_synthetic ? <StatusBadge tone="neutral">Simulated</StatusBadge> : null}
            </>
          ) : undefined,
        footer: (
          <>
            Updated <DateTime value={r.updated_at} />
          </>
        ),
      })),
    };
  });

  return (
    <>
      <PageHeader
        title="Sales Pipeline"
        description="From qualified lead to client. Each stage shows how many are there now; the figure between two stages compares their counts, not a tracked conversion rate."
      >
        <StageFlow
          label="Pipeline stages"
          stages={[
            { key: "leads", label: "Qualified leads", value: p.qualified_leads, icon: UserPlusIcon, href: "/leads" },
            { key: "sequence", label: "In an email sequence", value: p.in_sequence, icon: MailIcon, href: "/email/campaigns" },
            {
              key: "negotiating",
              label: "Negotiating",
              value: openNegotiations,
              icon: HandshakeIcon,
              href: "/negotiations",
              hint: p.open_quote_value_cents > 0 ? `${formatAud(p.open_quote_value_cents)} quoted, incl. GST (estimate)` : "No quotes out",
            },
            { key: "agreed", label: "Signed agreements", value: agreed, icon: FileSignatureIcon, href: "/agreements" },
            { key: "clients", label: "Active clients", value: p.clients, icon: UsersRoundIcon, href: "/clients" },
          ]}
        />
      </PageHeader>

      <SectionHeading
        title="Open negotiations"
        description={`${n(openNegotiations)} open, by stage. Each card opens the negotiation; replies, quotes and closing are done there.`}
        actions={
          <Button variant="outline" size="sm" asChild>
            <Link href="/negotiations">
              All negotiations <ArrowRightIcon />
            </Link>
          </Button>
        }
      />
      <Board label="Open negotiations by stage" columns={columns} />

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Agreements"
          description={`${n(totalAgreements)} agreements by where they stand`}
          table={<BreakdownTable rows={AGREEMENT_GROUPS.map((g) => ({ label: g.label, value: agreementValues[g.key] ?? 0 }))} />}
        >
          {totalAgreements > 0 ? (
            <SegmentedBar label="Agreements" series={series(AGREEMENT_GROUPS)} values={agreementValues} height="lg" className="px-2 py-3" />
          ) : (
            <p className="px-2 py-8 text-center text-sm text-foreground-lighter">No agreements yet.</p>
          )}
        </ChartCard>
        <ChartCard
          title="Closed negotiations"
          description={`${n(totalOutcomes)} negotiations that ended, by outcome`}
          table={<BreakdownTable rows={OUTCOMES.map((o) => ({ label: o.label, value: outcomeValues[o.key] ?? 0 }))} label="Outcome" />}
        >
          {totalOutcomes > 0 ? (
            <SegmentedBar label="Closed negotiations" series={series(OUTCOMES)} values={outcomeValues} height="lg" className="px-2 py-3" />
          ) : (
            <p className="px-2 py-8 text-center text-sm text-foreground-lighter">No negotiation has ended yet.</p>
          )}
        </ChartCard>
      </div>
    </>
  );
}
