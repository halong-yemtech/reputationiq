import {
  CopyCheckIcon,
  CopyIcon,
  GitMergeIcon,
  GlobeIcon,
  HourglassIcon,
  LandmarkIcon,
  LayersIcon,
  MapPinIcon,
  PhoneIcon,
  SplitIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { humanise } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { CandidateActions } from "@/components/businesses/candidate-actions";
import { MatchSignals } from "@/components/businesses/match-signals";
import { fetchMatchCandidates, type BusinessSummary, type MatchCandidateRow } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Possible duplicates" };

const STATUSES = ["pending", "merged", "distinct", "superseded"] as const;
type Status = (typeof STATUSES)[number];

const STATUS_TABS: Record<Status, { label: string; icon: LucideIcon }> = {
  pending: { label: "Waiting for a decision", icon: HourglassIcon },
  merged: { label: humanise("merged"), icon: GitMergeIcon },
  distinct: { label: humanise("distinct"), icon: SplitIcon },
  superseded: { label: humanise("superseded"), icon: LayersIcon },
};

/** The strongest thing a pair shares, for filtering. */
const STRONGEST = [
  { value: "abn", label: "Same ABN" },
  { value: "phone", label: "Same phone" },
  { value: "website", label: "Same website" },
  { value: "address", label: "Same street or postcode" },
  { value: "name", label: "Similar name only" },
] as const;

function strongest(s: MatchCandidateRow["signals"]): (typeof STRONGEST)[number]["value"] {
  if (s.same_abn) return "abn";
  if (s.same_phone) return "phone";
  if (s.same_domain) return "website";
  if (s.same_street || s.same_postcode) return "address";
  return "name";
}

const n = (v: number) => v.toLocaleString("en-AU");

function Summary({ business, role }: { business: BusinessSummary; role: string }) {
  const ids = [
    business.phone_e164 ? { icon: PhoneIcon, text: business.phone_e164, mono: true } : null,
    business.website_domain ? { icon: GlobeIcon, text: business.website_domain, mono: false } : null,
    business.abn ? { icon: LandmarkIcon, text: `ABN ${business.abn}`, mono: true } : null,
  ].filter((x) => x !== null);
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium tracking-wide text-foreground-lighter uppercase">{role}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/businesses/${business.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
          {business.display_name}
        </Link>
        <SyntheticBadge synthetic={business.is_synthetic} />
      </div>
      <div className="flex items-start gap-1 text-xs text-foreground-light">
        <MapPinIcon className="mt-px size-3 shrink-0 text-foreground-lighter" aria-hidden />
        {[business.street, business.suburb, business.state, business.postcode].filter(Boolean).join(", ") || "No address"}
      </div>
      {ids.length > 0 ? (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-foreground-light">
          {ids.map((id) => (
            <span key={id.text} className="inline-flex items-center gap-1">
              <id.icon className="size-3 shrink-0 text-foreground-lighter" aria-hidden />
              <span className={id.mono ? "font-mono" : undefined}>{id.text}</span>
            </span>
          ))}
        </div>
      ) : (
        <div className="text-xs text-foreground-lighter">No phone, website or ABN</div>
      )}
    </div>
  );
}

export default async function DuplicatesPage(props: PageProps<"/businesses/duplicates">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  const raw = (await props.searchParams).status;
  const status: Status = STATUSES.includes(raw as Status) ? (raw as Status) : "pending";
  const rows = await fetchMatchCandidates(await createClient(), org.organisation_id, status);
  const canManage = can(org, "businesses.manage") && status === "pending";

  const sameAbn = rows.filter((r) => r.signals.same_abn === true).length;
  const samePhone = rows.filter((r) => r.signals.same_phone === true).length;
  const sameWebsite = rows.filter((r) => r.signals.same_domain === true).length;
  const anySynthetic = rows.some((r) => r.business.is_synthetic || r.candidate.is_synthetic);
  const anyReal = rows.some((r) => !r.business.is_synthetic && !r.candidate.is_synthetic);
  const present = new Set(rows.map((r) => strongest(r.signals)));
  const states = [...new Set(rows.flatMap((r) => [r.candidate.state, r.business.state]).filter((v): v is string => Boolean(v)))].sort();
  const strongestLabel = (v: string) => STRONGEST.find((s) => s.value === v)?.label ?? v;

  const tableRows: DataRow[] = rows.map((r) => ({
    id: r.id,
    search: [r.candidate, r.business]
      .flatMap((b) => [b.display_name, b.street, b.suburb, b.state, b.postcode, b.phone_e164, b.website_domain, b.abn])
      .concat([r.decision_note])
      .filter(Boolean)
      .join(" "),
    facets: {
      signal: strongest(r.signals),
      state: r.candidate.state ?? r.business.state,
      type: r.business.is_synthetic || r.candidate.is_synthetic ? "synthetic" : "real",
    },
    sort: {
      kept: r.candidate.display_name,
      newer: r.business.display_name,
      score: r.score,
      strongest: strongestLabel(strongest(r.signals)),
      suggested: r.created_at,
      when: r.decided_at ?? r.created_at,
    },
    cells: {
      kept: (
        <div className="max-w-72 whitespace-normal">
          <Summary business={r.candidate} role="Existing" />
        </div>
      ),
      newer: (
        <div className="max-w-72 whitespace-normal">
          <Summary business={r.business} role="Discovered later" />
        </div>
      ),
      score: (
        <div className="max-w-64 whitespace-normal">
          <MatchSignals score={r.score} signals={r.signals} />
          {r.decision_note ? <p className="mt-1 text-xs text-foreground-light">Note: {r.decision_note}</p> : null}
        </div>
      ),
      strongest: <span className="text-xs">{strongestLabel(strongest(r.signals))}</span>,
      suggested: <DateTime value={r.created_at} />,
      when: <DateTime value={r.decided_at ?? r.created_at} />,
      decide: canManage ? (
        <CandidateActions candidateId={r.id} keepName={r.candidate.display_name} mergeName={r.business.display_name} />
      ) : null,
    },
  }));

  return (
    <>
      <BackLink href="/businesses">All Businesses</BackLink>
      <PageHeader
        icon={CopyIcon}
        title="Possible duplicates"
        description="Records that look alike but did not meet the automatic-link threshold. Deterministic matches (same provider listing, ABN, phone or website with the same name) are linked automatically and never appear here."
      />
      <ViewTabs
        label="Filter by decision"
        value={status}
        tabs={STATUSES.map((s) => ({
          value: s,
          label: STATUS_TABS[s].label,
          icon: STATUS_TABS[s].icon,
          href: s === "pending" ? "/businesses/duplicates" : `/businesses/duplicates?status=${s}`,
        }))}
      />
      <StatCardGrid>
        <StatCard
          label="Pairs"
          value={`${n(rows.length)}${rows.length >= 100 ? "+" : ""}`}
          icon={CopyIcon}
          tone={status === "pending" && rows.length > 0 ? "warning" : "brand"}
          hint={rows.length >= 100 ? "Showing the first 100" : STATUS_TABS[status].label}
        />
        <StatCard label="Same ABN" value={n(sameAbn)} icon={LandmarkIcon} hint="Pairs sharing a business number" />
        <StatCard label="Same phone" value={n(samePhone)} icon={PhoneIcon} hint="Pairs sharing a phone number" />
        <StatCard label="Same website" value={n(sameWebsite)} icon={GlobeIcon} hint="Pairs sharing a website domain" />
      </StatCardGrid>
      <DataTable
        noun="pairs"
        searchPlaceholder="Name, suburb, phone, website or ABN"
        columns={[
          { key: "kept", header: "Kept on merge", sortable: true },
          { key: "newer", header: "Newer record", sortable: true },
          { key: "score", header: "Why they were paired", sortable: true, format: "number", summary: "avg" },
          { key: "strongest", header: "Strongest match", hidden: true },
          ...(status === "pending" ? [] : [{ key: "suggested", header: "Suggested", format: "date" as const, hidden: true }]),
          { key: "when", header: status === "pending" ? "Suggested" : "Decided", sortable: true, hideBelow: "md", format: "date" },
          ...(canManage ? [{ key: "decide", header: "Decide", align: "right" as const, srOnlyHeader: true }] : []),
        ]}
        facets={[
          {
            key: "signal",
            label: "Strongest match",
            allLabel: "Any match",
            options: STRONGEST.filter((s) => present.has(s.value)).map((s) => ({ value: s.value, label: s.label })),
          },
          ...(states.length > 1 ? [{ key: "state", label: "State", allLabel: "Any state", options: states.map((v) => ({ value: v, label: v })) }] : []),
          ...(anySynthetic && anyReal
            ? [
                {
                  key: "type",
                  label: "Record type",
                  allLabel: "Real and synthetic",
                  options: [
                    { value: "real", label: "Real only" },
                    { value: "synthetic", label: "Includes synthetic" },
                  ],
                },
              ]
            : []),
        ]}
        rows={tableRows}
        defaultSort={{ key: "score", dir: "desc" }}
        empty={
          <EmptyState
            icon={CopyCheckIcon}
            title={status === "pending" ? "Nothing to decide" : "No pairs with this decision"}
            description={
              status === "pending"
                ? "Pairs that look alike but fall short of the automatic-link threshold appear here as discovery runs."
                : undefined
            }
          />
        }
      />
    </>
  );
}
