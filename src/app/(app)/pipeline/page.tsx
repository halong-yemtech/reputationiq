import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { humanise } from "@/components/common/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchSalesPipeline } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Sales Pipeline" };

const NEGOTIATION_ORDER = ["active", "quote_sent", "counter_offer", "escalated", "expired", "accepted", "declined"];
const AGREEMENT_ORDER = ["draft", "sent", "accepted", "active", "completed", "expired", "declined", "terminated"];

function Stage({ label, value, href, hint }: { label: string; value: string | number; href?: string; hint?: string }) {
  const body = (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint ? <CardContent className="text-xs text-foreground-lighter">{hint}</CardContent> : null}
    </Card>
  );
  return href ? (
    <Link href={href} className="block hover:opacity-90">
      {body}
    </Link>
  ) : (
    body
  );
}

export default async function PipelinePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const p = await fetchSalesPipeline(await createClient(), org.organisation_id);
  const openNegotiations = ["active", "quote_sent", "counter_offer", "escalated", "expired"].reduce((s, k) => s + (p.negotiations[k] ?? 0), 0);

  return (
    <>
      <PageHeader
        title="Sales Pipeline"
        description="From qualified lead to client. Counts are live; open quote value is the sum of current quotes including GST, an estimate since customers pay only for verified removals."
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Stage label="Qualified leads" value={p.qualified_leads} href="/leads" />
        <Stage label="In an email sequence" value={p.in_sequence} href="/email/campaigns" />
        <Stage label="Open negotiations" value={openNegotiations} href="/negotiations" />
        <Stage label="Open quote value" value={formatAud(p.open_quote_value_cents)} href="/quotations?status=sent" hint="Estimate, incl. GST" />
        <Stage label="Clients" value={p.clients} href="/clients" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Negotiations by status</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {NEGOTIATION_ORDER.map((k) => (
              <div key={k} className="flex justify-between">
                <span>{humanise(k)}</span>
                <span className="tabular-nums">{p.negotiations[k] ?? 0}</span>
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Agreements by status</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {AGREEMENT_ORDER.map((k) => (
              <div key={k} className="flex justify-between">
                <span>{humanise(k)}</span>
                <span className="tabular-nums">{p.agreements[k] ?? 0}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
