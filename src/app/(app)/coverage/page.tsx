import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCoverage } from "@/lib/data/queries";
import { coverageIndex, grandTotal, sweptShare, totalsBy } from "@/lib/discovery/coverage";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Geographic Coverage" };

export default async function CoveragePage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const coverage = await fetchCoverage(await createClient(), org.organisation_id);
  const index = coverageIndex(coverage.cells);
  const byState = totalsBy(coverage.cells, "state");
  const total = grandTotal(coverage.cells);
  const share = sweptShare(coverage.cells);

  return (
    <>
      <PageHeader
        title="Geographic Coverage"
        description="Active businesses by state and industry, and how often each segment has been swept. A segment that has never been swept shows “not swept”, not zero businesses."
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Active businesses</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{total.businesses.toLocaleString("en-AU")}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-foreground-light">
            {total.synthetic > 0 ? `${total.synthetic.toLocaleString("en-AU")} synthetic. ` : ""}
            {coverage.unassigned > 0 ? `${coverage.unassigned} without a state or industry are not shown.` : ""}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Segments swept</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {share.swept} of {share.total}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-foreground-light">{total.sweeps} sweeps in total.</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Most recent sweep</CardDescription>
            <CardTitle className="text-2xl">{total.lastSweptAt ? <DateTime value={total.lastSweptAt} /> : "Never"}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-foreground-light">
            <Link href="/discovery" className="text-brand-link hover:underline">
              Discovery campaigns
            </Link>{" "}
            fill gaps.
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>State × industry</CardTitle>
          <CardDescription>
            Each cell: active businesses, then sweeps. Open a cell to list its businesses.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Industry</TableHead>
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
                  <TableCell className="font-medium">{i.name}</TableCell>
                  {AU_STATES.map((s) => {
                    const cell = index.get(`${s.code}:${i.key}`);
                    const count = cell ? cell.businesses + cell.synthetic_businesses : 0;
                    return (
                      <TableCell key={s.code} className={`text-right tabular-nums ${cell?.sweeps ? "bg-brand/5" : ""}`}>
                        {count > 0 ? (
                          <Link
                            href={`/businesses?state=${s.code}&industry_key=${i.key}`}
                            className="text-brand-link hover:underline"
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
              <TableRow>
                <TableCell className="font-medium">All industries</TableCell>
                {AU_STATES.map((s) => {
                  const t = byState.get(s.code);
                  return (
                    <TableCell key={s.code} className="text-right font-medium tabular-nums">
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
        </CardContent>
      </Card>
    </>
  );
}
