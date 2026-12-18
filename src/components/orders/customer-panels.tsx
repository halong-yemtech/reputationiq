import {
  BadgeCheckIcon,
  CheckIcon,
  FileTextIcon,
  FlagIcon,
  HistoryIcon,
  LandmarkIcon,
  MailIcon,
  MapPinIcon,
  MegaphoneIcon,
  PhoneIcon,
  ShoppingCartIcon,
  StickyNoteIcon,
  UserIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { DateTime } from "@/components/common/date-time";
import { SectionCard, Timeline } from "@/components/common/detail";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { LetterPreviewButton } from "@/components/orders/letter-preview";
import { AddNoteForm, CreateAuthorisationButton } from "@/components/orders/order-workflow";
import {
  formatBilling,
  ITEM_STATUS_LABELS,
  VISIT_SOURCE_LABELS,
  VISIT_STAGE_LABELS,
  type BusinessEmail,
  type BusinessNoteRow,
  type GoogleReport,
  type LeadCallRow,
  type OrderDocument,
  type OrderItem,
  type OrderListRow,
  type VisitRow,
} from "@/lib/data/orders";
import { LEAD_CALL_OUTCOME_LABELS } from "@/lib/validation/schemas";

/*
 * The side of the customer file: who the customer is, how they found the
 * order page (marketing), their documents and everything that happened, in
 * one history.
 */

function formatAbn(abn: string): string {
  return abn.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4");
}

export function CustomerContactCard({
  order,
  businessPhone,
  website,
}: {
  order: Pick<OrderListRow, "contact_name" | "contact_email" | "contact_phone" | "billing" | "abn"> | null;
  businessPhone: string | null;
  website: string | null;
}) {
  const billing = order ? formatBilling(order.billing) : "";
  const rows: { icon: LucideIcon; label: string; value: ReactNode }[] = order
    ? [
        { icon: UserIcon, label: "Name", value: order.contact_name },
        {
          icon: MailIcon,
          label: "Email",
          value: (
            <a href={`mailto:${order.contact_email}`} className="break-all text-brand-link hover:underline">
              {order.contact_email}
            </a>
          ),
        },
        {
          icon: PhoneIcon,
          label: "Phone",
          value: order.contact_phone ? (
            <a href={`tel:${order.contact_phone.replace(/[^0-9+]/g, "")}`} className="font-mono text-brand-link hover:underline">
              {order.contact_phone}
            </a>
          ) : (
            "—"
          ),
        },
        { icon: MapPinIcon, label: "Billing address", value: billing || "—" },
        { icon: LandmarkIcon, label: "ABN", value: order.abn ? <span className="font-mono">{formatAbn(order.abn)}</span> : "—" },
      ]
    : [
        { icon: PhoneIcon, label: "Business phone", value: businessPhone ? <span className="font-mono">{businessPhone}</span> : "—" },
        { icon: MailIcon, label: "Website", value: website ?? "—" },
      ];
  return (
    <SectionCard
      title="Contact"
      icon={UserIcon}
      description={order ? "As the customer gave them with the order." : "From the business listing. Listing details are not consent to contact."}
    >
      <dl className="space-y-2.5 text-sm">
        {rows.map((r) => (
          <div key={r.label} className="flex gap-2.5">
            <r.icon className="mt-0.5 size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
            <div className="min-w-0">
              <dt className="text-xs text-foreground-lighter">{r.label}</dt>
              <dd className="text-foreground">{r.value}</dd>
            </div>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}

/** How the business came to the order page: offer emails and visits. */
export function MarketingCard({ visits, emails }: { visits: readonly VisitRow[] | null; emails: readonly BusinessEmail[] | null }) {
  const offers = (emails ?? []).filter((e) => e.kind === "campaign");
  const sent = offers.filter((e) => e.sent_at);
  const lastSent = sent.reduce<string | null>((max, e) => (!max || (e.sent_at ?? "") > max ? e.sent_at : max), null);
  return (
    <SectionCard title="Marketing" icon={MegaphoneIcon} description="Offer emails and visits to the business's personal order page.">
      <div className="space-y-3 text-sm">
        {emails !== null ? (
          <div className="flex items-start gap-2.5">
            <MailIcon className="mt-0.5 size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
            <div>
              <div className="text-foreground">
                {sent.length === 0 ? "No offer email sent" : `${sent.length} offer email${sent.length === 1 ? "" : "s"} sent`}
              </div>
              {lastSent ? (
                <div className="text-xs text-foreground-lighter">
                  Last <DateTime value={lastSent} />
                </div>
              ) : null}
              {offers.some((e) => e.bounced_at) ? <StatusBadge tone="critical">Bounced</StatusBadge> : null}
            </div>
          </div>
        ) : null}
        {visits !== null ? (
          visits.length === 0 ? (
            <p className="text-xs text-foreground-lighter">No visits to the order page yet.</p>
          ) : (
            <ul className="space-y-2">
              {visits.slice(0, 6).map((v) => (
                <li key={v.id} className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-foreground">{VISIT_STAGE_LABELS[v.stage]}</div>
                    <div className="text-xs text-foreground-lighter">
                      {VISIT_SOURCE_LABELS[v.source] ?? humanise(v.source)} · {v.view_count} view{v.view_count === 1 ? "" : "s"}
                      {v.selected_count > 0 ? ` · ${v.selected_count} selected` : ""} · <DateTime value={v.last_seen_at} />
                    </div>
                  </div>
                  {v.is_test ? <StatusBadge tone="neutral">Test</StatusBadge> : null}
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </SectionCard>
  );
}

export function DocumentsCard({
  base,
  token,
  orderId,
  orderLabel,
  documents,
  canManage,
}: {
  base: string | null;
  token: string;
  orderId: string;
  orderLabel: string;
  documents: readonly OrderDocument[];
  canManage: boolean;
}) {
  const docs = [
    { label: "Order confirmation", path: "confirmation" },
    { label: "Google authorisation", path: "authorization" },
  ];
  const letter = documents.find((d) => d.kind === "authorisation") ?? null;
  return (
    <SectionCard
      title="Documents"
      icon={FileTextIcon}
      description="The letter of authorisation the business granted with the order, kept as made. Printable copies are on the website, behind the order's private status link."
    >
      <div className="space-y-3 text-sm">
        <div>
          {letter ? (
            <>
              <LetterPreviewButton orderId={orderId} orderLabel={orderLabel} fileName={letter.file_name}>
                <FileTextIcon className="size-3.5" aria-hidden /> Letter of authorisation (PDF)
              </LetterPreviewButton>
              <div className="mt-0.5 text-xs text-foreground-lighter">
                Made <DateTime value={letter.created_at} />
                {letter.created_via === "staff" ? " by staff" : ""} · {Math.max(1, Math.round(letter.byte_size / 1024))} KB ·{" "}
                <a href={`/api/orders/${orderId}/authorisation?download=1`} className="hover:underline">
                  Download
                </a>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="inline-flex items-center gap-1.5 font-medium text-foreground-light">
                  <FileTextIcon className="size-3.5" aria-hidden /> Letter of authorisation (PDF)
                </div>
                <div className="mt-0.5 text-xs text-foreground-lighter">Not made yet. The worker makes it right after the order.</div>
              </div>
              {canManage ? <CreateAuthorisationButton orderId={orderId} /> : null}
            </div>
          )}
        </div>
        {base ? (
          <ul className="space-y-1.5 border-t pt-3">
            {docs.map((d) => (
              <li key={d.path}>
                <a
                  href={`${base}/status/${token}/${d.path}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-brand-link hover:underline"
                >
                  <FileTextIcon className="size-3.5" aria-hidden /> {d.label}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-t pt-3 text-foreground-lighter">Set the website address in Settings → Email to open the website copies.</p>
        )}
      </div>
    </SectionCard>
  );
}

const EMAIL_KIND_LABELS = (e: BusinessEmail) =>
  e.kind === "campaign" ? "Offer email" : e.invoice_id ? "Invoice email" : e.order_id ? "Order email" : e.kind === "test" ? "Test email" : "Email";

/** Calls, notes, emails and order milestones, newest first. */
export function HistoryCard({
  businessId,
  calls,
  notes,
  emails,
  orders,
  reports,
  items,
  names,
  canNote,
}: {
  businessId: string;
  calls: readonly LeadCallRow[];
  notes: readonly BusinessNoteRow[];
  emails: readonly BusinessEmail[];
  orders: readonly Pick<OrderListRow, "id" | "order_label" | "created_at" | "item_count">[];
  reports: readonly GoogleReport[];
  items: readonly OrderItem[];
  names: Record<string, string>;
  canNote: boolean;
}) {
  const by = (id: string | null) => (id && names[id] ? ` · ${names[id]}` : "");
  type Entry = { id: string; at: string; title: ReactNode; meta?: ReactNode; body?: ReactNode; icon: LucideIcon; tone?: "default" | "brand" | "warning" | "critical" };
  const entries: Entry[] = [
    ...calls.map(
      (c): Entry => ({
        id: `call-${c.id}`,
        at: c.called_at,
        icon: PhoneIcon,
        tone: c.outcome === "callback" ? "warning" : "default",
        title: `Call: ${LEAD_CALL_OUTCOME_LABELS[c.outcome]}`,
        meta: (
          <>
            <DateTime value={c.called_at} />
            {by(c.called_by)}
            {c.callback_at ? (
              <>
                {" "}
                · call back <DateTime value={c.callback_at} relative={false} />
              </>
            ) : null}
          </>
        ),
        body: c.note ? <span className="text-xs whitespace-pre-line">{c.note}</span> : undefined,
      }),
    ),
    ...notes.map(
      (n): Entry => ({
        id: `note-${n.id}`,
        at: n.created_at,
        icon: StickyNoteIcon,
        title: "Note",
        meta: (
          <>
            <DateTime value={n.created_at} />
            {by(n.created_by)}
          </>
        ),
        body: <span className="text-xs whitespace-pre-line">{n.body}</span>,
      }),
    ),
    ...emails.map(
      (e): Entry => ({
        id: `email-${e.id}`,
        at: e.sent_at ?? e.created_at,
        icon: MailIcon,
        tone: e.bounced_at ? "critical" : "default",
        title: (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {EMAIL_KIND_LABELS(e)}
            {e.subject ? <span className="text-foreground-light">· {e.subject}</span> : null}
          </span>
        ),
        meta: (
          <>
            <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge> {e.to_address} ·{" "}
            <DateTime value={e.sent_at ?? e.created_at} />
          </>
        ),
      }),
    ),
    ...orders.map(
      (o): Entry => ({
        id: `order-${o.id}`,
        at: o.created_at,
        icon: ShoppingCartIcon,
        tone: "brand",
        title: `Order ${o.order_label}: ${o.item_count} review${o.item_count === 1 ? "" : "s"}`,
        meta: <DateTime value={o.created_at} />,
      }),
    ),
    ...reports.map(
      (r): Entry => ({
        id: `report-${r.id}`,
        at: r.reported_at,
        icon: FlagIcon,
        title: `Reported to Google (part ${r.part})`,
        meta: (
          <>
            <DateTime value={r.reported_at} />
            {by(r.reported_by)}
          </>
        ),
      }),
    ),
    ...items
      .filter((i) => i.outcome_at)
      .map(
        (i): Entry => ({
          id: `outcome-${i.id}`,
          at: i.outcome_at!,
          icon: i.status === "removed" ? BadgeCheckIcon : CheckIcon,
          tone: i.status === "removed" ? "brand" : "default",
          title: `Google's decision: ${ITEM_STATUS_LABELS[i.status]}`,
          meta: (
            <>
              {i.rating}★ by {i.author_label ?? "anonymous"} · <DateTime value={i.outcome_at} />
            </>
          ),
        }),
      ),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  return (
    <SectionCard title="History" icon={HistoryIcon} description="Calls, notes, emails and order milestones, newest first.">
      <div className="space-y-4">
        {canNote ? <AddNoteForm businessId={businessId} /> : null}
        {entries.length === 0 ? (
          <p className="text-sm text-foreground-lighter">Nothing yet.</p>
        ) : (
          <Timeline items={entries.slice(0, 60)} />
        )}
      </div>
    </SectionCard>
  );
}
