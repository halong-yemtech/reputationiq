import { Building2Icon, CircleCheckIcon, CircleDashedIcon, FactoryIcon, MapPinnedIcon, RefreshCwIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { BarList, ChartCard } from "@/components/common/charts";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { MiniMeter } from "@/components/discovery/mini-meter";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCoverage } from "@/lib/data/queries";
import { totalsBy } from "@/lib/discovery/coverage";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Industries" };

const n = (v: number) => v.toLocaleString("en-AU");

type Coverage = "none" | "partial" | "all";
const COVERAGE_LABELS: Record<Coverage, string> = {
  none: "Not swept",
  partial: "Some states swept",
  all: "Every state swept",
};

export default async function IndustriesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const coverage = await fetchCoverage(await createClient(), org.organisation_id);
  const byIndustry = totalsBy(coverage.cells, "industry_key");

  const items = INDUSTRIES.map((i) => {
    const t = byIndustry.get(i.key);
    const swept = t?.segmentsSwept ?? 0;
    const level: Coverage = swept === 0 ? "none" : swept >= AU_STATES.length ? "all" : "partial";
    return { industry: i, totals: t, swept, level };
  });
  const withBusinesses = items.filter((x) => (x.totals?.businesses ?? 0) > 0).length;
  const fullySwept = items.filter((x) => x.level === "all").length;
  const neverSwept = items.filter((x) => x.level === "none").length;
  const sweeps = items.reduce((s, x) => s + (x.totals?.sweeps ?? 0), 0);
  const bars = items
    .map((x) => ({ label: x.industry.name, value: x.totals?.businesses ?? 0 }))
    .filter((b) => b.value > 0)
    .sort((a, b) => b.value - a.value);

  const rows: DataRow[] = items.map(({ industry: i, totals: t, swept, level }) => ({
    id: i.key,
    search: `${i.name} ${i.description} ${COVERAGE_LABELS[level]}`,
    facets: { coverage: level },
    sort: {
      industry: i.name,
      businesses: t?.businesses ?? 0,
      synthetic: t?.synthetic ?? 0,
      swept,
      coverage: COVERAGE_LABELS[level],
      sweeps: t?.sweeps ?? 0,
      last: t?.lastSweptAt ?? null,
    },
    cells: {
      industry: (
        <div className="max-w-96 whitespace-normal">
          <div className="font-medium text-foreground">{i.name}</div>
          <div className="text-xs text-foreground-lighter">{i.description}</div>
        </div>
      ),
      businesses: (
        <div className="tabular-nums">
          {t && t.businesses > 0 ? (
            <Link href={`/businesses?industry_key=${i.key}`} className="font-medium text-brand-link hover:underline">
              {t.businesses.toLocaleString("en-AU")}
            </Link>
          ) : (
            "0"
          )}
          {t && t.synthetic > 0 ? <div className="text-xs text-foreground-lighter">{t.synthetic.toLocaleString("en-AU")} synthetic</div> : null}
        </div>
      ),
      swept: (
        <div className="flex flex-col items-end tabular-nums">
          <span>
            {swept} of {AU_STATES.length}
          </span>
          <MiniMeter value={swept} max={AU_STATES.length} warnAt={2} className="w-16" />
        </div>
      ),
      coverage: (
        <StatusBadge tone={level === "all" ? "ok" : level === "partial" ? "info" : "neutral"}>{COVERAGE_LABELS[level]}</StatusBadge>
      ),
      synthetic: <span className="tabular-nums">{n(t?.synthetic ?? 0)}</span>,
      sweeps: <span className="tabular-nums">{t?.sweeps ?? 0}</span>,
      last: t?.lastSweptAt ? <DateTime value={t.lastSweptAt} /> : <span className="text-foreground-lighter">Never</span>,
    },
  }));

  return (
    <>
      <PageHeader
        title="Industries"
        description="The industries discovery campaigns can target, with how much of each has been found and swept so far."
        actions={
          <Button variant="outline" asChild>
            <Link href="/coverage">
              <MapPinnedIcon /> Geographic coverage
            </Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="Industries" value={n(INDUSTRIES.length)} icon={FactoryIcon} tone="brand" hint={`${n(withBusinesses)} with active businesses`} />
          <StatCard
            label="Swept in every state"
            value={n(fullySwept)}
            icon={CircleCheckIcon}
            tone="info"
            hint={`${n(INDUSTRIES.length - fullySwept - neverSwept)} partly swept`}
          />
          <StatCard
            label="Never swept"
            value={n(neverSwept)}
            icon={CircleDashedIcon}
            tone={neverSwept > 0 ? "warning" : "default"}
            hint="A campaign can fill these gaps"
            href="/discovery"
          />
          <StatCard label="Sweeps" value={n(sweeps)} icon={RefreshCwIcon} hint="Across every industry and state" />
        </StatCardGrid>
      </PageHeader>

      <ChartCard
        title="Active businesses by industry"
        description="Industries with at least one active business"
        table={
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Industry</TableHead>
                <TableHead className="text-right">Active businesses</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bars.map((b) => (
                <TableRow key={b.label}>
                  <TableCell>{b.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(b.value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        }
      >
        <BarList items={bars.slice(0, 12)} empty="No businesses discovered yet." />
      </ChartCard>

      <DataTable
        noun="industries"
        searchPlaceholder="Industry or description"
        columns={[
          { key: "industry", header: "Industry", sortable: true },
          { key: "businesses", header: "Active businesses", align: "right", sortable: true, format: "count", summary: "sum" },
          { key: "synthetic", header: "Synthetic businesses", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "swept", header: "States swept", align: "right", sortable: true, hideBelow: "md", format: "number", summary: "avg" },
          { key: "coverage", header: "Coverage", hideBelow: "lg" },
          { key: "sweeps", header: "Sweeps", align: "right", sortable: true, hideBelow: "md", format: "count", summary: "sum" },
          { key: "last", header: "Last swept", sortable: true, format: "date" },
        ]}
        facets={[
          {
            key: "coverage",
            label: "Coverage",
            allLabel: "Any coverage",
            options: (["all", "partial", "none"] as const).map((c) => ({ value: c, label: COVERAGE_LABELS[c] })),
          },
        ]}
        rows={rows}
        pageSize={50}
        empty={<EmptyState icon={Building2Icon} title="No industries" />}
      />
    </>
  );
}
