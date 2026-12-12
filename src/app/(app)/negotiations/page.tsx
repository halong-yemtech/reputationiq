import {
  ArchiveIcon,
  BadgeDollarSignIcon,
  BotIcon,
  BotMessageSquareIcon,
  HandshakeIcon,
  LayersIcon,
  TriangleAlertIcon,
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
import { Button } from "@/components/ui/button";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchNegotiations, NEGOTIATION_VIEWS, type NegotiationView } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Active Negotiations" };

const VIEWS: Record<NegotiationView, { label: string; icon: LucideIcon }> = {
  open: { label: "Open", icon: HandshakeIcon },
  escalated: { label: "Escalated", icon: TriangleAlertIcon },
  closed: { label: "Closed", icon: ArchiveIcon },
  all: { label: "All", icon: LayersIcon },
};
const n = (v: number) => v.toLocaleString("en-AU");

export default async function NegotiationsPage(props: PageProps<"/negotiations">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const raw = (await props.searchParams).view;
  const view = (NEGOTIATION_VIEWS as readonly string[]).includes(String(raw)) ? (raw as NegotiationView) : "open";
  const rows = await fetchNegotiations(await createClient(), org.organisation_id, view);

  const drafts = rows.reduce((s, r) => s + r.pending_drafts, 0);
  const escalated = rows.filter((r) => r.status === "escalated").length;
  const quoted = rows.filter((r) => r.latest_quote_total_cents !== null);
  const quotedValue = quoted.reduce((s, r) => s + (r.latest_quote_total_cents ?? 0), 0);
  const statuses = [...new Set(rows.map((r) => r.status))].sort();
  const states = [...new Set(rows.map((r) => r.business.state).filter((s): s is string => Boolean(s)))].sort();
  const reasons = [...new Set(rows.map((r) => r.escalation_reason).filter((s): s is string => Boolean(s)))].sort();

  const tableRows: DataRow[] = rows.map((r) => ({
    id: r.id,
    search: `${r.business.display_name} ${r.business.suburb ?? ""} ${r.business.state ?? ""} ${r.escalation_reason ?? ""} ${r.escalation_reason ? humanise(r.escalation_reason) : ""} ${humanise(r.status)}`,
    facets: { status: r.status, drafts: r.pending_drafts > 0 ? "waiting" : "none", state: r.business.state, reason: r.escalation_reason },
    sort: {
      business: r.business.display_name,
      status: r.status,
      drafts: r.pending_drafts,
      quote: r.latest_quote_total_cents,
      started: r.created_at,
      updated: r.updated_at,
    },
    export: { status: humanise(r.status) },
    cells: {
      business: (
        <div className="max-w-72 whitespace-normal">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/negotiations/${r.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {r.business.display_name}
            </Link>
            <SyntheticBadge synthetic={r.is_synthetic} />
          </div>
          <div className="text-xs text-foreground-lighter">{[r.business.suburb, r.business.state].filter(Boolean).join(" ") || "—"}</div>
        </div>
      ),
      status: (
        <div className="max-w-64 whitespace-normal">
          <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
          {r.escalation_reason ? <div className="mt-1 text-xs text-foreground-light">{humanise(r.escalation_reason)}</div> : null}
        </div>
      ),
      drafts:
        r.pending_drafts > 0 ? (
          <StatusBadge tone="warning">{r.pending_drafts} waiting</StatusBadge>
        ) : (
          <span className="text-foreground-lighter">—</span>
        ),
      quote: <span className="tabular-nums">{r.latest_quote_total_cents !== null ? formatAud(r.latest_quote_total_cents) : "—"}</span>,
      started: (
        <span className="text-xs">
          <DateTime value={r.created_at} />
        </span>
      ),
      updated: (
        <span className="text-xs">
          <DateTime value={r.updated_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Active Negotiations"
        description="Commercial conversations with businesses that replied. Prices come only from the active pricing version; AI drafts wait for a person unless the autonomy mode allows otherwise."
        actions={
          <Button variant="outline" asChild>
            <Link href="/negotiations/decisions">
              <BotMessageSquareIcon /> AI decisions
            </Link>
          </Button>
        }
      />
      <ViewTabs
        label="Negotiation views"
        value={view}
        tabs={NEGOTIATION_VIEWS.map((v) => ({
          value: v,
          label: VIEWS[v].label,
          icon: VIEWS[v].icon,
          href: v === "open" ? "/negotiations" : `/negotiations?view=${v}`,
        }))}
      />
      <StatCardGrid>
        <StatCard
          label={`${VIEWS[view].label} negotiations`}
          value={n(rows.length)}
          icon={HandshakeIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : "In this view"}
        />
        <StatCard
          label="AI drafts waiting"
          value={n(drafts)}
          icon={BotIcon}
          tone={drafts > 0 ? "warning" : "default"}
          hint="Need a person to approve"
          href="/negotiations/decisions"
        />
        <StatCard
          label="Escalated"
          value={n(escalated)}
          icon={TriangleAlertIcon}
          tone={escalated > 0 ? "warning" : "default"}
          hint="Waiting for a person"
          href={view === "escalated" ? undefined : "/negotiations?view=escalated"}
        />
        <StatCard
          label="Latest quotes"
          value={formatAud(quotedValue)}
          icon={BadgeDollarSignIcon}
          tone="info"
          hint={`${n(quoted.length)} quoted · estimate, incl. GST`}
        />
      </StatCardGrid>
      <DataTable
        noun="negotiations"
        searchPlaceholder="Business, suburb or reason"
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "status", header: "Status", sortable: true },
          { key: "drafts", header: "Drafts waiting", sortable: true, format: "count", summary: "sum" },
          { key: "quote", header: "Latest quote", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "started", header: "Started", format: "date", hidden: true },
          { key: "updated", header: "Updated", sortable: true, hideBelow: "md", format: "date" },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          {
            key: "drafts",
            label: "Drafts",
            allLabel: "With or without drafts",
            options: [
              { value: "waiting", label: "Drafts waiting" },
              { value: "none", label: "No drafts waiting" },
            ],
          },
          ...(reasons.length > 0
            ? [{ key: "reason", label: "Escalation reason", allLabel: "Any escalation reason", options: reasons.map((r) => ({ value: r, label: humanise(r) })) }]
            : []),
          ...(states.length > 1 ? [{ key: "state", label: "State", allLabel: "Any state", options: states.map((s) => ({ value: s, label: s })) }] : []),
        ]}
        rows={tableRows}
        defaultSort={{ key: "updated", dir: "desc" }}
        empty={
          <EmptyState
            icon={HandshakeIcon}
            title="No negotiations here"
            description="One starts when a qualified business replies with commercial interest, or when staff start one from the inbox."
            action={
              <Button variant="outline" asChild>
                <Link href="/inbox">Go to the inbox</Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}
