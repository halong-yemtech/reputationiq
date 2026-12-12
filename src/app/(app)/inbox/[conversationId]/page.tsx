import {
  AtSignIcon,
  Building2Icon,
  CrosshairIcon,
  HandIcon,
  HandshakeIcon,
  ListOrderedIcon,
  MailIcon,
  MapPinIcon,
  MessageSquareReplyIcon,
  MessagesSquareIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailLayout, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { RatingPopover } from "@/components/reviews/rating-popover";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { StartNegotiationButton } from "@/components/commercial/negotiation-actions";
import { ConversationThread } from "@/components/inbox/conversation-thread";
import { ComplianceBadge } from "@/components/opportunities/score-display";
import { ConversationActions, ReplyForm } from "@/components/outreach/conversation-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  fetchConversation,
  fetchNegotiationForConversation,
  fetchProfileNames,
  QueryError,
  type ConversationDetail,
} from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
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
  const client = await createClient();
  const canNegotiations = can(org, "negotiations.read");
  const [names, negotiation] = await Promise.all([
    fetchProfileNames(
      client,
      [c.paused_by, ...d.timeline.map((t) => (t.direction === "outbound" ? t.created_by : null))].filter((x): x is string => Boolean(x)),
    ),
    canNegotiations ? fetchNegotiationForConversation(client, c.id) : Promise.resolve(null),
  ]);
  const hasInbound = d.timeline.some((t) => t.direction === "inbound");
  const replyDisabled = !hasInbound
    ? "Staff replies answer a message from the contact; there is none yet."
    : d.contact?.eligibility.status === "suppressed"
      ? "The address is suppressed, so no email can be sent to it."
      : null;

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/inbox">Unified Inbox</BackLink>
        <PageHeader
          title={d.business.display_name}
          description={c.subject ?? c.contact_address}
          meta={
            <>
              <StatusBadge tone={c.status === "needs_attention" ? "warning" : toneForStatus(c.status)}>
                {c.status === "needs_attention" ? "Needs a person" : humanise(c.status)}
              </StatusBadge>
              <SyntheticBadge synthetic={c.is_synthetic} />
              <span className="inline-flex items-center gap-1.5 font-mono text-xs text-foreground-lighter">
                <MailIcon className="size-3" aria-hidden />
                {c.contact_address}
              </span>
            </>
          }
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
      </div>
      {c.automation_paused ? (
        <Alert>
          <HandIcon />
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

      <DetailLayout
        main={
          <>
            <SectionCard
              title="Conversation"
              icon={MessagesSquareIcon}
              description={`${d.timeline.length} message${d.timeline.length === 1 ? "" : "s"}`}
            >
              {d.timeline.length === 0 ? (
                <EmptyState icon={MessagesSquareIcon} title="No messages yet" />
              ) : (
                <ConversationThread timeline={d.timeline} names={names} />
              )}
            </SectionCard>
            {can(org, "inbox.reply") ? (
              <SectionCard title="Reply" icon={MessageSquareReplyIcon}>
                <ReplyForm conversationId={c.id} disabledReason={replyDisabled} />
              </SectionCard>
            ) : null}
          </>
        }
        side={
          <>
            <SectionCard title="Business" icon={Building2Icon}>
              <div className="space-y-2 text-sm">
                <Link href={`/businesses/${d.business.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                  {d.business.display_name}
                </Link>
                {d.business.suburb || d.business.state ? (
                  <div className="flex items-center gap-1.5 text-foreground-light">
                    <MapPinIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                    {[d.business.suburb, d.business.state].filter(Boolean).join(" ")}
                  </div>
                ) : null}
                {d.indicators ? (
                  <>
                    {d.indicators.reported_rating !== null ? (
                      <div>
                        <RatingPopover
                          businessId={d.business.id}
                          rating={d.indicators.reported_rating}
                        />
                        <span className="ml-1.5 text-xs text-foreground-lighter">listed</span>
                      </div>
                    ) : null}
                    <div className="text-xs text-foreground-light">
                      {d.indicators.confirmed_count} confirmed potential violation(s) · {d.indicators.flagged_count} awaiting a person
                    </div>
                  </>
                ) : null}
              </div>
            </SectionCard>

            <SectionCard title="Contact" icon={AtSignIcon}>
              <div className="space-y-2 text-sm">
                <div className="font-mono text-xs break-all text-foreground">{c.contact_address}</div>
                {d.contact ? (
                  <>
                    {d.contact.display_name || d.contact.role_title ? (
                      <div className="text-foreground-light">{[d.contact.display_name, d.contact.role_title].filter(Boolean).join(" · ")}</div>
                    ) : null}
                    <StatusBadge
                      tone={d.contact.eligibility.status === "eligible" ? "ok" : d.contact.eligibility.status === "suppressed" ? "critical" : "neutral"}
                    >
                      {humanise(d.contact.eligibility.status)}
                    </StatusBadge>
                    {d.contact.eligibility.reasons[0] ? (
                      <div className="text-xs text-foreground-lighter">{d.contact.eligibility.reasons[0]}</div>
                    ) : null}
                  </>
                ) : null}
              </div>
            </SectionCard>

            {d.opportunity ? (
              <SectionCard title="Opportunity" icon={CrosshairIcon}>
                <div className="space-y-2 text-sm">
                  <Link href={`/opportunities/${d.opportunity.id}`} className="font-medium text-brand-link hover:underline">
                    Score {d.opportunity.score ?? "—"} · {humanise(d.opportunity.status)}
                  </Link>
                  <div>
                    <ComplianceBadge status={d.opportunity.compliance_status} />
                  </div>
                  <div className="text-xs text-foreground-light">
                    Expected contribution {formatAudMicros(d.opportunity.expected_value_micros)} (planning figure, not a price)
                  </div>
                  {d.opportunity.next_action ? <div className="text-xs">Next: {d.opportunity.next_action}</div> : null}
                </div>
              </SectionCard>
            ) : null}

            <SectionCard title="Sequences" icon={ListOrderedIcon}>
              {d.enrolments.length === 0 ? (
                <p className="text-sm text-foreground-lighter">None.</p>
              ) : (
                <ul className="space-y-2.5 text-sm">
                  {d.enrolments.map((e) => (
                    <li key={e.id}>
                      <Link href={`/email/campaigns/${e.campaign_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                        {e.campaign_name}
                      </Link>
                      <div className="text-xs text-foreground-light">
                        {e.status === "active" ? `Active, step ${e.current_step}` : humanise(e.stop_reason ?? e.status)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>

            {canNegotiations ? (
              <SectionCard title="Negotiation" icon={HandshakeIcon}>
                <div className="space-y-3 text-sm">
                  {negotiation ? (
                    <Link
                      href={`/negotiations/${negotiation.id}`}
                      className="flex items-center gap-2 font-medium text-brand-link hover:underline"
                    >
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
                </div>
              </SectionCard>
            ) : null}
            <p className="text-xs text-foreground-lighter">Review cases and invoices appear here as Phases 6 and 7 add them.</p>
          </>
        }
      />
    </>
  );
}
