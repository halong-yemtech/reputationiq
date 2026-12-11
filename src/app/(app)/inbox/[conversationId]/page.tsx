import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ComplianceBadge } from "@/components/opportunities/score-display";
import { StartNegotiationButton } from "@/components/commercial/negotiation-actions";
import { ConversationActions, ReplyForm } from "@/components/outreach/conversation-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  fetchConversation,
  fetchNegotiationForConversation,
  fetchProfileNames,
  QueryError,
  type ConversationDetail,
} from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Conversation" };

async function load(id: string): Promise<ConversationDetail | null> {
  try {
    return await fetchConversation(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

export default async function ConversationPage(props: PageProps<"/inbox/[conversationId]">) {
  const { conversationId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "inbox.read")) return <AccessDenied permission="inbox.read" />;
  if (!isUuid(conversationId)) notFound();
  const d = await load(conversationId);
  if (!d) notFound();
  const c = d.conversation;
  const names = await fetchProfileNames(
    await createClient(),
    [c.paused_by, ...d.timeline.map((t) => (t.direction === "outbound" ? t.created_by : null))].filter((x): x is string => Boolean(x)),
  );
  const negotiation = can(org, "negotiations.read") ? await fetchNegotiationForConversation(await createClient(), c.id) : null;
  const hasInbound = d.timeline.some((t) => t.direction === "inbound");
  const replyDisabled = !hasInbound
    ? "Staff replies answer a message from the contact; there is none yet."
    : d.contact?.eligibility.status === "suppressed"
      ? "The address is suppressed, so no email can be sent to it."
      : null;

  return (
    <>
      <PageHeader
        title={d.business.display_name}
        description={c.subject ?? c.contact_address}
        actions={
          <ConversationActions
            conversationId={c.id}
            status={c.status}
            automationPaused={c.automation_paused}
            unread={c.unread_count}
            canReply={can(org, "inbox.reply")}
            canResume={can(org, "inbox.resume_automation")}
          />
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={c.status === "needs_attention" ? "warning" : toneForStatus(c.status)}>
          {c.status === "needs_attention" ? "Needs a person" : humanise(c.status)}
        </StatusBadge>
        <SyntheticBadge synthetic={c.is_synthetic} />
        <span className="font-mono text-xs">{c.contact_address}</span>
        <Link href="/inbox" className="text-brand-link hover:underline">
          Inbox
        </Link>
      </div>
      {c.automation_paused ? (
        <Alert>
          <AlertTitle>Automation paused</AlertTitle>
          <AlertDescription>
            {c.pause_reason ?? "Taken over."}
            {c.paused_by ? ` (${names.get(c.paused_by) ?? "a member"}` : " ("}
            {c.paused_at ? (
              <>
                , <DateTime value={c.paused_at} />)
              </>
            ) : (
              ")"
            )}{" "}
            Follow-ups for this conversation are held until someone resumes automation.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          {d.timeline.length === 0 ? <p className="text-sm text-foreground-light">No messages yet.</p> : null}
          {d.timeline.map((t) =>
            t.direction === "inbound" ? (
              <Card key={t.id} className="border-l-4 border-l-brand-link">
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      <span className="font-medium">{t.from_name ?? t.from_address}</span>{" "}
                      <span className="text-foreground-lighter">
                        <DateTime value={t.at} />
                      </span>
                    </span>
                    {t.category ? (
                      <StatusBadge
                        tone={t.category === "potential_security_threat" ? "critical" : t.category === "unknown" ? "warning" : "neutral"}
                      >
                        {INBOUND_CATEGORY_LABELS[t.category as InboundCategory] ?? humanise(t.category)}
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">Processing</StatusBadge>
                    )}
                  </div>
                  {t.subject ? <CardDescription>{t.subject}</CardDescription> : null}
                </CardHeader>
                <CardContent className="space-y-2">
                  {/* Inbound content is untrusted data: plain text only, never HTML, links not fetched. */}
                  <p className="whitespace-pre-line break-words text-sm">{t.text}</p>
                  {t.reasons?.[0] ? <p className="text-xs text-foreground-lighter">{t.reasons[0]}</p> : null}
                  {t.attachments.length > 0 ? (
                    <p className="text-xs text-foreground-lighter">
                      {t.attachments.length} attachment(s) not stored: {t.attachments.map((a) => a.filename).join(", ")}
                    </p>
                  ) : null}
                </CardContent>
              </Card>
            ) : (
              <Card key={t.id} className={cn("ml-6", t.status === "blocked" && "border-destructive")}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      <span className="font-medium">
                        {t.kind === "reply" ? `Reply by ${t.created_by ? (names.get(t.created_by) ?? "staff") : "staff"}` : `Campaign step ${t.step_number ?? ""}`}
                      </span>{" "}
                      <span className="text-foreground-lighter">
                        <DateTime value={t.at} />
                      </span>
                    </span>
                    <StatusBadge tone={toneForStatus(t.status === "bounced" || t.status === "complained" ? "failed" : t.status)}>
                      {humanise(t.status)}
                    </StatusBadge>
                  </div>
                  {t.subject ? <CardDescription>{t.subject}</CardDescription> : null}
                </CardHeader>
                <CardContent className="space-y-1">
                  {t.text ? (
                    <p className="whitespace-pre-line break-words text-sm">{t.text}</p>
                  ) : (
                    <p className="text-xs text-foreground-lighter">
                      Not sent yet (due <DateTime value={t.send_after} />
                      ). {t.waiting_reason ?? ""}
                    </p>
                  )}
                  {t.block_reason ? <p className="text-xs text-destructive">Blocked: {humanise(t.block_reason)}</p> : null}
                </CardContent>
              </Card>
            ),
          )}
          {can(org, "inbox.reply") ? (
            <Card>
              <CardContent className="pt-6">
                <ReplyForm conversationId={c.id} disabledReason={replyDisabled} />
              </CardContent>
            </Card>
          ) : null}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Business</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Link href={`/businesses/${d.business.id}`} className="text-brand-link hover:underline">
                {d.business.display_name}
              </Link>
              <div className="text-foreground-light">{[d.business.suburb, d.business.state].filter(Boolean).join(" ")}</div>
              {d.indicators ? (
                <div className="text-xs text-foreground-light">
                  {d.indicators.confirmed_count} confirmed potential violation(s) · {d.indicators.flagged_count} awaiting a person
                  {d.indicators.reported_rating !== null ? ` · ${d.indicators.reported_rating.toFixed(1)} stars listed` : ""}
                </div>
              ) : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Contact</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <div className="font-mono text-xs">{c.contact_address}</div>
              {d.contact ? (
                <>
                  <div className="text-foreground-light">{[d.contact.display_name, d.contact.role_title].filter(Boolean).join(" · ")}</div>
                  <StatusBadge tone={d.contact.eligibility.status === "eligible" ? "ok" : d.contact.eligibility.status === "suppressed" ? "critical" : "neutral"}>
                    {humanise(d.contact.eligibility.status)}
                  </StatusBadge>
                  <div className="text-xs text-foreground-lighter">{d.contact.eligibility.reasons[0]}</div>
                </>
              ) : null}
            </CardContent>
          </Card>
          {d.opportunity ? (
            <Card>
              <CardHeader>
                <CardTitle>Opportunity</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                <Link href={`/opportunities/${d.opportunity.id}`} className="text-brand-link hover:underline">
                  Score {d.opportunity.score ?? "—"} · {humanise(d.opportunity.status)}
                </Link>
                <div>
                  <ComplianceBadge status={d.opportunity.compliance_status} />
                </div>
                <div className="text-xs text-foreground-light">
                  Expected contribution {formatAudMicros(d.opportunity.expected_value_micros)} (planning figure, not a price)
                </div>
                {d.opportunity.next_action ? <div className="text-xs">Next: {d.opportunity.next_action}</div> : null}
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>Sequences</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {d.enrolments.length === 0 ? <p className="text-foreground-light">None.</p> : null}
              {d.enrolments.map((e) => (
                <div key={e.id}>
                  <Link href={`/email/campaigns/${e.campaign_id}`} className="text-brand-link hover:underline">
                    {e.campaign_name}
                  </Link>
                  <div className="text-xs text-foreground-light">
                    {e.status === "active" ? `Active, step ${e.current_step}` : humanise(e.stop_reason ?? e.status)}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
          {can(org, "negotiations.read") ? (
            <Card>
              <CardHeader>
                <CardTitle>Negotiation</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {negotiation ? (
                  <Link href={`/negotiations/${negotiation.id}`} className="flex items-center gap-2 text-brand-link hover:underline">
                    Open negotiation <StatusBadge tone={toneForStatus(negotiation.status)}>{humanise(negotiation.status)}</StatusBadge>
                  </Link>
                ) : (
                  <p className="text-foreground-light">None. One starts when the contact replies with commercial interest.</p>
                )}
                {(!negotiation || negotiation.status === "accepted" || negotiation.status === "declined") &&
                can(org, "negotiations.manage") &&
                hasInbound &&
                d.opportunity?.status === "qualified" ? (
                  <StartNegotiationButton conversationId={c.id} />
                ) : null}
              </CardContent>
            </Card>
          ) : null}
          <p className="text-xs text-foreground-lighter">Review cases and invoices appear here as Phases 6 and 7 add them.</p>
        </div>
      </div>
    </>
  );
}
