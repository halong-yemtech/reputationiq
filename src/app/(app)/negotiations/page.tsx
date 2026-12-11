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
import { fetchNegotiations, NEGOTIATION_VIEWS, type NegotiationView } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Active Negotiations" };

const LABELS: Record<NegotiationView, string> = { open: "Open", escalated: "Escalated", closed: "Closed", all: "All" };

export default async function NegotiationsPage(props: PageProps<"/negotiations">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const raw = (await props.searchParams).view;
  const view = (NEGOTIATION_VIEWS as readonly string[]).includes(String(raw)) ? (raw as NegotiationView) : "open";
  const rows = await fetchNegotiations(await createClient(), org.organisation_id, view);

  return (
    <>
      <PageHeader
        title="Active Negotiations"
        description="Commercial conversations with businesses that replied. Prices come only from the active pricing version; AI drafts wait for a person unless the autonomy mode allows otherwise."
        actions={
          <Button variant="outline" asChild>
            <Link href="/negotiations/decisions">AI decisions</Link>
          </Button>
        }
      />
      <nav className="flex flex-wrap gap-2" aria-label="Filter">
        {NEGOTIATION_VIEWS.map((v) => (
          <Button key={v} size="sm" variant={v === view ? "default" : "outline"} asChild>
            <Link href={v === "open" ? "/negotiations" : `/negotiations?view=${v}`}>{LABELS[v]}</Link>
          </Button>
        ))}
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No negotiations here. One starts when a qualified business replies with commercial interest, or when staff start one from the inbox.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Drafts waiting</TableHead>
                  <TableHead>Latest quote</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="max-w-72 whitespace-normal">
                      <Link href={`/negotiations/${n.id}`} className="font-medium text-brand-link hover:underline">
                        {n.business.display_name}
                      </Link>{" "}
                      <SyntheticBadge synthetic={n.is_synthetic} />
                      <div className="text-xs text-foreground-lighter">{[n.business.suburb, n.business.state].filter(Boolean).join(" ")}</div>
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <StatusBadge tone={toneForStatus(n.status)}>{humanise(n.status)}</StatusBadge>
                      {n.escalation_reason ? <div className="text-xs text-foreground-light">{humanise(n.escalation_reason)}</div> : null}
                    </TableCell>
                    <TableCell>{n.pending_drafts > 0 ? <StatusBadge tone="warning">{n.pending_drafts} waiting</StatusBadge> : "—"}</TableCell>
                    <TableCell className="tabular-nums">{n.latest_quote_total_cents !== null ? formatAud(n.latest_quote_total_cents) : "—"}</TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={n.updated_at} />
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
