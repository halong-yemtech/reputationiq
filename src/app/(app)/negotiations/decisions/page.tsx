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
import { fetchAiDecisions } from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "AI Conversations" };

export default async function AiDecisionsPage(props: PageProps<"/negotiations/decisions">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const view = (await props.searchParams).view === "all" ? "all" : "needs_action";
  const rows = await fetchAiDecisions(await createClient(), org.organisation_id, view);

  return (
    <>
      <PageHeader
        title="AI Conversations"
        description="Every AI classification and reply proposal, with its deterministic validation. Drafts, proposals awaiting approval, escalations and blocked proposals need a person."
      />
      <nav className="flex gap-2" aria-label="Filter">
        <Button size="sm" variant={view === "needs_action" ? "default" : "outline"} asChild>
          <Link href="/negotiations/decisions">Needs a person</Link>
        </Button>
        <Button size="sm" variant={view === "all" ? "default" : "outline"} asChild>
          <Link href="/negotiations/decisions?view=all">All</Link>
        </Button>
      </nav>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">Nothing needs a person.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Decision</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Validation</TableHead>
                  <TableHead>When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="max-w-64 whitespace-normal">
                      {d.negotiation_id ? (
                        <Link href={`/negotiations/${d.negotiation_id}`} className="text-brand-link hover:underline">
                          {d.business?.display_name ?? "Negotiation"}
                        </Link>
                      ) : d.conversation_id ? (
                        <Link href={`/inbox/${d.conversation_id}`} className="text-brand-link hover:underline">
                          {d.business?.display_name ?? "Conversation"}
                        </Link>
                      ) : (
                        (d.business?.display_name ?? "—")
                      )}{" "}
                      <SyntheticBadge synthetic={d.is_synthetic} />
                    </TableCell>
                    <TableCell className="max-w-56 whitespace-normal text-sm">
                      {d.kind === "classification"
                        ? `Classified: ${INBOUND_CATEGORY_LABELS[d.intent as InboundCategory] ?? humanise(d.intent ?? "unknown")}`
                        : `Reply: ${humanise(d.intent ?? "unknown")}`}
                      <div className="text-xs text-foreground-lighter">
                        {d.model_key === "simulated" ? "Simulated model" : "Claude"}
                        {d.confidence !== null ? ` · confidence ${d.confidence.toFixed(2)}` : ""}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-48 whitespace-normal">
                      <StatusBadge tone={d.status === "blocked" ? "critical" : toneForStatus(d.status)}>{humanise(d.status)}</StatusBadge>
                      {d.escalation_reason ? <div className="text-xs text-foreground-light">{humanise(d.escalation_reason)}</div> : null}
                    </TableCell>
                    <TableCell className="max-w-72 whitespace-normal text-xs">
                      {d.failures && d.failures.length > 0 ? <span className="text-destructive">{d.failures[0]}</span> : "Passed"}
                    </TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={d.created_at} />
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
