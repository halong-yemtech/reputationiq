import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import {
  CreateAgreementForm,
  DecisionActions,
  NegotiationStatusActions,
  RequestDraftButton,
  StaffQuoteForm,
} from "@/components/commercial/negotiation-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchNegotiation, QueryError, type NegotiationDetail } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { bpsToPercent, isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Negotiation" };

async function load(id: string): Promise<NegotiationDetail | null> {
  try {
    return await fetchNegotiation(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

export default async function NegotiationPage(props: PageProps<"/negotiations/[negotiationId]">) {
  const { negotiationId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  if (!isUuid(negotiationId)) notFound();
  const d = await load(negotiationId);
  if (!d) notFound();
  const n = d.negotiation;
  const open = n.status !== "accepted" && n.status !== "declined";
  const canManage = can(org, "negotiations.manage");
  const replies = d.decisions.filter((x) => x.kind === "reply");
  const currentQuotes = d.quotes.filter((q) => q.status === "sent" && new Date(q.valid_until) > new Date());

  return (
    <>
      <PageHeader
        title={d.business.display_name}
        description="Negotiation. The AI proposes; deterministic checks and the autonomy mode decide what is sent."
        actions={
          canManage && open ? (
            <>
              <RequestDraftButton negotiationId={n.id} />
              <NegotiationStatusActions negotiationId={n.id} status={n.status} />
            </>
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(n.status)}>{humanise(n.status)}</StatusBadge>
        <SyntheticBadge synthetic={n.is_synthetic} />
        {d.conversation ? (
          <Link href={`/inbox/${d.conversation.id}`} className="text-brand-link hover:underline">
            Conversation with {d.conversation.contact_address}
          </Link>
        ) : null}
        <span className="text-foreground-lighter">
          Started <DateTime value={n.created_at} />
        </span>
      </div>
      {n.status === "escalated" ? (
        <Alert>
          <AlertTitle>Needs a person</AlertTitle>
          <AlertDescription>
            {humanise(n.escalation_reason ?? "escalated")}. Reply yourself from the conversation or send a quote here, then resolve the escalation.
          </AlertDescription>
        </Alert>
      ) : null}
      {d.conversation?.automation_paused ? (
        <Alert>
          <AlertTitle>Taken over</AlertTitle>
          <AlertDescription>AI replies are never sent automatically while a person owns the conversation; drafts still need approval.</AlertDescription>
        </Alert>
      ) : null}
      {n.closed_reason ? <p className="text-sm text-foreground-light">{n.closed_reason}</p> : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-4">
          <h2 className="text-lg">AI proposals</h2>
          {replies.length === 0 ? <p className="text-sm text-foreground-light">No AI proposals yet.</p> : null}
          {replies.map((x) => {
            const text = str(x.output.recommended_response) ?? "";
            const failures = x.validation.failures ?? [];
            const actionable = canManage && open && ["draft", "pending_approval", "escalated", "blocked"].includes(x.status);
            return (
              <Card key={x.id} className={x.status === "blocked" ? "border-destructive" : undefined}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="font-medium">{humanise(str(x.output.reply_intent) ?? "reply")}</span>
                    <span className="flex items-center gap-2">
                      <StatusBadge tone={x.status === "blocked" ? "critical" : toneForStatus(x.status)}>{humanise(x.status)}</StatusBadge>
                      <span className="text-xs text-foreground-lighter">
                        <DateTime value={x.created_at} />
                      </span>
                    </span>
                  </div>
                  <CardDescription>
                    {x.model_key === "simulated" ? "Simulated model" : x.model_name}
                    {typeof x.output.confidence === "number" ? ` · confidence ${x.output.confidence.toFixed(2)}` : ""}
                    {x.proposed_option
                      ? ` · ${x.proposed_option.label}: ${x.proposed_option.quantity} × ${formatAud(x.proposed_option.unit_price_cents)} = ${formatAud(x.proposed_option.total_cents)} incl. GST`
                      : ""}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {text ? <p className="whitespace-pre-line break-words text-sm">{text}</p> : null}
                  {failures.length > 0 ? (
                    <ul className="list-disc pl-5 text-xs text-destructive">
                      {failures.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  ) : null}
                  {str(x.output.escalation_reason) ? (
                    <p className="text-xs text-warning">Escalation: {humanise(str(x.output.escalation_reason) ?? "")}</p>
                  ) : null}
                  {x.validation.note ? <p className="text-xs text-foreground-lighter">{x.validation.note}</p> : null}
                  {x.decision_note ? <p className="text-xs text-foreground-lighter">{x.decision_note}</p> : null}
                  {actionable ? (
                    <DecisionActions decisionId={x.id} text={text} canSend={(x.status === "draft" || x.status === "pending_approval") && failures.length === 0} />
                  ) : null}
                </CardContent>
              </Card>
            );
          })}

          <Card>
            <CardHeader>
              <CardTitle>Quotes</CardTitle>
              <CardDescription>Immutable once sent; a revised offer supersedes the previous quote.</CardDescription>
            </CardHeader>
            <CardContent>
              {d.quotes.length === 0 ? (
                <p className="p-4 text-sm text-foreground-light">No quotes yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Quote</TableHead>
                      <TableHead>Price</TableHead>
                      <TableHead>Total incl. GST</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Valid until</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.quotes.map((q) => (
                      <TableRow key={q.id}>
                        <TableCell>
                          Q-{q.quote_number}
                          <div className="text-xs text-foreground-lighter">
                            {q.source === "ai" ? "AI (approved option)" : "Staff"}
                            {q.special_price ? " · special price" : ""}
                          </div>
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

          <Card>
            <CardHeader>
              <CardTitle>Agreements</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {d.agreements.length === 0 ? <p className="text-foreground-light">None yet.</p> : null}
              {d.agreements.map((a) => (
                <div key={a.id} className="flex flex-wrap items-center gap-2">
                  <Link href={`/agreements/${a.id}`} className="text-brand-link hover:underline">
                    Agreement A-{a.number}
                  </Link>
                  <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>
                  <span className="text-xs text-foreground-light">Authority {humanise(a.authority_status)}</span>
                </div>
              ))}
              {can(org, "agreements.manage") && open ? (
                <div className="pt-2">
                  <CreateAgreementForm
                    quotes={currentQuotes.map((q) => ({ id: q.id, label: `Q-${q.quote_number}: ${formatAud(q.total_cents)} incl. GST` }))}
                    contacts={d.contacts.map((c) => ({ id: c.id, label: c.display_name ? `${c.display_name} <${c.value}>` : c.value }))}
                  />
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Price options</CardTitle>
              <CardDescription>Computed now from the active pricing version for {d.cases.length} confirmed review(s). The floor price is never shown to the AI.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {d.ladder.length === 0 ? <p className="text-foreground-light">No options: activate a pricing version.</p> : null}
              {d.ladder.map((o) => (
                <div key={o.id} className="flex items-baseline justify-between gap-2">
                  <span>
                    {o.label}
                    <span className="block text-xs text-foreground-lighter">
                      {o.quantity} × {formatAud(o.unit_price_cents)}
                      {o.discount_bps > 0 ? ` (${bpsToPercent(o.discount_bps)}% off)` : ""}
                    </span>
                  </span>
                  <span className="tabular-nums">{formatAud(o.total_cents)}</span>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Confirmed reviews</CardTitle>
              <CardDescription>Human-verified potential policy violations a quote can cover.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {d.cases.length === 0 ? <p className="text-foreground-light">None confirmed. Verify assessments on the business first.</p> : null}
              {d.cases.map((c) => (
                <div key={c.assessment_id} className="text-xs">
                  {c.rating ?? "?"}★ · {humanise(c.classification ?? "potential violation")}
                  {c.published_at ? (
                    <span className="text-foreground-lighter">
                      {" "}
                      · <DateTime value={c.published_at} />
                    </span>
                  ) : null}
                </div>
              ))}
              <Link href={`/businesses/${d.business.id}`} className="text-brand-link hover:underline">
                Business record
              </Link>
            </CardContent>
          </Card>
          {canManage && open ? (
            <Card>
              <CardHeader>
                <CardTitle>Send a quote</CardTitle>
                <CardDescription>Sending a quote yourself takes the conversation over.</CardDescription>
              </CardHeader>
              <CardContent>
                <StaffQuoteForm negotiationId={n.id} ladder={d.ladder} canSpecial={can(org, "pricing.approve_special")} />
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
