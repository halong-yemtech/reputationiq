import {
  BadgeCheckIcon,
  BanIcon,
  Building2Icon,
  CircleDollarSignIcon,
  FlagIcon,
  HandshakeIcon,
  InboxIcon,
  InfoIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareTextIcon,
  ShieldAlertIcon,
  ShoppingCartIcon,
  ThumbsDownIcon,
  UserRoundIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StarRating } from "@/components/common/star-rating";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { CloseOrderActions, OrderItemActions } from "@/components/orders/order-actions";
import { VerifyAssessmentDialog } from "@/components/reviews/verify-assessment-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchProfileNames, fetchReviewOrder, QueryError, type ReviewOrderDetail } from "@/lib/data/queries";
import { classificationLabel } from "@/lib/intelligence/classification";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Order" };

async function load(id: string): Promise<ReviewOrderDetail | null> {
  try {
    return await fetchReviewOrder(await createClient(), id);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

const decisionTone = (d: string) => (d === "accepted" ? "ok" : d === "declined" ? "critical" : "neutral");

export default async function OrderPage(props: PageProps<"/orders/[orderId]">) {
  const { orderId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  if (!isUuid(orderId)) notFound();
  const d = await load(orderId);
  if (!d) notFound();
  const o = d.order;
  const names = await fetchProfileNames(
    await createClient(),
    [o.decided_by, ...d.items.map((i) => i.decided_by)].filter((x): x is string => Boolean(x)),
  );
  const open = o.status === "received" || o.status === "in_review";
  const canManage = can(org, "orders.manage") && open;
  const canVerify = can(org, "reviews.verify");
  const accepted = d.items.filter((i) => i.decision === "accepted").length;
  const declined = d.items.filter((i) => i.decision === "declined").length;
  const pending = d.items.filter((i) => i.decision === "pending").length;
  const flagged = d.items.filter((i) => i.flagged).length;
  const acceptHint =
    pending > 0 ? "Accept or decline every review first." : accepted === 0 ? "No review is accepted: decline the order instead." : "";
  const location = [d.business.suburb, d.business.state].filter(Boolean).join(" ");

  const record = [
    { id: "received", icon: InboxIcon, title: "Received from the website", meta: <DateTime value={o.created_at} /> },
    ...(o.decided_at
      ? [
          {
            id: "decided",
            icon: o.status === "accepted" ? BadgeCheckIcon : o.status === "declined" ? ThumbsDownIcon : BanIcon,
            tone: o.status === "accepted" ? ("brand" as const) : ("critical" as const),
            title: humanise(o.status),
            meta: (
              <>
                <DateTime value={o.decided_at} />
                {o.decided_by ? ` by ${names.get(o.decided_by) ?? "a member"}` : ""}
              </>
            ),
            body: o.decision_reason ? <span className="text-xs">{o.decision_reason}</span> : undefined,
          },
        ]
      : []),
  ];

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/orders">Orders</BackLink>
        <PageHeader
          title={`Order O-${o.order_number}`}
          description={
            <>
              <Link href={`/businesses/${d.business.id}`} className="hover:text-brand-link hover:underline">
                {d.business.display_name}
              </Link>
              {location ? ` · ${location}` : ""}
            </>
          }
          meta={
            <>
              <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
              {o.is_test ? <StatusBadge tone="neutral">Test order</StatusBadge> : null}
            </>
          }
          actions={canManage ? <CloseOrderActions orderId={o.id} canAccept={pending === 0 && accepted > 0} acceptHint={acceptHint} /> : null}
        >
          <StatCardGrid>
            <StatCard label="Reviews selected" value={String(o.item_count)} icon={ShoppingCartIcon} tone="brand" hint={`${flagged} flagged by our assessment`} />
            <StatCard label="Accepted" value={String(accepted)} icon={BadgeCheckIcon} tone="info" hint={`${declined} declined · ${pending} to decide`} />
            <StatCard
              label="If accepted reviews are removed"
              value={formatAud(accepted * o.unit_price_cents)}
              icon={CircleDollarSignIcon}
              tone="default"
              hint={`${formatAud(o.unit_price_cents)} each, the price the page showed${o.gst_rate_bps > 0 ? " (plus GST)" : ""}`}
            />
          </StatCardGrid>
        </PageHeader>
      </div>

      {o.is_test ? (
        <Alert>
          <InfoIcon />
          <AlertTitle>Test order</AlertTitle>
          <AlertDescription>
            Placed while the company is in simulation, from the test inbox or for test data. No contact was added and only test email sequences
            stopped.
          </AlertDescription>
        </Alert>
      ) : null}

      <DetailLayout
        main={
          <SectionCard
            title="Selected reviews"
            icon={ListChecksIcon}
            description="Accept a review only once a person has verified it as a potential breach of Google's policies. Decline genuine complaints, however negative: a low rating alone is never grounds."
          >
            <ul className="divide-y">
              {d.items.map((i) => (
                <li key={i.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <StarRating value={i.rating} precision={0} size="xs" />
                      <span className="text-foreground-lighter">
                        {i.author_label ?? "Anonymous"} · <DateTime value={i.published_at} />
                      </span>
                      {i.flagged ? (
                        <StatusBadge tone="warning">
                          <FlagIcon /> Flagged when ordered
                        </StatusBadge>
                      ) : null}
                    </div>
                    <StatusBadge tone={decisionTone(i.decision)}>{i.decision === "pending" ? "To decide" : humanise(i.decision)}</StatusBadge>
                  </div>
                  <p className="whitespace-pre-line text-sm text-foreground">
                    {i.review?.review_text ?? (i.review_id ? "Rating only, no text." : "This review is no longer stored.")}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-lighter">
                    {i.assessment ? (
                      <>
                        <span>
                          Assessment: {classificationLabel(i.assessment.verified_classification ?? i.assessment.classification)} (
                          {humanise(i.assessment.verified_eligibility ?? i.assessment.eligibility).toLowerCase()})
                        </span>
                        <span>·</span>
                        <span>{i.assessment.verification_status === "unverified" ? "not verified by a person" : `${i.assessment.verification_status} by a person`}</span>
                      </>
                    ) : (
                      <span>Not assessed</span>
                    )}
                    {i.decision_reason ? <span>· {i.decision_reason}</span> : null}
                    {i.decided_at ? (
                      <span>
                        · {humanise(i.decision)} <DateTime value={i.decided_at} />
                        {i.decided_by ? ` by ${names.get(i.decided_by) ?? "a member"}` : ""}
                      </span>
                    ) : null}
                  </div>
                  {open ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {canVerify && i.assessment && i.review_id ? (
                        <VerifyAssessmentDialog
                          assessment={{
                            id: i.assessment.id,
                            classification: i.assessment.classification,
                            verification_status: i.assessment.verification_status,
                            reasons: i.assessment.reasons,
                            evidence: i.assessment.evidence,
                            rating: i.rating,
                            text: i.review?.review_text ?? null,
                          }}
                        />
                      ) : null}
                      {canManage ? <OrderItemActions itemId={i.id} decision={i.decision} acceptable={i.acceptable} /> : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </SectionCard>
        }
        side={
          <>
            <SectionCard title="Ordered by" icon={UserRoundIcon}>
              <DetailGrid columns={2}>
                <DetailItem label="Name">{o.contact_name}</DetailItem>
                <DetailItem label="Role">{o.contact_role ?? "—"}</DetailItem>
                <DetailItem label="Email">
                  <a href={`mailto:${o.contact_email}`} className="break-all text-brand-link hover:underline">
                    {o.contact_email}
                  </a>
                </DetailItem>
                <DetailItem label="Phone">{o.contact_phone ?? "—"}</DetailItem>
              </DetailGrid>
              <p className="mt-3 flex items-start gap-2 text-xs text-foreground-lighter">
                <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                They confirmed they may act for the business. Verify that before work starts, as for any agreement.
              </p>
              {o.message ? (
                <div className="mt-3 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground-light">
                    <MessageSquareTextIcon className="size-3.5" /> Message
                  </div>
                  <p className="whitespace-pre-line text-sm">{o.message}</p>
                </div>
              ) : null}
            </SectionCard>
            <SectionCard title="Next steps" icon={HandshakeIcon}>
              <div className="flex flex-col items-start gap-2 text-sm">
                <Link href={`/businesses/${d.business.id}`} className="inline-flex items-center gap-1.5 text-brand-link hover:underline">
                  <Building2Icon className="size-4" /> Business
                </Link>
                {d.opportunity ? (
                  <Link href={`/opportunities/${d.opportunity.id}`} className="inline-flex items-center gap-1.5 text-brand-link hover:underline">
                    <FlagIcon className="size-4" /> Opportunity ({humanise(d.opportunity.status).toLowerCase()})
                  </Link>
                ) : null}
                {d.negotiation ? (
                  <Link href={`/negotiations/${d.negotiation.id}`} className="inline-flex items-center gap-1.5 text-brand-link hover:underline">
                    <HandshakeIcon className="size-4" /> Negotiation ({humanise(d.negotiation.status).toLowerCase()})
                  </Link>
                ) : d.conversation ? (
                  <Link href={`/inbox/${d.conversation.id}`} className="inline-flex items-center gap-1.5 text-brand-link hover:underline">
                    <MailIcon className="size-4" /> Conversation (start the negotiation there)
                  </Link>
                ) : (
                  <span className="text-xs text-foreground-lighter">No email conversation with this business yet.</span>
                )}
                {o.status === "accepted" ? (
                  <p className="text-xs text-foreground-lighter">
                    Accepted: verify the client&apos;s authority, then send the quote and agreement for the accepted reviews from the negotiation.
                  </p>
                ) : null}
                {!d.conversation && !d.negotiation ? (
                  <Button asChild size="sm" variant="outline">
                    <a href={`mailto:${o.contact_email}?subject=${encodeURIComponent(`Your order O-${o.order_number}`)}`}>
                      <MailIcon /> Email the client
                    </a>
                  </Button>
                ) : null}
              </div>
            </SectionCard>
            <SectionCard title="Record" icon={InboxIcon}>
              <Timeline items={record} />
              <p className="mt-3 break-all text-xs text-foreground-lighter">
                Sent from {o.client_ip ?? "an unknown address"}
                {o.client_user_agent ? ` · ${o.client_user_agent.slice(0, 80)}` : ""}
              </p>
            </SectionCard>
          </>
        }
      />
    </>
  );
}
