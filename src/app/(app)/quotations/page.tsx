import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchQuotations } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { bpsToPercent } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Quotations" };

const STATUSES = ["all", "sent", "accepted", "declined", "expired", "superseded"] as const;

export default async function QuotationsPage(props: PageProps<"/quotations">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "pricing.read")) return <AccessDenied permission="pricing.read" />;
  const raw = String((await props.searchParams).status ?? "all");
  const status = (STATUSES as readonly string[]).includes(raw) ? raw : "all";
  const rows = await fetchQuotations(await createClient(), org.organisation_id, status === "all" ? undefined : status);

  return (
    <>
      <PageHeader
        title="Quotations"
        description="Every quote sent, with the pricing version it used. Amounts are estimates: customers pay only for reviews whose removal is verified."
      />
      <nav className="flex flex-wrap gap-2" aria-label="Filter">
        {STATUSES.map((s) => (
          <Button key={s} size="sm" variant={s === status ? "default" : "outline"} asChild>
            <Link href={s === "all" ? "/quotations" : `/quotations?status=${s}`}>{s === "all" ? "All" : humanise(s)}</Link>
          </Button>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No quotations.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Quote</TableHead>
                  <TableHead>Business</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Total incl. GST</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Valid until</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((q) => (
                  <TableRow key={q.id}>
                    <TableCell>
                      Q-{q.quote_number} <SyntheticBadge synthetic={q.is_synthetic} />
                      <div className="text-xs text-foreground-lighter">
                        {q.source === "ai" ? "AI (approved option)" : "Staff"}
                        {q.special_price ? " · special price" : ""}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <Link href={`/negotiations/${q.negotiation_id}`} className="text-brand-link hover:underline">
                        {q.business_name}
                      </Link>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {q.quantity} × {formatAud(q.unit_price_cents)}
                      {q.discount_bps > 0 ? <div className="text-xs text-foreground-lighter">{bpsToPercent(q.discount_bps)}% off</div> : null}
                    </TableCell>
                    <TableCell className="tabular-nums">{formatAud(q.total_cents)}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(q.status)}>{humanise(q.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={q.valid_until} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
