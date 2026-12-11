import type { Metadata } from "next";
import { OptionLinks, StatGrid, StatTile } from "@/components/analytics/common";
import { PairedColumnsChart } from "@/components/analytics/charts";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { monthLabel } from "@/lib/analytics/labels";
import { fetchProfitability } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Profitability" };

const PERIODS = [6, 12, 24] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** Micro-dollars to cents, rounded half up: costs and revenue compared in one unit. */
const microsToCents = (m: number) => Math.round(m / 10_000);

export default async function ProfitabilityPage(props: PageProps<"/profitability">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const requested = Number(first((await props.searchParams).months));
  const months = (PERIODS as readonly number[]).includes(requested) ? requested : 12;
  const p = await fetchProfitability(await createClient(), org.organisation_id, months);
  const total = p.months.reduce(
    (t, m) => ({
      invoiced: t.invoiced + m.invoiced_ex_gst_cents,
      collected: t.collected + m.collected_ex_gst_cents,
      gst: t.gst + m.gst_cents,
      costs: t.costs + m.costs_micros,
    }),
    { invoiced: 0, collected: 0, gst: 0, costs: 0 },
  );
  const contribution = total.collected - microsToCents(total.costs);

  return (
    <>
      <PageHeader
        title="Profitability"
        description="Revenue is recognised ex GST when invoiced; cash when a bank transfer is matched. Costs are the operational costs the system measured (provider calls, AI, email and recorded staff time). GST collected is a liability, not income."
      />
      <OptionLinks
        label="Period"
        options={PERIODS.map((m) => ({ value: m, label: `${m} months` }))}
        current={months}
        href={(m) => (m === 12 ? "/profitability" : `/profitability?months=${m}`)}
      />
      <StatGrid>
        <StatTile label="Invoiced (ex GST)" value={formatAudCents(total.invoiced)} detail={`GST ${formatAudCents(total.gst)}`} />
        <StatTile label="Collected (ex GST)" value={formatAudCents(total.collected)} />
        <StatTile label="Measured costs" value={formatAudMicros(total.costs)} />
        <StatTile
          label="Cash contribution"
          value={<span className={cn(contribution < 0 && "text-destructive")}>{formatAudCents(contribution)}</span>}
          detail="Collected ex GST − measured costs"
        />
      </StatGrid>
      <Card>
        <CardHeader>
          <CardTitle>Collected cash and costs by month</CardTitle>
          <CardDescription>Ex GST, AUD. Months without activity show zero.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <PairedColumnsChart
            caption={`Collected ex GST and measured costs, last ${months} months`}
            series={["Collected ex GST", "Costs"]}
            format="aud_cents"
            rows={p.months.map((m) => ({ label: monthLabel(m.month), values: [m.collected_ex_gst_cents, microsToCents(m.costs_micros)] }))}
          />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead className="text-right">Invoiced ex GST</TableHead>
                <TableHead className="text-right">GST</TableHead>
                <TableHead className="text-right">Collected ex GST</TableHead>
                <TableHead className="text-right">Acquisition</TableHead>
                <TableHead className="text-right">AI</TableHead>
                <TableHead className="text-right">Staff time</TableHead>
                <TableHead className="text-right">All costs</TableHead>
                <TableHead className="text-right">Contribution</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...p.months].reverse().map((m) => {
                const c = m.collected_ex_gst_cents - microsToCents(m.costs_micros);
                return (
                  <TableRow key={m.month}>
                    <TableCell>{monthLabel(m.month)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(m.invoiced_ex_gst_cents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(m.gst_cents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudCents(m.collected_ex_gst_cents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(m.acquisition_micros)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(m.ai_micros)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(m.labour_micros)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(m.costs_micros)}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", c < 0 && "text-destructive")}>{formatAudCents(c)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
