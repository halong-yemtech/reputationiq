import { BanIcon, BotMessageSquareIcon, BrainCircuitIcon, CircleAlertIcon, HandIcon, LayersIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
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
import { fetchAiDecisions } from "@/lib/data/queries";
import { INBOUND_CATEGORY_LABELS, type InboundCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "AI Conversations" };

const NEEDS_PERSON = ["draft", "pending_approval", "escalated", "blocked"];
const n = (v: number) => v.toLocaleString("en-AU");

export default async function AiDecisionsPage(props: PageProps<"/negotiations/decisions">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const view = (await props.searchParams).view === "all" ? "all" : "needs_action";
  const rows = await fetchAiDecisions(await createClient(), org.organisation_id, view);

  const needsPerson = rows.filter((d) => NEEDS_PERSON.includes(d.status)).length;
  const blocked = rows.filter((d) => d.status === "blocked").length;
  const failed = rows.filter((d) => d.failures && d.failures.length > 0).length;
  const statuses = [...new Set(rows.map((d) => d.status))].sort();

  const decisionLabel = (d: (typeof rows)[number]) =>
    d.kind === "classification"
      ? `Classified: ${INBOUND_CATEGORY_LABELS[d.intent as InboundCategory] ?? humanise(d.intent ?? "unknown")}`
      : `Reply: ${humanise(d.intent ?? "unknown")}`;

  const decisionKey = (d: (typeof rows)[number]) => `${d.kind}:${d.intent ?? "unknown"}`;
  const decisionOptions = [...new Map(rows.map((d) => [decisionKey(d), decisionLabel(d)])).entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const reasons = [...new Set(rows.map((d) => d.escalation_reason).filter((r): r is string => Boolean(r)))].sort();
  const modelLabel = (key: string) => (key === "simulated" ? "Simulated model" : "Claude");

  const tableRows: DataRow[] = rows.map((d) => ({
    id: d.id,
    search: `${d.business?.display_name ?? ""} ${decisionLabel(d)} ${d.escalation_reason ?? ""} ${d.escalation_reason ? humanise(d.escalation_reason) : ""} ${humanise(d.status)} ${(d.failures ?? []).join(" ")}`,
    facets: {
      kind: d.kind,
      decision: decisionKey(d),
      status: d.status,
      reason: d.escalation_reason,
      model: d.model_key === "simulated" ? "simulated" : "claude",
      validation: d.failures && d.failures.length > 0 ? "failed" : "passed",
    },
    sort: {
      business: d.business?.display_name ?? "",
      decision: decisionLabel(d),
      status: d.status,
      validation: d.failures && d.failures.length > 0 ? d.failures[0] : "Passed",
      confidence: d.confidence,
      when: d.created_at,
    },
    export: { status: humanise(d.status), model: modelLabel(d.model_key) },
    cells: {
      business: (
        <div className="flex max-w-64 flex-wrap items-center gap-2 whitespace-normal">
          {d.negotiation_id ? (
            <Link href={`/negotiations/${d.negotiation_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {d.business?.display_name ?? "Negotiation"}
            </Link>
          ) : d.conversation_id ? (
            <Link href={`/inbox/${d.conversation_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {d.business?.display_name ?? "Conversation"}
            </Link>
          ) : (
            <span>{d.business?.display_name ?? "—"}</span>
          )}
          <SyntheticBadge synthetic={d.is_synthetic} />
        </div>
      ),
      decision: (
        <div className="max-w-56 text-sm whitespace-normal">
          {decisionLabel(d)}
          <div className="text-xs text-foreground-lighter">
            {modelLabel(d.model_key)}
            {d.confidence !== null ? ` · confidence ${d.confidence.toFixed(2)}` : ""}
          </div>
        </div>
      ),
      model: <span className="text-xs">{modelLabel(d.model_key)}</span>,
      confidence: <span className="text-xs tabular-nums">{d.confidence !== null ? d.confidence.toFixed(2) : "—"}</span>,
      status: (
        <div className="max-w-48 whitespace-normal">
          <StatusBadge tone={d.status === "blocked" ? "critical" : toneForStatus(d.status)}>{humanise(d.status)}</StatusBadge>
          {d.escalation_reason ? <div className="mt-1 text-xs text-foreground-light">{humanise(d.escalation_reason)}</div> : null}
        </div>
      ),
      validation: (
        <div className="max-w-72 text-xs whitespace-normal">
          {d.failures && d.failures.length > 0 ? (
            <span className="inline-flex items-start gap-1.5 text-destructive">
              <CircleAlertIcon className="mt-px size-3 shrink-0" aria-hidden />
              {d.failures[0]}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-foreground-light">
              <ShieldCheckIcon className="size-3 text-brand-link" aria-hidden />
              Passed
            </span>
          )}
        </div>
      ),
      when: (
        <span className="text-xs">
          <DateTime value={d.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="AI Conversations"
        description="Every AI classification and reply proposal, with its deterministic validation. Drafts, proposals awaiting approval, escalations and blocked proposals need a person."
        actions={
          <Button variant="outline" asChild>
            <Link href="/admin/ai">
              <BrainCircuitIcon /> AI Settings
            </Link>
          </Button>
        }
      />
      <ViewTabs
        label="Decision views"
        value={view}
        tabs={[
          { value: "needs_action", label: "Needs a person", icon: HandIcon, href: "/negotiations/decisions" },
          { value: "all", label: "All", icon: LayersIcon, href: "/negotiations/decisions?view=all" },
        ]}
      />
      <StatCardGrid>
        <StatCard
          label="Decisions in view"
          value={n(rows.length)}
          icon={BotMessageSquareIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : view === "all" ? "Every decision" : "Waiting for a person"}
        />
        <StatCard
          label="Need a person"
          value={n(needsPerson)}
          icon={HandIcon}
          tone={needsPerson > 0 ? "warning" : "default"}
          hint="Drafts, approvals and escalations"
        />
        <StatCard label="Blocked" value={n(blocked)} icon={BanIcon} tone={blocked > 0 ? "critical" : "default"} hint="Stopped by a deterministic check" />
        <StatCard
          label="Failed validation"
          value={n(failed)}
          icon={TriangleAlertIcon}
          tone={failed > 0 ? "warning" : "default"}
          hint="At least one check did not pass"
        />
      </StatCardGrid>
      <DataTable
        noun="decisions"
        searchPlaceholder="Business, intent or reason"
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "decision", header: "Decision" },
          { key: "model", header: "Model", hidden: true },
          { key: "confidence", header: "Confidence", align: "right", format: "number", summary: "avg", hidden: true },
          { key: "status", header: "Status", sortable: true },
          { key: "validation", header: "Validation", hideBelow: "md" },
          { key: "when", header: "When", sortable: true, hideBelow: "md", format: "date" },
        ]}
        facets={[
          {
            key: "kind",
            label: "Kind",
            allLabel: "Any kind",
            options: [
              { value: "classification", label: "Classification" },
              { value: "reply", label: "Reply proposal" },
            ],
          },
          ...(decisionOptions.length > 1 ? [{ key: "decision", label: "Decision", allLabel: "Any decision", options: decisionOptions }] : []),
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          ...(reasons.length > 0
            ? [{ key: "reason", label: "Escalation reason", allLabel: "Any escalation reason", options: reasons.map((r) => ({ value: r, label: humanise(r) })) }]
            : []),
          {
            key: "model",
            label: "Model",
            allLabel: "Any model",
            options: [
              { value: "claude", label: "Claude" },
              { value: "simulated", label: "Simulated model" },
            ],
          },
          {
            key: "validation",
            label: "Validation",
            allLabel: "Any validation",
            options: [
              { value: "failed", label: "Failed a check" },
              { value: "passed", label: "Passed" },
            ],
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "when", dir: "desc" }}
        empty={
          <EmptyState
            icon={BotMessageSquareIcon}
            title={view === "all" ? "No AI decisions yet" : "Nothing needs a person"}
            description={
              view === "all"
                ? "Decisions appear as the AI classifies replies and proposes responses."
                : "Drafts, approvals, escalations and blocked proposals show up here."
            }
          />
        }
      />
    </>
  );
}
