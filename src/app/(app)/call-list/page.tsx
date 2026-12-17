import { PhoneCallIcon, PhoneIcon, PhoneIncomingIcon, UserCheckIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { LogCallDialog } from "@/components/orders/order-workflow";
import {
  fetchLeadCalls,
  fetchVisits,
  VISIT_SOURCE_LABELS,
  VISIT_STAGE_LABELS,
  VISIT_STAGES,
  type LeadCallRow,
  type VisitStage,
} from "@/lib/data/orders";
import { createClient } from "@/lib/supabase/server";
import { LEAD_CALL_OUTCOME_LABELS } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Call list" };

/** Request time helpers: a server component renders once per request. */
const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const nowMs = () => Date.now();

const VIEWS = {
  todo: "To call",
  callbacks: "Callbacks",
  done: "Done",
  all: "All",
} as const;
type View = keyof typeof VIEWS;

type Priority = "high" | "medium" | "low";
const PRIORITY: Record<Exclude<VisitStage, "ordered">, Priority> = { details: "high", selected: "medium", viewed: "low" };
const PRIORITY_LABELS: Record<Priority, string> = { high: "High", medium: "Medium", low: "Low" };
const PRIORITY_TONES: Record<Priority, Tone> = { high: "critical", medium: "warning", low: "neutral" };
const PRIORITY_RANK: Record<Priority, number> = { high: 3, medium: 2, low: 1 };

const EMPTY_COPY: Record<View, { title: string; description: string }> = {
  todo: {
    title: "Nobody to call",
    description: "Businesses appear here when they open their personal order page but do not order. A call logged after their last visit moves them to Done.",
  },
  callbacks: { title: "No callbacks", description: "Log a call with the outcome “Call back” to plan the next call." },
  done: { title: "No calls yet", description: "Businesses move here once a call is logged after their last visit." },
  all: { title: "No visits without an order", description: "Visits to personal order pages that did not end in an order are listed here." },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");

interface CallListEntry {
  business_id: string;
  business_name: string;
  business_location: string;
  business_phone: string | null;
  stage: Exclude<VisitStage, "ordered">;
  priority: Priority;
  sources: string[];
  selected: number;
  views: number;
  last_visit: string;
  is_test: boolean;
  last_call: LeadCallRow | null;
  view: Exclude<View, "all">;
}

/**
 * Who to call: businesses that opened their personal order page but did not
 * order, the furthest they got (only viewed, reviews selected, details
 * entered) setting the priority. A call logged after the last visit moves
 * them to Done; a "call back" outcome to Callbacks.
 */
export default async function CallListPage(props: PageProps<"/call-list">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "opportunities.read")) return <AccessDenied permission="opportunities.read" />;
  if (!can(org, "orders.read")) return <AccessDenied permission="orders.read" />;
  const param = first((await props.searchParams).view) ?? "todo";
  const view: View = param in VIEWS ? (param as View) : "todo";

  const client = await createClient();
  const since = isoDaysAgo(180);
  const [visits, calls] = await Promise.all([
    fetchVisits(client, org.organisation_id, { limit: 2000 }),
    fetchLeadCalls(client, org.organisation_id, { since, limit: 2000 }),
  ]);

  // Latest call per business (calls come newest first).
  const lastCall = new Map<string, LeadCallRow>();
  for (const c of calls) if (!lastCall.has(c.business_id)) lastCall.set(c.business_id, c);

  // One entry per business: its furthest stage across visits and its latest visit.
  const byBusiness = new Map<string, typeof visits>();
  for (const v of visits) byBusiness.set(v.business_id, [...(byBusiness.get(v.business_id) ?? []), v]);
  const entries: CallListEntry[] = [];
  for (const [businessId, list] of byBusiness) {
    const furthest = list.reduce((best, v) => (VISIT_STAGES.indexOf(v.stage) > VISIT_STAGES.indexOf(best) ? v.stage : best), list[0]!.stage);
    if (furthest === "ordered") continue;
    const latest = list.reduce((a, v) => (v.last_seen_at > a.last_seen_at ? v : a), list[0]!);
    const call = lastCall.get(businessId) ?? null;
    const calledSince = call !== null && call.called_at > latest.last_seen_at;
    const entryView: CallListEntry["view"] = call?.outcome === "callback" ? "callbacks" : calledSince ? "done" : "todo";
    entries.push({
      business_id: businessId,
      business_name: latest.business_name,
      business_location: latest.business_location,
      business_phone: latest.business_phone,
      stage: furthest,
      priority: PRIORITY[furthest],
      sources: [...new Set(list.map((v) => v.source))],
      selected: Math.max(...list.map((v) => v.selected_count)),
      views: list.reduce((s, v) => s + v.view_count, 0),
      last_visit: latest.last_seen_at,
      is_test: list.every((v) => v.is_test),
      last_call: call,
      view: entryView,
    });
  }

  const counts: Record<View, number> = {
    todo: entries.filter((e) => e.view === "todo").length,
    callbacks: entries.filter((e) => e.view === "callbacks").length,
    done: entries.filter((e) => e.view === "done").length,
    all: entries.length,
  };
  const now = nowMs();
  const callbacksDue = entries.filter(
    (e) => e.view === "callbacks" && e.last_call?.callback_at && new Date(e.last_call.callback_at).getTime() <= now,
  ).length;
  const rows = entries
    .filter((e) => view === "all" || e.view === view)
    .sort((a, b) =>
      view === "callbacks"
        ? (a.last_call?.callback_at ?? "").localeCompare(b.last_call?.callback_at ?? "")
        : PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || b.last_visit.localeCompare(a.last_visit),
    );

  const highPriority = entries.filter((e) => e.view === "todo" && e.priority === "high").length;
  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    { label: "To call", value: n(counts.todo), icon: PhoneIcon, tone: "brand", hint: "Visited without ordering, not called since" },
    {
      label: "High priority",
      value: n(highPriority),
      icon: PhoneCallIcon,
      tone: highPriority > 0 ? "critical" : "default",
      hint: "Entered their details but did not order",
    },
    {
      label: "Callbacks due",
      value: n(callbacksDue),
      icon: PhoneIncomingIcon,
      tone: callbacksDue > 0 ? "warning" : "default",
      hint: `${n(counts.callbacks)} planned in all`,
    },
    { label: "Called", value: n(counts.done), icon: UserCheckIcon, tone: "info", hint: "Called after their last visit" },
  ];

  const tableRows: DataRow[] = rows.map((e) => {
    const call = e.last_call;
    const callbackDue = call?.callback_at ? new Date(call.callback_at).getTime() <= now : false;
    return {
      id: e.business_id,
      search: `${e.business_name} ${e.business_location} ${e.business_phone ?? ""} ${VISIT_STAGE_LABELS[e.stage]}`,
      facets: { priority: e.priority, status: e.stage },
      sort: {
        business: e.business_name,
        status: VISIT_STAGES.indexOf(e.stage),
        priority: PRIORITY_RANK[e.priority],
        selected: e.selected,
        visits: e.views,
        visit: e.last_visit,
        call: call?.callback_at ?? call?.called_at ?? null,
      },
      export: {
        business: e.business_name,
        phone: e.business_phone,
        status: VISIT_STAGE_LABELS[e.stage],
        priority: PRIORITY_LABELS[e.priority],
        source: e.sources.map((s) => VISIT_SOURCE_LABELS[s] ?? s).join(", "),
        call: call ? LEAD_CALL_OUTCOME_LABELS[call.outcome] : null,
      },
      cells: {
        business: (
          <div className="min-w-0">
            <Link href={`/businesses/${e.business_id}`} className="font-medium text-brand-link hover:underline">
              {e.business_name}
            </Link>
            <div className="flex flex-wrap items-center gap-1 text-xs text-foreground-lighter">
              {e.business_location || null}
              {e.is_test ? <StatusBadge tone="info">Test</StatusBadge> : null}
            </div>
          </div>
        ),
        phone: e.business_phone ? (
          <a href={`tel:${e.business_phone}`} className="text-brand-link tabular-nums hover:underline">
            {e.business_phone}
          </a>
        ) : (
          <span className="text-foreground-lighter">No phone</span>
        ),
        status: <span className="text-sm">{VISIT_STAGE_LABELS[e.stage]}</span>,
        priority: <StatusBadge tone={PRIORITY_TONES[e.priority]}>{PRIORITY_LABELS[e.priority]}</StatusBadge>,
        source: <span className="text-xs">{e.sources.map((s) => VISIT_SOURCE_LABELS[s] ?? s).join(", ")}</span>,
        selected: <span className="tabular-nums">{e.selected > 0 ? n(e.selected) : "—"}</span>,
        visits: <span className="tabular-nums">{n(e.views)}</span>,
        visit: <DateTime value={e.last_visit} />,
        call: call ? (
          <div className="min-w-0 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              <span className="font-medium text-foreground">{LEAD_CALL_OUTCOME_LABELS[call.outcome]}</span>
              {call.callback_at ? (
                <StatusBadge tone={callbackDue ? "warning" : "neutral"}>
                  {callbackDue ? "Due" : "Planned"}
                </StatusBadge>
              ) : null}
            </div>
            <div className="text-foreground-lighter">
              {call.callback_at ? <>Call back <DateTime value={call.callback_at} relative={false} /></> : <DateTime value={call.called_at} />}
            </div>
            {call.note ? <div className="line-clamp-2 max-w-64 whitespace-normal text-foreground-light">{call.note}</div> : null}
          </div>
        ) : (
          <span className="text-xs text-foreground-lighter">Not called</span>
        ),
        actions: <LogCallDialog businessId={e.business_id} />,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Call list"
        description="Businesses that opened their personal order page but did not order, most promising first: details entered, then reviews selected, then only viewed. Log every call; a call after the last visit moves the business to Done."
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <ViewTabs
        label="Call list views"
        value={view}
        tabs={(Object.keys(VIEWS) as View[]).map((v) => ({
          value: v,
          label: VIEWS[v],
          count: counts[v],
          href: v === "todo" ? "/call-list" : `/call-list?view=${v}`,
        }))}
      />
      <DataTable
        noun="businesses"
        searchPlaceholder="Business, place or phone"
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "phone", header: "Phone" },
          { key: "status", header: "Status", sortable: true },
          { key: "priority", header: "Priority", sortable: true },
          { key: "source", header: "Came from", hideBelow: "lg" },
          { key: "selected", header: "Reviews selected", align: "right", sortable: true, format: "count", hideBelow: "md" },
          { key: "visits", header: "Visits", align: "right", sortable: true, format: "count", hidden: true },
          { key: "visit", header: "Last visit", sortable: true, format: "date" },
          { key: "call", header: view === "callbacks" ? "Callback" : "Last call", sortable: true },
          { key: "actions", header: "Actions", srOnlyHeader: true },
        ]}
        facets={[
          {
            key: "priority",
            label: "Priority",
            allLabel: "Any priority",
            options: (["high", "medium", "low"] as const).map((p) => ({ value: p, label: PRIORITY_LABELS[p] })),
          },
        ]}
        rows={tableRows}
        empty={<EmptyState icon={PhoneIcon} title={EMPTY_COPY[view].title} description={EMPTY_COPY[view].description} />}
      />
    </>
  );
}
