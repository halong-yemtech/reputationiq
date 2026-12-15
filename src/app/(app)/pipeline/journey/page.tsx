import { BellRingIcon, MailIcon, RouteIcon, TrophyIcon, WalletIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge } from "@/components/common/status-badge";
import { JourneyFunnel, JourneyStepper, OUTCOME_LABEL } from "@/components/pipeline/journey";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchDealJourneys } from "@/lib/data/queries";
import { ATTENTION_LABELS, JOURNEY_STAGES, journeyAttention, journeyOutcome, stageIndex } from "@/lib/journey/stages";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Deal Tracker" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function DealTrackerPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const journeys = await fetchDealJourneys(await createClient(), org.organisation_id);
  const enriched = journeys.map((j) => ({ j, at: stageIndex(j), outcome: journeyOutcome(j), attention: journeyAttention(j) }));
  const attentionCounts = new Map<string, number>();
  for (const e of enriched) if (e.attention) attentionCounts.set(e.attention.key, (attentionCounts.get(e.attention.key) ?? 0) + 1);
  const open = enriched.filter((e) => e.outcome === "open").length;
  const won = enriched.filter((e) => e.outcome === "won").length;
  const invoiced = journeys.reduce((s, j) => s + j.invoiced_cents, 0);
  const paid = journeys.reduce((s, j) => s + j.paid_cents, 0);
  const toInvoice = journeys.reduce((s, j) => s + j.uninvoiced_cents, 0);

  const rows: DataRow[] = enriched.map(({ j, at, outcome, attention }) => {
    const stage = at >= 0 ? JOURNEY_STAGES[at]! : null;
    return {
      id: j.business_id,
      search: `${j.business_name} ${j.suburb ?? ""} ${stage?.label ?? ""} ${attention?.label ?? ""}`,
      facets: { stage: stage?.key ?? "none", attention: attention?.key ?? "none", outcome },
      sort: {
        business: j.business_name,
        progress: at,
        next: attention?.label ?? null,
        emails: j.emails_sent,
        value: j.invoiced_cents,
        paid: j.paid_cents,
        activity: j.last_activity_at,
      },
      export: { progress: stage?.label ?? "Not started", outcome: OUTCOME_LABEL[outcome].label },
      cells: {
        business: (
          <div className="min-w-0">
            <Link href={`/businesses/${j.business_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {j.business_name}
            </Link>
            <div className="flex items-center gap-1.5 text-xs text-foreground-lighter">
              {[j.suburb, j.state].filter(Boolean).join(", ") || "—"}
              {j.is_synthetic ? (
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  Test
                </Badge>
              ) : null}
            </div>
          </div>
        ),
        progress: <JourneyStepper journey={j} />,
        next: attention ? (
          <StatusBadge tone={attention.tone}>{attention.label}</StatusBadge>
        ) : (
          <StatusBadge tone={OUTCOME_LABEL[outcome].tone}>{OUTCOME_LABEL[outcome].label}</StatusBadge>
        ),
        emails: (
          <span className="tabular-nums">
            {n(j.emails_sent)}
            {j.bounced ? <span className="block text-[11px] text-destructive">bounced</span> : null}
            {j.suppressed && !j.bounced ? <span className="block text-[11px] text-foreground-lighter">suppressed</span> : null}
          </span>
        ),
        value: j.invoiced_cents > 0 ? <span className="tabular-nums">{formatAudCents(j.invoiced_cents)}</span> : <span className="text-foreground-lighter">—</span>,
        paid: j.paid_cents > 0 ? <span className="tabular-nums text-success">{formatAudCents(j.paid_cents)}</span> : <span className="text-foreground-lighter">—</span>,
        activity: <DateTime value={j.last_activity_at} />,
      },
    };
  });

  return (
    <>
      <PageHeader
        title="Deal tracker"
        icon={RouteIcon}
        description="Every business in outreach, from the first email through the reply, the agreement and the verified removal of the disputed review to the paid invoice."
        actions={
          <Button asChild variant="outline">
            <Link href="/pipeline">Pipeline overview</Link>
          </Button>
        }
      >
        <StatCardGrid>
          <StatCard label="In progress" value={n(open)} hint={`${n(journeys.length)} businesses contacted or in a deal`} icon={MailIcon} />
          <StatCard
            label="Needs action"
            value={n([...attentionCounts.values()].reduce((a, b) => a + b, 0))}
            hint="Replies, escalations, unsigned agreements, invoices"
            icon={BellRingIcon}
            tone={attentionCounts.size > 0 ? "warning" : "default"}
          />
          <StatCard label="Paid deals" value={n(won)} hint={`${formatAudCents(paid)} received`} icon={TrophyIcon} tone="brand" />
          <StatCard
            label="Invoiced"
            value={formatAudCents(invoiced)}
            hint={toInvoice > 0 ? `${formatAudCents(toInvoice)} verified, not yet invoiced` : "Every verified removal is invoiced"}
            icon={WalletIcon}
          />
        </StatCardGrid>
      </PageHeader>

      {journeys.length === 0 ? (
        <EmptyState
          icon={RouteIcon}
          title="No deals yet"
          description="A business appears here when its first campaign email is sent, or when a conversation, negotiation, case or invoice starts."
        />
      ) : (
        <>
          <SectionHeading title="Funnel" description="Businesses that reached each stage. Later stages imply the earlier ones." />
          <JourneyFunnel journeys={journeys} />

          {attentionCounts.size > 0 ? (
            <SectionCard title="Needs action" icon={BellRingIcon} className="mt-4" contentClassName="flex flex-wrap gap-2">
              {[...attentionCounts.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([key, count]) => (
                  <span key={key} className="inline-flex items-center gap-2 rounded-lg border bg-surface-100 px-3 py-1.5 text-sm">
                    <span className="font-semibold tabular-nums text-heading">{n(count)}</span>
                    <span className="text-foreground-light">{ATTENTION_LABELS[key] ?? key}</span>
                  </span>
                ))}
              <p className="w-full text-xs text-foreground-lighter">Filter the table below by &ldquo;Next&rdquo; to work through them.</p>
            </SectionCard>
          ) : null}

          <SectionHeading title="Businesses" description="Sorted by latest activity. Hover a segment for its date." />
          <DataTable
            noun="businesses"
            searchPlaceholder="Search businesses"
            defaultSort={{ key: "activity", dir: "desc" }}
            columns={[
              { key: "business", header: "Business" },
              { key: "progress", header: "Progress", className: "min-w-56", measure: false },
              { key: "next", header: "Next" },
              { key: "emails", header: "Emails", align: "right", hideBelow: "lg" },
              { key: "value", header: "Invoiced", align: "right", format: "aud_cents", summary: "sum" },
              { key: "paid", header: "Paid", align: "right", format: "aud_cents", summary: "sum" },
              { key: "activity", header: "Last activity", align: "right", hideBelow: "md", format: "date" },
            ]}
            facets={[
              {
                key: "stage",
                label: "Stage",
                allLabel: "Any stage",
                column: "progress",
                options: JOURNEY_STAGES.map((s) => ({ value: s.key, label: s.label })),
              },
              {
                key: "attention",
                label: "Next",
                allLabel: "Anything",
                column: "next",
                options: [
                  ...Object.entries(ATTENTION_LABELS).map(([value, label]) => ({ value, label })),
                  { value: "none", label: "Nothing waiting" },
                ],
              },
              {
                key: "outcome",
                label: "Outcome",
                allLabel: "Any outcome",
                options: Object.entries(OUTCOME_LABEL).map(([value, o]) => ({ value, label: o.label })),
              },
            ]}
            rows={rows}
          />
        </>
      )}
    </>
  );
}
