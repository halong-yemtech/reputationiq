import { BadgeDollarSignIcon, HandshakeIcon, MailIcon, UserPlusIcon, UsersRoundIcon } from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise } from "@/components/common/status-badge";
import { BreakdownTable } from "@/components/commercial/breakdown-table";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchSalesPipeline } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Sales Pipeline" };

const NEGOTIATION_ORDER = ["active", "quote_sent", "counter_offer", "escalated", "expired", "accepted", "declined"];
const AGREEMENT_ORDER = ["draft", "sent", "accepted", "active", "completed", "expired", "declined", "terminated"];
const OPEN_NEGOTIATIONS = ["active", "quote_sent", "counter_offer", "escalated", "expired"];

const n = (v: number) => v.toLocaleString("en-AU");

export default async function PipelinePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const p = await fetchSalesPipeline(await createClient(), org.organisation_id);
  const openNegotiations = OPEN_NEGOTIATIONS.reduce((s, k) => s + (p.negotiations[k] ?? 0), 0);
  const negotiationItems = NEGOTIATION_ORDER.map((k) => ({ label: humanise(k), value: p.negotiations[k] ?? 0 }));
  const agreementItems = AGREEMENT_ORDER.map((k) => ({ label: humanise(k), value: p.agreements[k] ?? 0 }));
  const totalNegotiations = negotiationItems.reduce((s, i) => s + i.value, 0);
  const totalAgreements = agreementItems.reduce((s, i) => s + i.value, 0);

  return (
    <>
      <PageHeader
        title="Sales Pipeline"
        description="From qualified lead to client. Counts are live; open quote value is the sum of current quotes including GST, an estimate since customers pay only for verified removals."
      >
        <StatCardGrid className="xl:grid-cols-5">
          <StatCard label="Qualified leads" value={n(p.qualified_leads)} icon={UserPlusIcon} tone="brand" href="/leads" />
          <StatCard label="In an email sequence" value={n(p.in_sequence)} icon={MailIcon} tone="info" href="/email/campaigns" />
          <StatCard
            label="Open negotiations"
            value={n(openNegotiations)}
            icon={HandshakeIcon}
            tone={(p.negotiations.escalated ?? 0) > 0 ? "warning" : "default"}
            hint={`${n(p.negotiations.escalated ?? 0)} escalated`}
            href="/negotiations"
          />
          <StatCard
            label="Open quote value"
            value={formatAud(p.open_quote_value_cents)}
            icon={BadgeDollarSignIcon}
            hint="Estimate, incl. GST"
            href="/quotations?status=sent"
          />
          <StatCard label="Clients" value={n(p.clients)} icon={UsersRoundIcon} tone="brand" href="/clients" />
        </StatCardGrid>
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Negotiations by status"
          description={`${n(totalNegotiations)} negotiations, open stages first`}
          table={<BreakdownTable rows={negotiationItems} />}
        >
          <BarList items={negotiationItems} slot={0} empty="No negotiations yet." />
        </ChartCard>
        <ChartCard
          title="Agreements by status"
          description={`${n(totalAgreements)} agreements, from draft to completed`}
          table={<BreakdownTable rows={agreementItems} />}
        >
          <BarList items={agreementItems} slot={0} empty="No agreements yet." />
        </ChartCard>
      </div>
    </>
  );
}
