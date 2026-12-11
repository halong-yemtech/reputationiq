import type { Metadata } from "next";
import { OptionLinks, StatGrid, StatTile } from "@/components/analytics/common";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchUnitEconomics, type UnitEconomics } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Unit Economics" };

const PERIODS = [30, 90, 180, 365] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const COST_GROUPS: Record<string, string> = {
  acquisition_data: "Business, review and contact data",
  email: "Outbound email",
  ai: "AI classification and drafting",
  service_delivery: "Monitoring and staff time on cases",
  collection: "Payment processing",
  other: "Other",
};

const UNITS: { key: keyof UnitEconomics["counts"]; label: string }[] = [
  { key: "discovered", label: "Business discovered" },
  { key: "qualified", label: "Qualified opportunity" },
  { key: "delivered_emails", label: "Delivered first email" },
  { key: "replies", label: "Reply" },
  { key: "positive_replies", label: "Positive reply" },
  { key: "agreements", label: "Agreement" },
  { key: "submitted_cases", label: "Submitted case" },
  { key: "verified_cases", label: "Verified removal" },
  { key: "paying_customers", label: "Paying client" },
];

export default async function UnitEconomicsPage(props: PageProps<"/analytics/unit-economics">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "analytics.read")) return <AccessDenied permission="analytics.read" />;
  const requested = Number(first((await props.searchParams).days));
  const days = (PERIODS as readonly number[]).includes(requested) ? requested : 90;
  const u = await fetchUnitEconomics(await createClient(), org.organisation_id, days);
  const totalMicros = Object.values(u.costs_micros).reduce((s, v) => s + v, 0);
  const acquisitionMicros = (u.costs_micros.acquisition_data ?? 0) + (u.costs_micros.email ?? 0) + (u.costs_micros.ai ?? 0);
  const contributionCents = u.collected_ex_gst_cents - Math.round(totalMicros / 10_000);
  const per = (micros: number, units: number) => (units > 0 ? formatAudMicros(Math.round(micros / units)) : "—");

  return (
    <>
      <PageHeader
        title="Unit Economics"
        description="What each step of the business costs and earns over a period. These are period ratios (costs in the window divided by units in the window), not cohort-attributed: a long sales cycle can put a cost and the revenue it produced in different windows."
      />
      <div className="flex flex-wrap items-center gap-4">
        <OptionLinks
          label="Window"
          options={PERIODS.map((d) => ({ value: d, label: `${d} days` }))}
          current={days}
          href={(d) => (d === 90 ? "/analytics/unit-economics" : `/analytics/unit-economics?days=${d}`)}
        />
        <SyntheticBadge synthetic={u.is_synthetic} />
      </div>
      <StatGrid>
        <StatTile label="Acquisition cost per agreement" value={per(acquisitionMicros, u.counts.agreements)} detail="Data, email and AI ÷ agreements" />
        <StatTile
          label="Revenue per verified removal (ex GST)"
          value={u.counts.verified_cases > 0 ? formatAudCents(Math.round(u.invoiced_ex_gst_cents / u.counts.verified_cases)) : "—"}
          detail="Invoiced in the window ÷ removals verified"
        />
        <StatTile label="Cost per verified removal" value={per(totalMicros, u.counts.verified_cases)} detail="All measured costs" />
        <StatTile
          label="Cash contribution"
          value={<span className={cn(contributionCents < 0 && "text-destructive")}>{formatAudCents(contributionCents)}</span>}
          detail="Collected ex GST − all measured costs"
        />
      </StatGrid>
      <Card>
        <CardHeader>
          <CardTitle>Cost per unit</CardTitle>
          <CardDescription>All measured costs in the window divided by the units reached in it.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead className="text-right">All costs per unit</TableHead>
                <TableHead className="text-right">Acquisition costs per unit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {UNITS.map((x) => (
                <TableRow key={x.key}>
                  <TableCell>{x.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{u.counts[x.key].toLocaleString("en-AU")}</TableCell>
                  <TableCell className="text-right tabular-nums">{per(totalMicros, u.counts[x.key])}</TableCell>
                  <TableCell className="text-right tabular-nums">{per(acquisitionMicros, u.counts[x.key])}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Costs by group</CardTitle>
          <CardDescription>Measured from each provider call, message and recorded staff task, in AUD.</CardDescription>
        </CardHeader>
        <CardContent>
          {totalMicros === 0 ? (
            <p className="text-sm text-foreground-light">No costs recorded in this window.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Group</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Share</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {Object.entries(u.costs_micros)
                  .sort((a, b) => b[1] - a[1])
                  .map(([k, v]) => (
                    <TableRow key={k}>
                      <TableCell>{COST_GROUPS[k] ?? k}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(v)}</TableCell>
                      <TableCell className="text-right tabular-nums">{((v / totalMicros) * 100).toFixed(1)}%</TableCell>
                    </TableRow>
                  ))}
                <TableRow>
                  <TableCell className="font-medium">Total</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatAudMicros(totalMicros)}</TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
