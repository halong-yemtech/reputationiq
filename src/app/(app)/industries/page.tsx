import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchCoverage } from "@/lib/data/queries";
import { totalsBy } from "@/lib/discovery/coverage";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Industries" };

export default async function IndustriesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "discovery.read")) return <AccessDenied permission="discovery.read" />;
  const coverage = await fetchCoverage(await createClient(), org.organisation_id);
  const byIndustry = totalsBy(coverage.cells, "industry_key");

  return (
    <>
      <PageHeader
        title="Industries"
        description="The industries discovery campaigns can target, with how much of each has been found and swept so far."
      />
      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Industry</TableHead>
                <TableHead className="text-right">Active businesses</TableHead>
                <TableHead className="text-right">States swept</TableHead>
                <TableHead className="text-right">Sweeps</TableHead>
                <TableHead>Last swept</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {INDUSTRIES.map((i) => {
                const t = byIndustry.get(i.key);
                return (
                  <TableRow key={i.key}>
                    <TableCell className="max-w-96 whitespace-normal">
                      <div className="font-medium">{i.name}</div>
                      <div className="text-xs text-foreground-light">{i.description}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t && t.businesses > 0 ? (
                        <Link href={`/businesses?industry_key=${i.key}`} className="text-brand-link hover:underline">
                          {t.businesses.toLocaleString("en-AU")}
                        </Link>
                      ) : (
                        "0"
                      )}
                      {t && t.synthetic > 0 ? (
                        <div className="text-xs text-foreground-lighter">{t.synthetic.toLocaleString("en-AU")} synthetic</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t?.segmentsSwept ?? 0} of {AU_STATES.length}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{t?.sweeps ?? 0}</TableCell>
                    <TableCell>{t?.lastSweptAt ? <DateTime value={t.lastSweptAt} /> : "Never"}</TableCell>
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
