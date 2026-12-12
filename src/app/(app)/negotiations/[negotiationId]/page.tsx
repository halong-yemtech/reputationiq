import {
  BadgeDollarSignIcon,
  BotIcon,
  Building2Icon,
  CircleAlertIcon,
  FileSignatureIcon,
  HandIcon,
  InfoIcon,
  MailIcon,
  MessagesSquareIcon,
  SendIcon,
  StarIcon,
  TagsIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailLayout, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import {
  CreateAgreementForm,
  DecisionActions,
  NegotiationStatusActions,
  RequestDraftButton,
  StaffQuoteForm,
} from "@/components/commercial/negotiation-actions";
import { StarRating } from "@/components/reviews/review-text";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

/** Whether a quote is still valid as of this request. */
function stillValid(validUntil: string, now = Date.now()): boolean {
  return Date.parse(validUntil) > now;
}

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
  const currentQuotes = d.quotes.filter((q) => q.status === "sent" && stillValid(q.valid_until));

  // The latest quote is the one to compare against; totals across superseded quotes would mislead, so there is no footer.
  const quoteStatuses = [...new Set(d.quotes.map((q) => q.status))].sort();
  const quoteSources = [...new Set(d.quotes.map((q) => q.source))].sort();
  const quoteRows: DataRow[] = d.quotes.map((q) => ({
    id: q.id,
    search: `Q-${q.quote_number} ${q.quote_number} ${humanise(q.status)} ${q.source === "ai" ? "AI" : "Staff"} ${q.special_price ? "special price" : ""}`,
    facets: { status: q.status, source: q.source },
    sort: {
      quote: q.quote_number,
      price: q.unit_price_cents,
      quantity: q.quantity,
      discount: q.discount_bps,
      total: q.total_cents,
      status: q.status,
      valid: q.valid_until,
      created: q.created_at,
    },
    export: { quote: `Q-${q.quote_number}`, status: humanise(q.status) },
    cells: {
      quote: (
        <div>
          <span className="font-medium text-foreground tabular-nums">Q-{q.quote_number}</span>
          <div className="text-xs text-foreground-lighter">
            {q.source === "ai" ? "AI (approved option)" : "Staff"}
            {q.special_price ? " · special price" : ""}
          </div>
        </div>
      ),
      price: (
        <div className="tabular-nums">
          {q.quantity} × {formatAud(q.unit_price_cents)}
          {q.discount_bps > 0 ? <div className="text-xs text-foreground-lighter">{bpsToPercent(q.discount_bps)}% off</div> : null}
        </div>
      ),
      quantity: <span className="tabular-nums">{q.quantity}</span>,
      discount: <span className="tabular-nums">{q.discount_bps > 0 ? `${bpsToPercent(q.discount_bps)}%` : "—"}</span>,
      total: <span className="font-medium tabular-nums">{formatAud(q.total_cents)}</span>,
      status: <StatusBadge tone={toneForStatus(q.status)}>{humanise(q.status)}</StatusBadge>,
      valid: (
        <span className="text-xs">
          <DateTime value={q.valid_until} />
        </span>
      ),
      created: (
        <span className="text-xs">
          <DateTime value={q.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/negotiations">Active Negotiations</BackLink>
        <PageHeader
          title={d.business.display_name}
          description="Negotiation. The AI proposes; deterministic checks and the autonomy mode decide what is sent."
          meta={
            <>
              <StatusBadge tone={toneForStatus(n.status)}>{humanise(n.status)}</StatusBadge>
              <SyntheticBadge synthetic={n.is_synthetic} />
              {d.conversation ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-xs text-foreground-lighter">
                  <MailIcon className="size-3" aria-hidden />
                  {d.conversation.contact_address}
                </span>
              ) : null}
              <span className="text-xs text-foreground-lighter">
                Started <DateTime value={n.created_at} />
              </span>
            </>
          }
          actions={
            <>
              {d.conversation ? (
                <Button variant="outline" asChild>
                  <Link href={`/inbox/${d.conversation.id}`} title={`Conversation with ${d.conversation.contact_address}`}>
                    <MessagesSquareIcon /> Conversation
                  </Link>
                </Button>
              ) : null}
              {canManage && open ? (
                <>
                  <RequestDraftButton negotiationId={n.id} />
                  <NegotiationStatusActions negotiationId={n.id} status={n.status} />
                </>
              ) : null}
            </>
          }
        />
      </div>
      {n.status === "escalated" ? (
        <Alert>
          <TriangleAlertIcon className="text-warning" />
          <AlertTitle>Needs a person</AlertTitle>
          <AlertDescription>
            {humanise(n.escalation_reason ?? "escalated")}. Reply yourself from the conversation or send a quote here, then resolve the escalation.
          </AlertDescription>
        </Alert>
      ) : null}
      {d.conversation?.automation_paused ? (
        <Alert>
          <HandIcon />
          <AlertTitle>Taken over</AlertTitle>
          <AlertDescription>AI replies are never sent automatically while a person owns the conversation; drafts still need approval.</AlertDescription>
        </Alert>
      ) : null}
      {n.closed_reason ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>{n.closed_reason}</AlertDescription>
        </Alert>
      ) : null}

      <DetailLayout
        main={
          <>
            <section className="space-y-3">
              <SectionHeading
                title="AI proposals"
                description="Each proposal is checked deterministically before anything is sent. Prices come only from the computed options."
              />
              {replies.length === 0 ? (
                <Card>
                  <EmptyState
                    icon={BotIcon}
                    title="No AI proposals yet"
                    description={canManage && open ? "Request an AI draft to get a proposed reply." : undefined}
                  />
                </Card>
              ) : null}
              {replies.map((x) => {
                const text = str(x.output.recommended_response) ?? "";
                const failures = x.validation.failures ?? [];
                const actionable = canManage && open && ["draft", "pending_approval", "escalated", "blocked"].includes(x.status);
                return (
                  <Card key={x.id} className={x.status === "blocked" ? "border-destructive/40" : undefined}>
                    <CardHeader>
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        <BotIcon className="size-4 text-foreground-lighter" aria-hidden />
                        {humanise(str(x.output.reply_intent) ?? "reply")}
                        <StatusBadge tone={x.status === "blocked" ? "critical" : toneForStatus(x.status)}>{humanise(x.status)}</StatusBadge>
                        <span className="ml-auto text-xs font-normal text-foreground-lighter">
                          <DateTime value={x.created_at} />
                        </span>
                      </CardTitle>
                      <CardDescription>
                        {x.model_key === "simulated" ? "Simulated model" : x.model_name}
                        {typeof x.output.confidence === "number" ? ` · confidence ${x.output.confidence.toFixed(2)}` : ""}
                        {x.proposed_option
                          ? ` · ${x.proposed_option.label}: ${x.proposed_option.quantity} × ${formatAud(x.proposed_option.unit_price_cents)} = ${formatAud(x.proposed_option.total_cents)} incl. GST`
                          : ""}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {text ? (
                        <p className="rounded-lg border bg-surface-100 px-3.5 py-3 text-sm break-words whitespace-pre-line text-foreground">{text}</p>
                      ) : null}
                      {failures.length > 0 ? (
                        <ul className="space-y-1 text-xs text-destructive">
                          {failures.map((f) => (
                            <li key={f} className="flex items-start gap-1.5">
                              <CircleAlertIcon className="mt-px size-3 shrink-0" aria-hidden />
                              {f}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {str(x.output.escalation_reason) ? (
                        <p className="flex items-center gap-1.5 text-xs text-warning">
                          <TriangleAlertIcon className="size-3" aria-hidden />
                          Escalation: {humanise(str(x.output.escalation_reason) ?? "")}
                        </p>
                      ) : null}
                      {x.validation.note ? <p className="text-xs text-foreground-lighter">{x.validation.note}</p> : null}
                      {x.decision_note ? <p className="text-xs text-foreground-lighter">{x.decision_note}</p> : null}
                      {actionable ? (
                        <DecisionActions
                          decisionId={x.id}
                          text={text}
                          canSend={(x.status === "draft" || x.status === "pending_approval") && failures.length === 0}
                        />
                      ) : null}
                    </CardContent>
                  </Card>
                );
              })}
            </section>

            <section className="space-y-3">
              <SectionHeading title="Quotes" description="Immutable once sent; a revised offer supersedes the previous quote." />
              <DataTable
                noun="quotes"
                searchPlaceholder="Quote number or status"
                columns={[
                  { key: "quote", header: "Quote" },
                  { key: "price", header: "Price", format: "aud_cents" },
                  { key: "quantity", header: "Reviews", align: "right", format: "count", hidden: true },
                  { key: "discount", header: "Discount", align: "right", format: "bps", hidden: true },
                  { key: "total", header: "Total incl. GST", align: "right", format: "aud_cents" },
                  { key: "status", header: "Status" },
                  { key: "valid", header: "Valid until", hideBelow: "md", format: "date" },
                  { key: "created", header: "Created", format: "date", hidden: true },
                ]}
                facets={[
                  ...(quoteStatuses.length > 1
                    ? [{ key: "status", label: "Status", allLabel: "Any status", options: quoteStatuses.map((v) => ({ value: v, label: humanise(v) })) }]
                    : []),
                  ...(quoteSources.length > 1
                    ? [
                        {
                          key: "source",
                          label: "Source",
                          allLabel: "AI and staff",
                          options: [
                            { value: "ai", label: "AI (approved option)" },
                            { value: "staff", label: "Staff" },
                          ],
                        },
                      ]
                    : []),
                ]}
                rows={quoteRows}
                pageSize={10}
                empty={<EmptyState icon={BadgeDollarSignIcon} title="No quotes yet" />}
              />
            </section>

            <SectionCard title="Agreements" icon={FileSignatureIcon}>
              <div className="space-y-3 text-sm">
                {d.agreements.length === 0 ? <p className="text-foreground-lighter">None yet.</p> : null}
                {d.agreements.length > 0 ? (
                  <ul className="divide-y rounded-lg border">
                    {d.agreements.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                        <Link href={`/agreements/${a.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                          Agreement A-{a.number}
                        </Link>
                        <StatusBadge tone={toneForStatus(a.status)}>{humanise(a.status)}</StatusBadge>
                        <span className="text-xs text-foreground-light">Authority {humanise(a.authority_status)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {can(org, "agreements.manage") && open ? (
                  <div className="pt-1">
                    <CreateAgreementForm
                      quotes={currentQuotes.map((q) => ({ id: q.id, label: `Q-${q.quote_number}: ${formatAud(q.total_cents)} incl. GST` }))}
                      contacts={d.contacts.map((c) => ({ id: c.id, label: c.display_name ? `${c.display_name} <${c.value}>` : c.value }))}
                    />
                  </div>
                ) : null}
              </div>
            </SectionCard>
          </>
        }
        side={
          <>
            <SectionCard
              title="Price options"
              icon={TagsIcon}
              description={`Computed now from the active pricing version for ${d.cases.length} confirmed review(s). The floor price is never shown to the AI.`}
            >
              {d.ladder.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No options: activate a pricing version.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {d.ladder.map((o) => (
                    <li key={o.id} className="flex items-baseline justify-between gap-3 rounded-lg border bg-surface-100 px-3 py-2">
                      <span className="min-w-0">
                        <span className="font-medium text-foreground">{o.label}</span>
                        <span className="block text-xs text-foreground-lighter">
                          {o.quantity} × {formatAud(o.unit_price_cents)}
                          {o.discount_bps > 0 ? ` (${bpsToPercent(o.discount_bps)}% off)` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold text-foreground tabular-nums">{formatAud(o.total_cents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
            <SectionCard
              title="Confirmed reviews"
              icon={StarIcon}
              description="Human-verified potential policy violations a quote can cover."
              actions={
                <Button variant="ghost" size="sm" asChild>
                  <Link href={`/businesses/${d.business.id}`}>
                    <Building2Icon /> Business record
                  </Link>
                </Button>
              }
            >
              {d.cases.length === 0 ? (
                <p className="text-sm text-foreground-lighter">None confirmed. Verify assessments on the business first.</p>
              ) : (
                <ul className="space-y-2.5">
                  {d.cases.map((c) => (
                    <li key={c.assessment_id} className="text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        {c.rating !== null ? <StarRating rating={c.rating} /> : <span className="text-foreground-lighter">Rating unknown</span>}
                        {c.published_at ? (
                          <span className="text-foreground-lighter">
                            <DateTime value={c.published_at} />
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-foreground-light">{humanise(c.classification ?? "potential violation")}</div>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
            {canManage && open ? (
              <SectionCard title="Send a quote" icon={SendIcon} description="Sending a quote yourself takes the conversation over.">
                <StaffQuoteForm negotiationId={n.id} ladder={d.ladder} canSpecial={can(org, "pricing.approve_special")} />
              </SectionCard>
            ) : null}
          </>
        }
      />
    </>
  );
}
