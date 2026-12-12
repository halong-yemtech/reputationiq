import { Building2Icon, CalendarClockIcon, Grid3x3Icon, LayersIcon, RadarIcon, RefreshCwIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCoverage } from "@/lib/data/queries";
import { coverageIndex, grandTotal, sweptShare, totalsBy, type CoverageTotals } from "@/lib/discovery/coverage";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Geographic Coverage" };

const n = (v: number) => v.toLocaleString("en-AU");

function TotalsTable({ rows, label }: { rows: { label: string; totals: CoverageTotals | undefined; of: number }[]; label: string }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          <TableHead className="text-right">Active businesses</TableHead>
          <TableHead className="text-right">Segments swept</TableHead>
          <TableHead className="text-right">Sweeps</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{n(r.totals?.businesses ?? 0)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {r.totals?.segmentsSwept ?? 0} of {r.of}
            </TableCell>
            <TableCell className="text-right tabular-nums">{n(r.totals?.sweeps ?? 0)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default async function CoveragePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const coverage = await fetchCoverage(await createClient(), org.organisation_id);
  const index = coverageIndex(coverage.cells);
  const byState = totalsBy(coverage.cells, "state");
  const byIndustry = totalsBy(coverage.cells, "industry_key");
  const total = grandTotal(coverage.cells);
  const share = sweptShare(coverage.cells);

  const stateRows = AU_STATES.map((s) => ({ label: s.name, totals: byState.get(s.code), of: INDUSTRIES.length }));
  const industryRows = INDUSTRIES.map((i) => ({ label: i.name, totals: byIndustry.get(i.key), of: AU_STATES.length }));
  const stateBars = stateRows
    .map((r) => ({ label: r.label, value: r.totals?.businesses ?? 0, hint: `${r.totals?.segmentsSwept ?? 0}/${r.of} swept` }))
    .sort((a, b) => b.value - a.value);
  const industryBars = industryRows
    .map((r) => ({ label: r.label, value: r.totals?.businesses ?? 0 }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  // Shading only reinforces the number in each cell.
  const maxCell = Math.max(1, ...coverage.cells.map((c) => c.businesses + c.synthetic_businesses));
  const shade = (count: number, swept: boolean) => {
    if (!swept) return "";
    const level = count / maxCell;
    return level > 0.66 ? "bg-brand/20" : level > 0.33 ? "bg-brand/12" : "bg-brand/5";
  };

  return (
    <>
      <PageHeader
        title="Geographic Coverage"
        description="Active businesses by state and industry, and how often each segment has been swept. A segment that has never been swept shows “not swept”, not zero businesses."
        actions={
          <Button variant="outline" asChild>
            <Link href="/discovery">
              <RadarIcon /> Discovery campaigns
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard
            label="Active businesses"
            value={n(total.businesses)}
            icon={Building2Icon}
            tone="brand"
            hint={
              <>
                {total.synthetic > 0 ? `${n(total.synthetic)} synthetic. ` : ""}
                {coverage.unassigned > 0 ? `${coverage.unassigned} without a state or industry are not shown.` : ""}
                {total.synthetic === 0 && coverage.unassigned === 0 ? "Across every state and industry" : ""}
              </>
            }
            href="/businesses"
          />
          <StatCard
            label="Segments swept"
            value={`${n(share.swept)} of ${n(share.total)}`}
            icon={LayersIcon}
            tone="info"
            hint={`${share.total > 0 ? Math.round((share.swept / share.total) * 100) : 0}% of state × industry segments`}
          />
          <StatCard label="Sweeps" value={n(total.sweeps)} icon={RefreshCwIcon} hint="Sweeps in total" />
          <StatCard
            label="Most recent sweep"
            value={total.lastSweptAt ? <DateTime value={total.lastSweptAt} /> : "Never"}
            icon={CalendarClockIcon}
            hint="Discovery campaigns fill gaps"
            href="/discovery"
          />
        </StatCardGrid>
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Active businesses by state"
          description="With how many of each state's industry segments have been swept"
          table={<TotalsTable rows={stateRows} label="State" />}
        >
          <BarList items={stateBars} empty="No businesses discovered yet." />
        </ChartCard>
        <ChartCard
          title="Active businesses by industry"
          description="Industries with at least one active business"
          table={<TotalsTable rows={industryRows} label="Industry" />}
        >
          <BarList items={industryBars.slice(0, 10)} slot={1} empty="No businesses discovered yet." />
        </ChartCard>
      </div>

      <SectionCard
        title="State × industry"
        icon={Grid3x3Icon}
        description="Each cell: active businesses, then sweeps. Shaded cells have been swept; darker means more businesses. Open a cell to list its businesses."
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 bg-surface-100">Industry</TableHead>
              {AU_STATES.map((s) => (
                <TableHead key={s.code} className="text-right" title={s.name}>
                  {s.code}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {INDUSTRIES.map((i) => (
              <TableRow key={i.key}>
                <TableCell className="sticky left-0 z-10 bg-card font-medium">{i.name}</TableCell>
                {AU_STATES.map((s) => {
                  const cell = index.get(`${s.code}:${i.key}`);
                  const count = cell ? cell.businesses + cell.synthetic_businesses : 0;
                  return (
                    <TableCell key={s.code} className={cn("text-right tabular-nums", shade(count, Boolean(cell?.sweeps)))}>
                      {count > 0 ? (
                        <Link
                          href={`/businesses?state=${s.code}&industry_key=${i.key}`}
                          className="font-medium text-brand-link hover:underline"
                          aria-label={`${count} ${i.name} businesses in ${s.name}`}
                        >
                          {count.toLocaleString("en-AU")}
                        </Link>
                      ) : (
                        <span className="text-foreground-lighter">0</span>
                      )}
                      <div className="text-[11px] text-foreground-lighter">
                        {cell?.sweeps ? `${cell.sweeps} sweep${cell.sweeps === 1 ? "" : "s"}` : "not swept"}
                      </div>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
            <TableRow className="bg-surface-100">
              <TableCell className="sticky left-0 z-10 bg-surface-100 font-semibold">All industries</TableCell>
              {AU_STATES.map((s) => {
                const t = byState.get(s.code);
                return (
                  <TableCell key={s.code} className="text-right font-semibold tabular-nums">
                    {(t?.businesses ?? 0).toLocaleString("en-AU")}
                    <div className="text-[11px] font-normal text-foreground-lighter">
                      {t?.segmentsSwept ?? 0} of {INDUSTRIES.length} swept
                    </div>
                  </TableCell>
                );
              })}
            </TableRow>
          </TableBody>
        </Table>
      </SectionCard>
    </>
  );
}
