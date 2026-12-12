import {
  ArchiveIcon,
  BadgeCheckIcon,
  BadgeDollarSignIcon,
  CircleDollarSignIcon,
  CopyIcon,
  HourglassIcon,
  LayersIcon,
  SendIcon,
  SparklesIcon,
  ThumbsDownIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchQuotations } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { bpsToPercent } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Quotations" };

const STATUSES = ["all", "sent", "accepted", "declined", "expired", "superseded"] as const;
const STATUS_ICONS: Record<(typeof STATUSES)[number], LucideIcon> = {
  all: LayersIcon,
  sent: SendIcon,
  accepted: BadgeCheckIcon,
  declined: ThumbsDownIcon,
  expired: HourglassIcon,
  superseded: CopyIcon,
};
const n = (v: number) => v.toLocaleString("en-AU");

export default async function QuotationsPage(props: PageProps<"/quotations">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "pricing.read")) return <AccessDenied permission="pricing.read" />;
  const raw = String((await props.searchParams).status ?? "all");
  const status = (STATUSES as readonly string[]).includes(raw) ? (raw as (typeof STATUSES)[number]) : "all";
  const rows = await fetchQuotations(await createClient(), org.organisation_id, status === "all" ? undefined : status);

  const total = rows.reduce((s, q) => s + q.total_cents, 0);
  const accepted = rows.filter((q) => q.status === "accepted");
  const acceptedValue = accepted.reduce((s, q) => s + q.total_cents, 0);
  const special = rows.filter((q) => q.special_price).length;
  const fromAi = rows.filter((q) => q.source === "ai").length;
  const statuses = [...new Set(rows.map((q) => q.status))].sort();

  const tableRows: DataRow[] = rows.map((q) => ({
    id: q.id,
    search: `Q-${q.quote_number} ${q.quote_number} ${q.business_name} ${humanise(q.status)} ${q.special_reason ?? ""}`,
    facets: { status: q.status, source: q.source, special: q.special_price ? "special" : "standard" },
    sort: {
      quote: q.quote_number,
      business: q.business_name,
      price: q.unit_price_cents,
      quantity: q.quantity,
      discount: q.discount_bps,
      subtotal: q.subtotal_cents,
      gst: q.gst_cents,
      total: q.total_cents,
      status: q.status,
      valid: q.valid_until,
      created: q.created_at,
    },
    export: { quote: `Q-${q.quote_number}`, status: humanise(q.status) },
    cells: {
      quote: (
        <div>
          <span className="inline-flex items-center gap-2">
            <span className="font-medium text-foreground tabular-nums">Q-{q.quote_number}</span>
            <SyntheticBadge synthetic={q.is_synthetic} />
          </span>
          <div className="text-xs text-foreground-lighter">
            {q.source === "ai" ? "AI (approved option)" : "Staff"}
            {q.special_price ? " · special price" : ""}
          </div>
        </div>
      ),
      business: (
        <div className="max-w-64 whitespace-normal">
          <Link href={`/negotiations/${q.negotiation_id}`} className="text-foreground hover:text-brand-link hover:underline">
            {q.business_name}
          </Link>
        </div>
      ),
      price: (
        <div className="tabular-nums">
          {q.quantity} × {formatAud(q.unit_price_cents)}
          {q.discount_bps > 0 ? <div className="text-xs text-foreground-lighter">{bpsToPercent(q.discount_bps)}% off</div> : null}
        </div>
      ),
      quantity: <span className="tabular-nums">{n(q.quantity)}</span>,
      discount: <span className="tabular-nums">{q.discount_bps > 0 ? `${bpsToPercent(q.discount_bps)}%` : "—"}</span>,
      subtotal: <span className="tabular-nums">{formatAud(q.subtotal_cents)}</span>,
      gst: <span className="tabular-nums">{formatAud(q.gst_cents)}</span>,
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
      <PageHeader
        title="Quotations"
        description="Every quote sent, with the pricing version it used. Amounts are estimates: customers pay only for reviews whose removal is verified."
      />
      <ViewTabs
        label="Quotation status"
        value={status}
        tabs={STATUSES.map((s) => ({
          value: s,
          label: s === "all" ? "All" : humanise(s),
          icon: STATUS_ICONS[s],
          href: s === "all" ? "/quotations" : `/quotations?status=${s}`,
        }))}
      />
      <StatCardGrid>
        <StatCard
          label="Quotes"
          value={n(rows.length)}
          icon={BadgeDollarSignIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : `${n(fromAi)} from AI-approved options`}
        />
        <StatCard label="Quoted value" value={formatAud(total)} icon={CircleDollarSignIcon} tone="info" hint="Estimate, incl. GST" />
        <StatCard label="Accepted" value={n(accepted.length)} icon={BadgeCheckIcon} tone="brand" hint={`${formatAud(acceptedValue)} incl. GST`} />
        <StatCard
          label="Special prices"
          value={n(special)}
          icon={SparklesIcon}
          tone={special > 0 ? "warning" : "default"}
          hint="Outside the computed options"
        />
      </StatCardGrid>
      <DataTable
        noun="quotes"
        searchPlaceholder="Quote number or business"
        columns={[
          { key: "quote", header: "Quote", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "price", header: "Price", hideBelow: "lg", format: "aud_cents" },
          { key: "quantity", header: "Reviews", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "discount", header: "Discount", align: "right", format: "bps", hidden: true },
          { key: "subtotal", header: "Subtotal", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "gst", header: "GST", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "total", header: "Total incl. GST", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "status", header: "Status", sortable: true },
          { key: "valid", header: "Valid until", sortable: true, hideBelow: "md", format: "date" },
          { key: "created", header: "Created", format: "date", hidden: true },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          {
            key: "source",
            label: "Source",
            allLabel: "AI and staff",
            options: [
              { value: "ai", label: "AI (approved option)" },
              { value: "staff", label: "Staff" },
            ],
          },
          {
            key: "special",
            label: "Price",
            allLabel: "Any price",
            options: [
              { value: "standard", label: "Computed option" },
              { value: "special", label: "Special price" },
            ],
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "quote", dir: "desc" }}
        empty={
          <EmptyState
            icon={status === "all" ? BadgeDollarSignIcon : ArchiveIcon}
            title={status === "all" ? "No quotations yet" : `No ${humanise(status).toLowerCase()} quotations`}
            description="Quotes are sent from a negotiation, using the options computed from the active pricing version."
          />
        }
      />
    </>
  );
}
