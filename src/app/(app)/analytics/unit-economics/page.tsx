import {
  BadgeDollarSignIcon,
  CoinsIcon,
  HandshakeIcon,
  LandmarkIcon,
  ReceiptTextIcon,
  UsersRoundIcon,
  WalletIcon,
  WalletMinimalIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AnalyticsToolbar, OptionLinks } from "@/components/analytics/common";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard, DonutChart } from "@/components/common/charts";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchUnitEconomics, type UnitEconomics } from "@/lib/data/queries";
import { formatAudCents, formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Unit Economics" };

const PERIODS = [30, 90, 180, 365] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");
/** Micro-dollars to whole cents for charts (display only; exact figures stay in micro-dollars). */
const microsToCents = (micros: number) => Math.round(micros / 10_000);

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
  const [sp, client] = await Promise.all([props.searchParams, createClient()]);
  const requested = Number(first(sp.days));
  const days = (PERIODS as readonly number[]).includes(requested) ? requested : 90;
  const u = await fetchUnitEconomics(client, org.organisation_id, days);
  const totalMicros = Object.values(u.costs_micros).reduce((s, v) => s + v, 0);
  const acquisitionMicros = (u.costs_micros.acquisition_data ?? 0) + (u.costs_micros.email ?? 0) + (u.costs_micros.ai ?? 0);
  const contributionCents = u.collected_ex_gst_cents - Math.round(totalMicros / 10_000);
  const per = (micros: number, units: number) => (units > 0 ? formatAudMicros(Math.round(micros / units)) : "—");
  const costGroups = Object.entries(u.costs_micros).sort((a, b) => b[1] - a[1]);
  const windowLabel = `Last ${days} days`;

  return (
    <>
      <PageHeader
        title="Unit Economics"
        description="What each step of the business costs and earns over a period. These are period ratios (costs in the window divided by units in the window), not cohort-attributed: a long sales cycle can put a cost and the revenue it produced in different windows."
      />
      <AnalyticsToolbar aside={<SyntheticBadge synthetic={u.is_synthetic} />}>
        <OptionLinks
          label="Window"
          options={PERIODS.map((d) => ({ value: d, label: `${d} days` }))}
          current={days}
          href={(d) => (d === 90 ? "/analytics/unit-economics" : `/analytics/unit-economics?days=${d}`)}
        />
      </AnalyticsToolbar>

      <StatCardGrid>
        <StatCard
          label="Acquisition cost per agreement"
          value={per(acquisitionMicros, u.counts.agreements)}
          icon={HandshakeIcon}
          tone="info"
          hint="Data, email and AI ÷ agreements"
        />
        <StatCard
          label="Revenue per verified removal (ex GST)"
          value={u.counts.verified_cases > 0 ? formatAudCents(Math.round(u.invoiced_ex_gst_cents / u.counts.verified_cases)) : "—"}
          icon={BadgeDollarSignIcon}
          tone="brand"
          hint="Invoiced in the window ÷ removals verified"
        />
        <StatCard
          label="Cost per verified removal"
          value={per(totalMicros, u.counts.verified_cases)}
          icon={CoinsIcon}
          hint="All measured costs"
        />
        <StatCard
          label="Cash contribution"
          value={<span className={contributionCents < 0 ? "text-destructive" : undefined}>{formatAudCents(contributionCents)}</span>}
          icon={WalletIcon}
          tone={contributionCents < 0 ? "critical" : "brand"}
          hint={contributionCents < 0 ? "Loss: collected ex GST − all measured costs" : "Collected ex GST − all measured costs"}
        />
        <StatCard
          label="Invoiced (ex GST)"
          value={formatAudCents(u.invoiced_ex_gst_cents)}
          icon={ReceiptTextIcon}
          hint={windowLabel}
          href={can(org, "invoices.read") ? "/invoices" : undefined}
        />
        <StatCard
          label="Collected (ex GST)"
          value={formatAudCents(u.collected_ex_gst_cents)}
          icon={LandmarkIcon}
          tone="brand"
          hint={windowLabel}
          href={can(org, "payments.read") ? "/payments" : undefined}
        />
        <StatCard
          label="Measured costs"
          value={formatAudMicros(totalMicros)}
          icon={WalletMinimalIcon}
          hint="Provider calls, messages and staff time"
          href={can(org, "costs.read") ? "/expenses" : undefined}
        />
        <StatCard
          label="Paying clients"
          value={n(u.counts.paying_customers)}
          icon={UsersRoundIcon}
          hint={`${n(u.counts.verified_cases)} removals verified`}
          href={can(org, "agreements.read") ? "/clients" : undefined}
        />
      </StatCardGrid>

      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Cost per unit"
          description="All measured costs in the window divided by the units reached in it, AUD"
          table={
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
                    <TableCell className="text-right tabular-nums">{n(u.counts[x.key])}</TableCell>
                    <TableCell className="text-right tabular-nums">{per(totalMicros, u.counts[x.key])}</TableCell>
                    <TableCell className="text-right tabular-nums">{per(acquisitionMicros, u.counts[x.key])}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          }
        >
          <BarList
            format="aud_cents"
            items={UNITS.filter((x) => u.counts[x.key] > 0).map((x) => ({
              label: x.label,
              value: microsToCents(Math.round(totalMicros / u.counts[x.key])),
              hint: `× ${n(u.counts[x.key])}`,
            }))}
            empty="No units reached in this window."
          />
        </ChartCard>

        <ChartCard
          title="Costs by group"
          description="Measured from each provider call, message and recorded staff task, AUD"
          table={
            totalMicros > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Group</TableHead>
                    <TableHead className="text-right">Cost</TableHead>
                    <TableHead className="text-right">Share</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {costGroups.map(([k, v]) => (
                    <TableRow key={k}>
                      <TableCell>{COST_GROUPS[k] ?? k}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatAudMicros(v)}</TableCell>
                      <TableCell className="text-right tabular-nums">{((v / totalMicros) * 100).toFixed(1)}%</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right tabular-nums">{formatAudMicros(totalMicros)}</TableCell>
                    <TableCell />
                  </TableRow>
                </TableFooter>
              </Table>
            ) : undefined
          }
        >
          {totalMicros === 0 ? (
            <EmptyState icon={CoinsIcon} title="No costs recorded" description="No costs were recorded in this window." />
          ) : (
            <DonutChart
              format="aud_cents"
              centerLabel="measured costs"
              items={costGroups.map(([k, v]) => ({ label: COST_GROUPS[k] ?? k, value: microsToCents(v) }))}
            />
          )}
        </ChartCard>
      </div>
    </>
  );
}
