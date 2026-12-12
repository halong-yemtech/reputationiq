import { CalendarPlusIcon, FileSignatureIcon, UserRoundCheckIcon, UserRoundXIcon, UsersRoundIcon } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { fetchClients } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Clients" };

const DAY_MS = 86_400_000;
const n = (v: number) => v.toLocaleString("en-AU");

/** How many of these times fall within the last `days` days (as of this request). */
function countSince(times: readonly string[], days: number, now = Date.now()): number {
  return times.filter((t) => now - Date.parse(t) <= days * DAY_MS).length;
}

export default async function ClientsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "agreements.read")) return <AccessDenied permission="agreements.read" />;
  const rows = await fetchClients(await createClient(), org.organisation_id);

  const active = rows.filter((c) => c.status === "active").length;
  const recent = countSince(
    rows.map((c) => c.created_at),
    30,
  );

  const initials = (name: string) =>
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join("");

  const tableRows: DataRow[] = rows.map((c) => ({
    id: c.id,
    search: `${c.business_name} ${humanise(c.status)}`,
    facets: { status: c.status, synthetic: c.is_synthetic ? "synthetic" : "real" },
    sort: { business: c.business_name, status: c.status, since: c.created_at },
    export: { status: humanise(c.status), agreement: c.first_agreement_id ?? null },
    cells: {
      business: (
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-[11px] font-semibold text-foreground-light"
          >
            {initials(c.business_name)}
          </span>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Link href={`/businesses/${c.business_id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {c.business_name}
            </Link>
            <SyntheticBadge synthetic={c.is_synthetic} />
          </div>
        </div>
      ),
      status: <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>,
      agreement: c.first_agreement_id ? (
        <Link href={`/agreements/${c.first_agreement_id}`} className="inline-flex items-center gap-1.5 text-brand-link hover:underline">
          <FileSignatureIcon className="size-3.5" aria-hidden />
          View
        </Link>
      ) : (
        "—"
      ),
      since: (
        <span className="text-xs">
          <DateTime value={c.created_at} />
        </span>
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Clients"
        description="Businesses with an accepted agreement and verified authority to act. Review cases (Phase 6) and invoices (Phase 7) attach here."
      />
      <StatCardGrid>
        <StatCard label="Clients" value={n(rows.length)} icon={UsersRoundIcon} tone="brand" hint={rows.length >= 500 ? "Showing the latest 500" : "Every status"} />
        <StatCard label="Active" value={n(active)} icon={UserRoundCheckIcon} tone="info" />
        <StatCard label="Inactive" value={n(rows.length - active)} icon={UserRoundXIcon} />
        <StatCard label="New in the last 30 days" value={n(recent)} icon={CalendarPlusIcon} tone="brand" />
      </StatCardGrid>
      <DataTable
        noun="clients"
        searchPlaceholder="Business name"
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "status", header: "Status", sortable: true },
          { key: "agreement", header: "First agreement" },
          { key: "since", header: "Client since", sortable: true, format: "date" },
        ]}
        facets={[
          {
            key: "status",
            label: "Status",
            allLabel: "Any status",
            options: [
              { value: "active", label: "Active" },
              { value: "inactive", label: "Inactive" },
            ],
          },
          {
            key: "synthetic",
            label: "Record type",
            allLabel: "Real and synthetic",
            options: [
              { value: "real", label: "Real only" },
              { value: "synthetic", label: "Synthetic only" },
            ],
          },
        ]}
        rows={tableRows}
        defaultSort={{ key: "since", dir: "desc" }}
        empty={
          <EmptyState
            icon={UsersRoundIcon}
            title="No clients yet"
            description="A business becomes a client once it accepts an agreement and its authority to act is verified."
            action={
              <Button variant="outline" asChild>
                <Link href="/agreements">Go to agreements</Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}
