import {
  BadgeCheckIcon,
  BriefcaseIcon,
  CircleDollarSignIcon,
  ClockAlertIcon,
  FileSearchIcon,
  FolderOpenIcon,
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
import { CASE_VIEWS, fetchReviewCases, type CaseView } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Review Cases" };

const VIEW_COPY: Record<CaseView, { label: string; title: string; description: string }> = {
  open: {
    label: "Open",
    title: "Review Cases",
    description:
      "One case per agreed review. Every case needs verified authority, evidence checked by a second person, and approval by someone other than its preparer before anyone reports it.",
  },
  preparation: {
    label: "Preparation",
    title: "Review Cases: preparation",
    description: "Cases waiting for authority, evidence or verification.",
  },
  reporting: {
    label: "Reporting queue",
    title: "Reporting Queue",
    description:
      "Approved cases waiting for a person to submit them through Google's official channel. Each case is submitted by hand and confirmed one at a time; there is a daily limit and no bulk submission.",
  },
  monitoring: {
    label: "Monitoring",
    title: "Outcome Monitoring",
    description:
      "Submitted cases checked at the agreed intervals through the licensed provider. A review missing from a check is only ever \"temporarily unavailable\" or \"removal suspected\": a person verifies every removal.",
  },
  appeals: {
    label: "Appeals",
    title: "Appeals",
    description: "Cases Google declined. Appeal only where new evidence or a clear policy reason supports it.",
  },
  successful: {
    label: "Successful",
    title: "Review Cases: successful",
    description: "Removals verified by official decision or the agreed method. These are monitored for reappearance.",
  },
  closed: { label: "Closed", title: "Review Cases: closed", description: "Closed and ineligible cases." },
  all: { label: "All", title: "Review Cases: all", description: "Every case." },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** How many of these times have already passed (as of this request). */
function countDue(times: readonly (string | null)[], now = Date.now()): number {
  return times.filter((t) => t !== null && Date.parse(t) <= now).length;
}

export default async function CasesPage(props: PageProps<"/cases">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const raw = await props.searchParams;
  const param = first(raw.view);
  const view: CaseView = (CASE_VIEWS as readonly string[]).includes(param ?? "") ? (param as CaseView) : "open";
  const rows = await fetchReviewCases(await createClient(), org.organisation_id, view);
  const copy = VIEW_COPY[view];

  const pendingEvidence = rows.reduce((n, c) => n + c.pending_evidence, 0);
  const feeTotal = rows.reduce((n, c) => n + c.unit_price_cents, 0);
  const checksDue = countDue(rows.map((c) => c.next_check_at));
  const billable = rows.filter((c) => c.billing_eligible).length;

  const statuses = [...new Set(rows.map((c) => c.status))].sort();
  const policies = [...new Set(rows.map((c) => c.policy_key).filter((p): p is string => Boolean(p)))].sort();
  const appeals = [...new Set(rows.map((c) => c.appeal_status))].sort();
  const states = [...new Set(rows.map((c) => c.business.state).filter((s): s is string => Boolean(s)))].sort();

  const tableRows: DataRow[] = rows.map((c) => ({
    id: c.id,
    search: `C-${c.case_number} ${c.case_number} ${c.business.display_name} ${c.business.suburb ?? ""} ${c.business.state ?? ""} ${c.policy_key ?? ""} ${c.policy_key ? humanise(c.policy_key) : ""} ${humanise(c.status)}`,
    facets: {
      status: c.status,
      policy: c.policy_key,
      appeal: c.appeal_status,
      state: c.business.state,
      billing: c.billing_eligible ? "eligible" : "not_eligible",
    },
    sort: {
      case: c.case_number,
      business: c.business.display_name,
      status: c.status,
      policy: c.policy_key,
      fee: c.unit_price_cents,
      evidence: c.pending_evidence,
      submitted: c.submitted_at,
      last_check: c.last_check_at,
      next_check: c.next_check_at,
      opened: c.created_at,
    },
    export: {
      case: `C-${c.case_number}`,
      status: humanise(c.status),
      policy: c.policy_key ? humanise(c.policy_key) : null,
    },
    cells: {
      case: (
        <span className="inline-flex items-center gap-2">
          <Link href={`/cases/${c.id}`} className="font-medium text-brand-link tabular-nums hover:underline">
            C-{c.case_number}
          </Link>
          <SyntheticBadge synthetic={c.is_synthetic} />
        </span>
      ),
      business: (
        <div className="max-w-64 whitespace-normal">
          <Link href={`/businesses/${c.business.id}`} className="text-foreground hover:text-brand-link hover:underline">
            {c.business.display_name}
          </Link>
          <div className="text-xs text-foreground-lighter">
            {[c.business.suburb, c.business.state].filter(Boolean).join(" ") || "—"}
          </div>
        </div>
      ),
      status: (
        <div className="flex flex-wrap items-center gap-1">
          <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
          {c.pending_evidence > 0 ? <StatusBadge tone="warning">{c.pending_evidence} evidence to verify</StatusBadge> : null}
          {c.appeal_status !== "none" ? <StatusBadge tone="info">Appeal {humanise(c.appeal_status).toLowerCase()}</StatusBadge> : null}
        </div>
      ),
      policy: <span className="text-xs">{c.policy_key ? humanise(c.policy_key) : "—"}</span>,
      fee: <span className="tabular-nums">{formatAud(c.unit_price_cents)}</span>,
      evidence: <span className="tabular-nums">{c.pending_evidence.toLocaleString("en-AU")}</span>,
      submitted: c.submitted_at ? (
        <span className="text-xs">
          <DateTime value={c.submitted_at} />
        </span>
      ) : (
        "—"
      ),
      opened: (
        <span className="text-xs">
          <DateTime value={c.created_at} />
        </span>
      ),
      last_check: c.last_check_at ? (
        <span className="text-xs">
          {humanise(c.last_check_status ?? "unknown")} · <DateTime value={c.last_check_at} />
        </span>
      ) : (
        "—"
      ),
      next_check: c.next_check_at ? (
        <span className="text-xs">
          <DateTime value={c.next_check_at} />
        </span>
      ) : (
        "—"
      ),
    },
  }));

  const stats: { label: string; value: string; icon: LucideIcon; tone: "default" | "brand" | "warning" | "info"; hint: string }[] = [
    { label: `${copy.label} cases`, value: rows.length.toLocaleString("en-AU"), icon: FolderOpenIcon, tone: "brand", hint: rows.length >= 200 ? "Showing the latest 200" : "In this view" },
    { label: "Evidence to verify", value: pendingEvidence.toLocaleString("en-AU"), icon: FileSearchIcon, tone: pendingEvidence > 0 ? "warning" : "default", hint: "Needs a second person" },
    { label: "Checks due", value: checksDue.toLocaleString("en-AU"), icon: ClockAlertIcon, tone: checksDue > 0 ? "warning" : "default", hint: "Next check time has passed" },
    { label: "Fees in view", value: formatAud(feeTotal), icon: CircleDollarSignIcon, tone: "info", hint: `${billable.toLocaleString("en-AU")} billable on success` },
  ];

  return (
    <>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button variant="outline" asChild>
            <Link href="/cases/evidence">
              <BadgeCheckIcon /> Evidence review
            </Link>
          </Button>
        }
      />
      <ViewTabs
        label="Case views"
        value={view}
        tabs={CASE_VIEWS.map((v) => ({ value: v, label: VIEW_COPY[v].label, href: v === "open" ? "/cases" : `/cases?view=${v}` }))}
      />
      <StatCardGrid>
        {stats.map((s) => (
          <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
        ))}
      </StatCardGrid>
      <DataTable
        noun="cases"
        searchPlaceholder="Case number, business or policy"
        columns={[
          { key: "case", header: "Case", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "status", header: "Status", sortable: true },
          { key: "policy", header: "Policy", hideBelow: "lg" },
          { key: "fee", header: "Fee (ex GST)", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "evidence", header: "Evidence to verify", align: "right", format: "count", summary: "sum", hidden: true },
          { key: "submitted", header: "Submitted", format: "date", hidden: true },
          { key: "last_check", header: "Last check", sortable: true, hideBelow: "md", format: "date" },
          { key: "next_check", header: "Next check", sortable: true, hideBelow: "md", format: "date" },
          { key: "opened", header: "Opened", format: "date", hidden: true },
        ]}
        facets={[
          { key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) },
          ...(policies.length > 1
            ? [{ key: "policy", label: "Policy", allLabel: "Any policy", options: policies.map((p) => ({ value: p, label: humanise(p) })) }]
            : []),
          ...(appeals.length > 1
            ? [{ key: "appeal", label: "Appeal", allLabel: "Any appeal", options: appeals.map((a) => ({ value: a, label: humanise(a) })) }]
            : []),
          ...(states.length > 1 ? [{ key: "state", label: "State", allLabel: "Any state", options: states.map((s) => ({ value: s, label: s })) }] : []),
          {
            key: "billing",
            label: "Billing",
            allLabel: "Any billing",
            options: [
              { value: "eligible", label: "Billable on success" },
              { value: "not_eligible", label: "Not billable" },
            ],
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "case", dir: "desc" }}
        empty={
          <EmptyState
            icon={BriefcaseIcon}
            title="No cases here"
            description="Cases open automatically when a customer accepts an agreement."
          />
        }
      />
    </>
  );
}
