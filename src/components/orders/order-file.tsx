import {
  CalendarIcon,
  FlagIcon,
  HashIcon,
  ListChecksIcon,
  ReceiptTextIcon,
  ShoppingCartIcon,
  StarIcon,
  TagIcon,
  WalletIcon,
} from "lucide-react";
import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { StarRating } from "@/components/common/star-rating";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { formatIsoDate } from "@/components/finance/format";
import { AuthorisationBadge } from "@/components/orders/authorisation-badge";
import { GoogleEmailList } from "@/components/orders/google-email-list";
import {
  ItemStatusBadge,
  NextStepBadge,
  OrderProgress,
  OrderStatusBadge,
  reachedSteps,
  TestBadge,
} from "@/components/orders/order-status";
import {
  CancelOrderButton,
  CopyButton,
  GoogleReferenceButton,
  GoogleReportDialog,
  InvoiceOrderButton,
  ReviewDecision,
  ReviewOutcomeDialog,
} from "@/components/orders/order-workflow";
import { reportedItemsOf, type GoogleEmails, type GoogleOpenReport } from "@/lib/data/google-emails";
import { nextStep, type OrderFile, type OrderItem } from "@/lib/data/orders";
import { classificationLabel } from "@/lib/intelligence/classification";
import { formatAudCents } from "@/lib/money";
import { GOOGLE_REPORT_CHANNEL_LABELS } from "@/lib/validation/schemas";

/*
 * One order in the customer file: where it stands, the reviews ordered with
 * their decisions, the reports to Google, and the invoices. Actions appear
 * only to members with the permission; the database checks it again.
 */

export interface OrderPermissions {
  manageOrders: boolean;
  report: boolean;
  verify: boolean;
  invoices: boolean;
  manageInvoices: boolean;
}

const UNPAID = new Set(["issued", "sent", "partially_paid", "overdue", "disputed"]);

const channelLabel = (c: string) => GOOGLE_REPORT_CHANNEL_LABELS[c as keyof typeof GOOGLE_REPORT_CHANNEL_LABELS] ?? humanise(c);

export function itemLabel(i: Pick<OrderItem, "rating" | "author_label" | "published_at">): string {
  const date = new Date(i.published_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  return `${i.rating}★ review by ${i.author_label ?? "an anonymous reviewer"}, ${date}`;
}

export function OrderSummaryCard({
  file,
  statusUrl,
  can,
}: {
  file: OrderFile;
  statusUrl: string | null;
  can: OrderPermissions;
}) {
  const { order, counts, invoices } = file;
  const unpaid = invoices.filter((i) => UNPAID.has(i.status)).length;
  const step = nextStep(order.status, counts, unpaid);
  const costSoFar = counts.removed * order.unit_price_cents;
  const open = order.status === "received" || order.status === "accepted";
  const nothingReported = counts.reported + counts.removed + counts.stays_online === 0;
  return (
    <SectionCard
      title={`Order ${order.order_label}`}
      icon={ShoppingCartIcon}
      description={
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <OrderStatusBadge status={order.status} />
          {open ? <NextStepBadge step={step} /> : null}
          {order.is_test ? <TestBadge /> : null}
          <AuthorisationBadge order={order} />
        </span>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {statusUrl ? <CopyButton value={statusUrl} label="Copy status link" /> : null}
          {can.manageOrders && open && nothingReported ? <CancelOrderButton orderId={order.id} /> : null}
        </div>
      }
    >
      <div className="space-y-5">
        {order.status === "declined" || order.status === "cancelled" ? (
          <p className="text-sm text-foreground-light">
            {order.status === "declined" ? "Declined" : "Cancelled"}
            {order.decided_at ? (
              <>
                {" "}
                <DateTime value={order.decided_at} />
              </>
            ) : null}
            {order.decision_reason ? `: ${order.decision_reason}` : "."} The customer is not charged.
          </p>
        ) : (
          <OrderProgress reached={reachedSteps(counts, invoices)} />
        )}
        <DetailGrid columns={4}>
          <DetailItem label="Ordered" icon={CalendarIcon}>
            <DateTime value={order.created_at} />
          </DetailItem>
          <DetailItem label="Reviews ordered" icon={StarIcon}>
            <span className="tabular-nums">{order.item_count}</span>
          </DetailItem>
          <DetailItem label="Price per removal" icon={TagIcon}>
            <span className="tabular-nums">{formatAudCents(order.unit_price_cents)}</span>
          </DetailItem>
          <DetailItem label="Cost so far" icon={WalletIcon}>
            <span className="tabular-nums">{formatAudCents(costSoFar)}</span>
            <div className="text-xs text-foreground-lighter">
              {counts.removed} removed · charged only for removed reviews
            </div>
          </DetailItem>
        </DetailGrid>
      </div>
    </SectionCard>
  );
}

export function OrderedReviewsCard({ file, can }: { file: OrderFile; can: OrderPermissions }) {
  const { order, items } = file;
  const open = order.status === "received" || order.status === "accepted";
  return (
    <SectionCard
      title="Reviews ordered"
      icon={ListChecksIcon}
      description="Approve only reviews that appear to breach a Google policy; decline the rest with a reason. The customer pays only for reviews Google removes."
    >
      {items.length === 0 ? (
        <EmptyState icon={StarIcon} title="No reviews on this order" className="py-8" />
      ) : (
        <ul className="-my-1 divide-y">
          {items.map((i) => {
            const suggested = i.review?.assessment ? (i.review.assessment.verified_classification ?? i.review.assessment.classification) : null;
            return (
              <li key={i.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StarRating value={i.rating} precision={0} size="xs" />
                    <span className="text-xs text-foreground-lighter">
                      {i.author_label ?? "Anonymous"} · <DateTime value={i.published_at} relative={false} />
                    </span>
                    <ItemStatusBadge status={i.status} />
                    {i.flagged ? <StatusBadge tone="info">Good candidate</StatusBadge> : null}
                  </div>
                  {i.review?.review_text ? (
                    <p className="line-clamp-4 text-sm whitespace-pre-line text-foreground-light">{i.review.review_text}</p>
                  ) : (
                    <p className="text-xs text-foreground-lighter">
                      {i.review ? "This review has no text." : "The review's text is no longer kept (or you cannot read reviews)."}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-foreground-lighter">
                    {i.policy_key ? <span>Policy: {classificationLabel(i.policy_key)}</span> : null}
                    {!i.policy_key && suggested ? <span>Assessment: {classificationLabel(suggested)}</span> : null}
                    {i.decision_reason ? <span>Note: {i.decision_reason}</span> : null}
                    {i.reported_at ? (
                      <span>
                        Reported <DateTime value={i.reported_at} />
                      </span>
                    ) : null}
                    {i.outcome_at ? (
                      <span>
                        Google decided <DateTime value={i.outcome_at} />
                        {i.outcome_basis ? ` (${humanise(i.outcome_basis)})` : ""}
                      </span>
                    ) : null}
                  </div>
                  {i.outcome_note ? <p className="text-xs text-foreground-light">{i.outcome_note}</p> : null}
                  {i.status === "reported" && i.review?.last_observation === "not_returned" ? (
                    <p className="text-xs text-warning">
                      Not returned by the last listing check. That alone is not a removal: record Google&apos;s decision or the
                      customer&apos;s confirmation.
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                  {can.manageOrders && open && (i.status === "pending" || i.status === "approved" || i.status === "declined") ? (
                    <ReviewDecision itemId={i.id} status={i.status} suggestedPolicy={suggested} />
                  ) : null}
                  {can.verify && i.status === "reported" ? <ReviewOutcomeDialog itemId={i.id} label={itemLabel(i)} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

export function GoogleReportsCard({
  file,
  can,
  names,
  googleEmails = null,
}: {
  file: OrderFile;
  can: OrderPermissions;
  names: Record<string, string>;
  /** Google's emails matched to this order (null before that migration, or without the list). */
  googleEmails?: GoogleEmails | null;
}) {
  const { order, items, reports } = file;
  const approved = items.filter((i) => i.status === "approved");
  const canReport = can.report && order.status === "accepted" && approved.length > 0;
  const emails = googleEmails?.emails ?? [];
  const waitingItems = googleEmails ? reportedItemsOf(googleEmails, order.id) : [];
  const emailCan = { verify: can.verify, manage: can.manageOrders, report: can.report };
  const toConfirm = emails.filter((e) => e.status === "pending").length;
  const unassigned = emails.filter((e) => !e.report || !reports.some((r) => r.id === e.report?.id));
  // An email can be moved to another part of this order (open orders only).
  const parts: GoogleOpenReport[] =
    order.status === "accepted"
      ? reports.map((r) => ({
          id: r.id,
          order_id: order.id,
          order_label: order.order_label,
          business_name: null,
          part: r.part,
          channel: r.channel,
          google_reference: r.google_reference,
          reported_at: r.reported_at,
          waiting: items.filter((i) => i.report_id === r.id && i.status === "reported").length,
        }))
      : [];
  return (
    <SectionCard
      title="Reports to Google"
      icon={FlagIcon}
      description={
        <>
          Report approved reviews yourself through Google&apos;s own forms, then record each part here with Google&apos;s reference.
          {toConfirm > 0 ? (
            <>
              {" "}
              <Link href="/cases/google-emails" className="font-medium text-warning hover:underline">
                {toConfirm} Google email{toConfirm === 1 ? "" : "s"} to confirm
              </Link>
              .
            </>
          ) : null}
        </>
      }
      actions={canReport ? <GoogleReportDialog orderId={order.id} items={approved.map((i) => ({ id: i.id, label: itemLabel(i) }))} /> : null}
    >
      {reports.length === 0 ? (
        <p className="text-sm text-foreground-lighter">
          {approved.length > 0 ? `${approved.length} approved review${approved.length === 1 ? "" : "s"} to report.` : "Nothing reported yet."}
        </p>
      ) : (
        <ul className="-my-1 divide-y">
          {reports.map((r) => {
            const inPart = items.filter((i) => i.report_id === r.id);
            return (
              <li key={r.id} className="space-y-1.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">
                    <span className="font-medium text-foreground">Part {r.part}</span>
                    <span className="text-foreground-lighter"> · {channelLabel(r.channel)}</span>
                  </div>
                  {can.report ? <GoogleReferenceButton reportId={r.id} current={r.google_reference} /> : null}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-foreground-lighter">
                  <span>
                    Reported <DateTime value={r.reported_at} />
                    {r.reported_by && names[r.reported_by] ? ` by ${names[r.reported_by]}` : ""}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <HashIcon className="size-3" aria-hidden />
                    {r.google_reference ? <span className="font-mono text-foreground-light">{r.google_reference}</span> : "No Google reference yet"}
                  </span>
                </div>
                {r.note ? <p className="text-xs text-foreground-light">{r.note}</p> : null}
                <ul className="space-y-1">
                  {inPart.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-foreground-light">{itemLabel(i)}</span>
                      <ItemStatusBadge status={i.status} />
                    </li>
                  ))}
                </ul>
                <GoogleEmailList
                  className="pt-1"
                  emails={emails.filter((e) => e.report?.id === r.id)}
                  items={waitingItems}
                  reports={parts}
                  can={emailCan}
                />
              </li>
            );
          })}
        </ul>
      )}
      {unassigned.length > 0 ? (
        <div className="mt-3 space-y-1.5 border-t pt-3">
          <p className="text-xs font-medium text-foreground-light">Google&apos;s emails about this order, not tied to one part</p>
          <GoogleEmailList emails={unassigned} items={waitingItems} reports={parts} can={emailCan} />
        </div>
      ) : null}
    </SectionCard>
  );
}

export function OrderInvoicesCard({ file, can }: { file: OrderFile; can: OrderPermissions }) {
  const { order, invoices, counts } = file;
  return (
    <SectionCard
      title="Invoice and payment"
      icon={ReceiptTextIcon}
      description="Removed reviews are invoiced at the order's price; reviews that stay online are free."
      actions={can.manageInvoices ? <InvoiceOrderButton orderId={order.id} count={counts.uninvoiced} /> : null}
    >
      {!can.invoices ? (
        <p className="text-sm text-foreground-lighter">You cannot see invoices.</p>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-foreground-lighter">
          {counts.uninvoiced > 0
            ? `${counts.uninvoiced} removed review${counts.uninvoiced === 1 ? "" : "s"} waiting for an invoice. One is drafted automatically after the billing waiting period, or create it now.`
            : "No invoice yet. Nothing is charged until Google removes a review."}
        </p>
      ) : (
        <ul className="-my-1 divide-y">
          {invoices.map((i) => {
            const outstanding = i.status === "draft" || i.status === "cancelled" ? null : i.total_cents - i.paid_cents;
            return (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <Link href={`/invoices/${i.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
                    {i.number_label ?? "Draft invoice"}
                  </Link>
                  <div className="text-xs text-foreground-lighter">
                    {i.issue_date ? `Issued ${formatIsoDate(i.issue_date)}` : "Not issued"}
                    {i.due_date ? ` · due ${formatIsoDate(i.due_date)}` : ""}
                    {i.payment_reference ? ` · ref ${i.payment_reference}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right text-xs">
                    <div className="text-sm text-foreground tabular-nums">{formatAudCents(i.total_cents)}</div>
                    {outstanding !== null && outstanding > 0 ? (
                      <div className="text-foreground-lighter tabular-nums">{formatAudCents(outstanding)} outstanding</div>
                    ) : null}
                  </div>
                  <StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
