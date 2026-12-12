import { BadgeCheckIcon, CircleXIcon, ClockIcon, FolderOpenIcon, PaperclipIcon, UserCheckIcon, UserPenIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EvidenceReviewActions } from "@/components/cases/case-actions";
import { EvidenceKind, ReviewSnapshot } from "@/components/cases/evidence";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataColumn, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { ViewTabs } from "@/components/common/view-tabs";
import { Button } from "@/components/ui/button";
import { fetchCaseEvidence, fetchProfileNames } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Evidence Management" };

const STATUSES = ["pending", "verified", "rejected"] as const;
type Status = (typeof STATUSES)[number];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const n = (v: number) => v.toLocaleString("en-AU");

const TABS: Record<Status, { label: string; icon: typeof ClockIcon; empty: { title: string; description: string } }> = {
  pending: {
    label: "Waiting for verification",
    icon: ClockIcon,
    empty: { title: "Nothing waiting for verification", description: "Evidence added to a case appears here until someone else checks it." },
  },
  verified: {
    label: "Verified",
    icon: BadgeCheckIcon,
    empty: { title: "No verified evidence yet", description: "Evidence moves here once a second person verifies it." },
  },
  rejected: {
    label: "Rejected",
    icon: CircleXIcon,
    empty: { title: "No rejected evidence", description: "Rejected evidence stays on its case for the record." },
  },
};

export default async function EvidencePage(props: PageProps<"/cases/evidence">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const raw = await props.searchParams;
  const param = first(raw.status);
  const status = (STATUSES as readonly string[]).includes(param ?? "") ? (param as Status) : "pending";
  const client = await createClient();
  const rows = await fetchCaseEvidence(client, org.organisation_id, status);
  const names = await fetchProfileNames(client, rows.flatMap((r) => [r.added_by, r.verified_by]).filter((x): x is string => Boolean(x)));
  const canVerify = can(org, "cases.verify");
  const me = session.userId;
  const reviewing = canVerify && status === "pending";
  const who = (id: string | null) => (id ? (id === me ? "you" : (names.get(id) ?? "a member")) : "system");

  const cases = new Set(rows.map((r) => r.case_id)).size;
  const mine = rows.filter((r) => r.added_by === me).length;
  const forMe = rows.filter((r) => r.added_by !== me).length;
  const reviewedByMe = rows.filter((r) => r.verified_by === me).length;
  const kinds = [...new Set(rows.map((r) => r.kind))].sort();

  const tableRows: DataRow[] = rows.map((e) => ({
    id: e.id,
    search: `${e.case_number ? `C-${e.case_number} ${e.case_number}` : ""} ${e.business_name} ${e.description} ${e.reference ?? ""} ${humanise(e.kind)} ${who(e.added_by)} ${e.verification_note ?? ""}`,
    facets: { kind: e.kind, owner: e.added_by === me ? "mine" : "others" },
    sort: {
      case: e.case_number,
      business: e.business_name,
      kind: e.kind,
      description: e.description,
      added: e.created_at,
      added_by: who(e.added_by),
      status: e.status,
      verified: e.verified_at,
    },
    export: { case: e.case_number ? `C-${e.case_number}` : null, kind: humanise(e.kind), status: humanise(e.status) },
    cells: {
      case: (
        <div className="min-w-0">
          <span className="inline-flex items-center gap-2">
            <Link href={`/cases/${e.case_id}`} className="font-medium text-brand-link tabular-nums hover:underline">
              {e.case_number ? `C-${e.case_number}` : "Case"}
            </Link>
            <SyntheticBadge synthetic={e.is_synthetic} />
          </span>
          <div className="max-w-48 truncate text-xs text-foreground-lighter">{e.business_name}</div>
        </div>
      ),
      kind: <EvidenceKind kind={e.kind} className="text-xs" />,
      description: (
        <div className="max-w-96 space-y-1.5 text-sm whitespace-normal">
          <p>{e.description}</p>
          {e.kind === "review_snapshot" ? <ReviewSnapshot content={e.content} /> : null}
          {e.reference ? <div className="text-xs break-all text-foreground-lighter">{e.reference}</div> : null}
        </div>
      ),
      added: (
        <div className="text-xs">
          <DateTime value={e.created_at} />
          <div className="text-foreground-lighter">by {who(e.added_by)}</div>
        </div>
      ),
      status: (
        <div className="max-w-56 whitespace-normal">
          <StatusBadge tone={toneForStatus(e.status)}>{humanise(e.status)}</StatusBadge>
          {e.verified_at ? (
            <div className="mt-0.5 text-xs text-foreground-lighter">
              by {who(e.verified_by)} · <DateTime value={e.verified_at} />
            </div>
          ) : null}
          {e.verification_note ? <div className="text-xs text-foreground-lighter">{e.verification_note}</div> : null}
        </div>
      ),
      business: <div className="max-w-56 whitespace-normal text-foreground">{e.business_name}</div>,
      added_by: <span className="text-xs">{who(e.added_by)}</span>,
      verified: e.verified_at ? (
        <span className="text-xs">
          <DateTime value={e.verified_at} />
        </span>
      ) : (
        "—"
      ),
      review:
        e.added_by === me ? (
          <span className="text-xs text-foreground-light">Someone else verifies your evidence</span>
        ) : (
          <EvidenceReviewActions evidenceId={e.id} />
        ),
    },
  }));

  const columns: DataColumn[] = [
    { key: "case", header: "Case", sortable: true },
    { key: "business", header: "Business", hidden: true },
    { key: "kind", header: "Kind", sortable: true, hideBelow: "md" },
    { key: "description", header: "What it shows" },
    { key: "added", header: "Added", sortable: true, hideBelow: "md", format: "date" },
    { key: "added_by", header: "Added by", hidden: true },
    { key: "status", header: "Status" },
    { key: "verified", header: "Checked", format: "date", hidden: true },
    ...(reviewing ? [{ key: "review", header: "Review", srOnlyHeader: true }] : []),
  ];

  return (
    <>
      <PageHeader
        title="Evidence Management"
        description="Evidence added to cases. Each item is checked by someone other than the person who added it, and is never edited afterwards. Files themselves are kept in your document store; cases hold references."
        actions={
          <Button variant="outline" asChild>
            <Link href="/cases">
              <FolderOpenIcon /> Review cases
            </Link>
          </Button>
        }
      />
      <ViewTabs
        label="Evidence status"
        value={status}
        tabs={STATUSES.map((s) => ({ value: s, label: TABS[s].label, icon: TABS[s].icon, href: s === "pending" ? "/cases/evidence" : `/cases/evidence?status=${s}` }))}
      />
      <StatCardGrid>
        <StatCard
          label={`${humanise(status)} items`}
          value={n(rows.length)}
          icon={PaperclipIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : "Newest first"}
        />
        <StatCard label="Cases" value={n(cases)} icon={FolderOpenIcon} hint="With evidence in this view" />
        {status === "pending" ? (
          <StatCard
            label="Ready for you to verify"
            value={canVerify ? n(forMe) : "—"}
            icon={UserCheckIcon}
            tone={canVerify && forMe > 0 ? "warning" : "default"}
            hint={canVerify ? "Added by someone else" : "Needs permission to verify evidence"}
          />
        ) : (
          <StatCard label={`${humanise(status)} by you`} value={n(reviewedByMe)} icon={UserCheckIcon} hint="Your second-person checks" />
        )}
        <StatCard
          label="Added by you"
          value={n(mine)}
          icon={UserPenIcon}
          hint={status === "pending" ? "Someone else verifies these" : "In this view"}
        />
      </StatCardGrid>
      <DataTable
        noun="items"
        searchPlaceholder="Case number, business or description"
        columns={columns}
        facets={[
          ...(kinds.length > 1
            ? [{ key: "kind", label: "Kind", allLabel: "Any kind", options: kinds.map((k) => ({ value: k, label: humanise(k) })) }]
            : []),
          ...(mine > 0 && mine < rows.length
            ? [
                {
                  key: "owner",
                  label: "Added by",
                  allLabel: "Added by anyone",
                  options: [
                    { value: "mine", label: "Added by you" },
                    { value: "others", label: "Added by others" },
                  ],
                },
              ]
            : []),
        ]}
        rows={tableRows}
        empty={<EmptyState icon={PaperclipIcon} title={TABS[status].empty.title} description={TABS[status].empty.description} />}
      />
    </>
  );
}
