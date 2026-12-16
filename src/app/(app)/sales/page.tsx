import { MailIcon, MousePointerClickIcon, PercentIcon, ShoppingCartIcon, TagIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus, type Tone } from "@/components/common/status-badge";
import {
  fetchOfferEmails,
  fetchOrders,
  fetchVisits,
  ORDER_STATUS_LABELS,
  VISIT_STAGE_LABELS,
  VISIT_STAGES,
  type OrderListRow,
  type VisitRow,
  type VisitStage,
} from "@/lib/data/orders";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Offers" };

const n = (v: number) => v.toLocaleString("en-AU");

type Progress = "not_opened" | VisitStage;
const PROGRESS_LABELS: Record<Progress, string> = { not_opened: "Link not opened", ...VISIT_STAGE_LABELS };
const PROGRESS_TONES: Record<Progress, Tone> = {
  not_opened: "neutral",
  viewed: "info",
  selected: "info",
  details: "warning",
  ordered: "ok",
};

interface OfferRow {
  business_id: string;
  business_name: string;
  business_location: string;
  first_sent: string | null;
  sent: number;
  last_status: string;
  last_at: string;
  bounced: boolean;
  is_test: boolean;
  clicked: boolean;
  progress: Progress;
  order: OrderListRow | null;
}

/**
 * Offers: every business that was sent an offer email (a campaign message
 * with its personal order link), and how far it got: link opened, reviews
 * selected, details entered, ordered.
 */
export default async function OffersPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  if (!can(org, "campaigns.read")) return <AccessDenied permission="campaigns.read" />;
  const seesOrders = can(org, "orders.read");

  const client = await createClient();
  const [emails, visits, orders] = await Promise.all([
    fetchOfferEmails(client, org.organisation_id, { limit: 3000 }),
    seesOrders ? fetchVisits(client, org.organisation_id, { limit: 3000 }) : Promise.resolve([] as VisitRow[]),
    seesOrders ? fetchOrders(client, org.organisation_id, { limit: 1000 }) : Promise.resolve([] as OrderListRow[]),
  ]);

  const visitsBy = new Map<string, VisitRow[]>();
  for (const v of visits) visitsBy.set(v.business_id, [...(visitsBy.get(v.business_id) ?? []), v]);
  // Latest order per business (orders come newest first), ignoring cancelled ones.
  const orderBy = new Map<string, OrderListRow>();
  for (const o of orders) if (o.status !== "cancelled" && !orderBy.has(o.business_id)) orderBy.set(o.business_id, o);

  const grouped = new Map<string, typeof emails>();
  for (const m of emails) if (m.business_id) grouped.set(m.business_id, [...(grouped.get(m.business_id) ?? []), m]);

  const offers: OfferRow[] = [];
  for (const [businessId, list] of grouped) {
    const sentTimes = list.flatMap((m) => (m.sent_at ? [m.sent_at] : []));
    const latest = list[0]!; // newest first
    const businessVisits = visitsBy.get(businessId) ?? [];
    const order = orderBy.get(businessId) ?? null;
    const furthest = businessVisits.reduce<VisitStage | null>(
      (best, v) => (best === null || VISIT_STAGES.indexOf(v.stage) > VISIT_STAGES.indexOf(best) ? v.stage : best),
      null,
    );
    const progress: Progress = order ? "ordered" : (furthest ?? "not_opened");
    offers.push({
      business_id: businessId,
      business_name: latest.business_name,
      business_location: latest.business_location,
      first_sent: sentTimes.length > 0 ? sentTimes.reduce((a, b) => (a < b ? a : b)) : null,
      sent: sentTimes.length,
      last_status: latest.status,
      last_at: latest.sent_at ?? latest.created_at,
      bounced: list.some((m) => m.bounced_at !== null),
      is_test: list.every((m) => m.is_test),
      clicked: businessVisits.some((v) => v.source === "email"),
      progress,
      order,
    });
  }

  const sentOffers = offers.filter((o) => o.sent > 0);
  const opened = sentOffers.filter((o) => o.clicked || o.progress !== "not_opened").length;
  const ordered = sentOffers.filter((o) => o.order !== null).length;
  const conversion = sentOffers.length > 0 ? (ordered / sentOffers.length) * 100 : null;

  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    { label: "Offers sent", value: n(sentOffers.length), icon: MailIcon, tone: "brand", hint: `${n(offers.length)} businesses with an offer email` },
    {
      label: "Opened the link",
      value: n(opened),
      icon: MousePointerClickIcon,
      tone: "info",
      hint: seesOrders ? "Visited their personal order page" : "Needs the orders permission",
    },
    { label: "Ordered", value: n(ordered), icon: ShoppingCartIcon, tone: "rating", hint: "Placed an order after the offer" },
    {
      label: "Conversion",
      value: conversion === null ? "—" : `${conversion.toLocaleString("en-AU", { maximumFractionDigits: 1 })}%`,
      icon: PercentIcon,
      tone: "default",
      hint: "Orders per offer sent",
    },
  ];

  const tableRows: DataRow[] = offers.map((o) => ({
    id: o.business_id,
    search: `${o.business_name} ${o.business_location} ${o.order?.order_label ?? ""} ${PROGRESS_LABELS[o.progress]}`,
    facets: { progress: o.progress, delivery: o.bounced ? "bounced" : o.last_status, test: o.is_test ? "test" : "real" },
    sort: {
      business: o.business_name,
      first: o.first_sent,
      sent: o.sent,
      last: o.last_at,
      progress: o.progress === "not_opened" ? 0 : VISIT_STAGES.indexOf(o.progress) + 1,
      order: o.order?.order_number ?? null,
    },
    export: {
      business: o.business_name,
      delivery: o.bounced ? "Bounced" : humanise(o.last_status),
      progress: PROGRESS_LABELS[o.progress],
      order: o.order?.order_label ?? null,
    },
    cells: {
      business: (
        <div className="min-w-0">
          <Link href={`/businesses/${o.business_id}`} className="font-medium text-brand-link hover:underline">
            {o.business_name}
          </Link>
          <div className="flex flex-wrap items-center gap-1 text-xs text-foreground-lighter">
            {o.business_location || null}
            {o.is_test ? <StatusBadge tone="info">Test</StatusBadge> : null}
          </div>
        </div>
      ),
      first: o.first_sent ? <DateTime value={o.first_sent} relative={false} /> : <span className="text-xs text-foreground-lighter">Not sent yet</span>,
      sent: <span className="tabular-nums">{n(o.sent)}</span>,
      delivery: o.bounced ? (
        <StatusBadge tone="critical">Bounced</StatusBadge>
      ) : (
        <StatusBadge tone={toneForStatus(o.last_status)}>{humanise(o.last_status)}</StatusBadge>
      ),
      last: <DateTime value={o.last_at} />,
      progress: <StatusBadge tone={PROGRESS_TONES[o.progress]}>{PROGRESS_LABELS[o.progress]}</StatusBadge>,
      order: o.order ? (
        <div className="min-w-0 text-xs">
          <Link href={`/businesses/${o.business_id}?order=${o.order.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
            {o.order.order_label}
          </Link>
          <div className="text-foreground-lighter">{ORDER_STATUS_LABELS[o.order.status] ?? humanise(o.order.status)}</div>
        </div>
      ) : (
        <span className="text-xs text-foreground-lighter">—</span>
      ),
    },
  }));

  const deliveryStatuses = [...new Set(offers.map((o) => (o.bounced ? "bounced" : o.last_status)))].sort();

  return (
    <>
      <PageHeader
        title="Offers"
        description="Businesses sent an offer email with their personal order link, and how far each got. Offers go out through campaigns only to leads with a lawful basis to contact; a public email address alone is not consent."
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <DataTable
        noun="offers"
        searchPlaceholder="Business, place or order number"
        defaultSort={{ key: "last", dir: "desc" }}
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "first", header: "First offer", sortable: true, format: "date", hideBelow: "md" },
          { key: "sent", header: "Emails", align: "right", sortable: true, format: "count", hideBelow: "lg" },
          { key: "delivery", header: "Email status" },
          { key: "last", header: "Last email", sortable: true, format: "date", hidden: true },
          { key: "progress", header: "Progress", sortable: true },
          { key: "order", header: "Order", sortable: true },
        ]}
        facets={[
          {
            key: "progress",
            label: "Progress",
            allLabel: "Any progress",
            options: (["not_opened", ...VISIT_STAGES] as Progress[]).map((p) => ({ value: p, label: PROGRESS_LABELS[p] })),
          },
          ...(deliveryStatuses.length > 1
            ? [{ key: "delivery", label: "Email status", allLabel: "Any email status", options: deliveryStatuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          ...(offers.some((o) => o.is_test) && offers.some((o) => !o.is_test)
            ? [
                {
                  key: "test",
                  label: "Test",
                  allLabel: "Test and real",
                  options: [
                    { value: "real", label: "Real" },
                    { value: "test", label: "Test" },
                  ],
                },
              ]
            : []),
        ]}
        rows={tableRows}
        empty={
          <EmptyState
            icon={TagIcon}
            title="No offers sent yet"
            description={
              <>
                Offers are sent by campaigns to qualified leads. Start one under{" "}
                <Link href="/email/campaigns" className="text-brand-link hover:underline">
                  Campaigns
                </Link>
                .
              </>
            }
          />
        }
      />
    </>
  );
}
