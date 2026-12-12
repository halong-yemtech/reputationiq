import { CircleDollarSignIcon, HourglassIcon, ReceiptTextIcon, RotateCcwIcon, TrophyIcon } from "lucide-react";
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
import { formatAud } from "@/lib/commercial/pricing";
import { fetchCaseOutcomes } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Successful Outcomes" };

const n = (v: number) => v.toLocaleString("en-AU");

export default async function OutcomesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "cases.read")) return <AccessDenied permission="cases.read" />;
  const rows = await fetchCaseOutcomes(await createClient(), org.organisation_id);
  const chargeable = rows.filter((r) => r.status === "chargeable" && !r.reappeared_at);
  const total = chargeable.reduce((sum, r) => sum + r.total_cents, 0);
  const invoiced = rows.filter((r) => r.status === "invoiced");
  const invoicedTotal = invoiced.reduce((sum, r) => sum + r.total_cents, 0);
  const reappeared = rows.filter((r) => r.reappeared_at).length;
  const statuses = [...new Set(rows.map((r) => r.status))].sort();
  const methods = [...new Set(rows.map((r) => r.method))].sort();

  const tableRows: DataRow[] = rows.map((o) => ({
    id: o.id,
    search: `${o.case_number ? `C-${o.case_number} ${o.case_number}` : ""} ${o.business_name} ${humanise(o.method)} ${humanise(o.status)} ${o.void_reason ?? ""}`,
    facets: { status: o.status, method: o.method, visibility: o.reappeared_at ? "reappeared" : "removed" },
    sort: {
      case: o.case_number,
      business: o.business_name,
      method: o.method,
      verified: o.verified_at,
      fee: o.unit_price_cents,
      gst: o.gst_cents,
      amount: o.total_cents,
      status: o.status,
      reappeared: o.reappeared_at,
    },
    export: { case: o.case_number ? `C-${o.case_number}` : null, method: humanise(o.method), status: humanise(o.status) },
    cells: {
      case: (
        <span className="inline-flex items-center gap-2">
          <Link href={`/cases/${o.case_id}`} className="font-medium text-brand-link tabular-nums hover:underline">
            {o.case_number ? `C-${o.case_number}` : "Case"}
          </Link>
          <SyntheticBadge synthetic={o.is_synthetic} />
        </span>
      ),
      business: (
        <Link href={`/businesses/${o.business_id}`} className="block max-w-64 whitespace-normal text-foreground hover:text-brand-link hover:underline">
          {o.business_name}
        </Link>
      ),
      method: <span className="text-xs">{humanise(o.method)}</span>,
      verified: (
        <span className="text-xs">
          <DateTime value={o.verified_at} />
        </span>
      ),
      amount: (
        <div className="tabular-nums">
          {formatAud(o.total_cents)}
          <div className="text-xs text-foreground-lighter">
            {formatAud(o.unit_price_cents)} + {formatAud(o.gst_cents)} GST
          </div>
        </div>
      ),
      fee: <span className="tabular-nums">{formatAud(o.unit_price_cents)}</span>,
      gst: <span className="tabular-nums">{formatAud(o.gst_cents)}</span>,
      status: (
        <div className="flex flex-wrap gap-1">
          <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
          {o.reappeared_at ? <StatusBadge tone="critical">Reappeared</StatusBadge> : null}
        </div>
      ),
      reappeared: o.reappeared_at ? (
        <span className="text-xs">
          <DateTime value={o.reappeared_at} />
        </span>
      ) : (
        "—"
      ),
    },
  }));

  return (
    <>
      <PageHeader
        title="Successful Outcomes"
        description="Removals verified by Google's written decision or by the agreed method (missing from complete checks the agreed number of days apart, confirmed by a person). One chargeable outcome per case; each is drafted onto an invoice for its agreement automatically."
        actions={
          can(org, "invoices.read") ? (
            <Button variant="outline" asChild>
              <Link href="/invoices?view=draft">
                <ReceiptTextIcon /> Draft invoices
              </Link>
            </Button>
          ) : null
        }
      />
      <StatCardGrid>
        <StatCard
          label="Verified removals"
          value={n(rows.length)}
          icon={TrophyIcon}
          tone="brand"
          hint={rows.length >= 200 ? "Showing the latest 200" : `${n(invoiced.length)} already invoiced`}
        />
        <StatCard label="Chargeable, not yet invoiced" value={n(chargeable.length)} icon={HourglassIcon} tone={chargeable.length > 0 ? "warning" : "default"} hint="Drafted onto the next invoice" />
        <StatCard label="Value incl. GST" value={formatAud(total)} icon={CircleDollarSignIcon} tone="info" hint={`${formatAud(invoicedTotal)} already invoiced`} />
        <StatCard
          label="Reappeared after removal"
          value={n(reappeared)}
          icon={RotateCcwIcon}
          tone={reappeared > 0 ? "critical" : "default"}
          hint="Apply the agreement terms before billing"
        />
      </StatCardGrid>
      <DataTable
        noun="outcomes"
        searchPlaceholder="Case number or business"
        columns={[
          { key: "case", header: "Case", sortable: true },
          { key: "business", header: "Business", sortable: true },
          { key: "method", header: "Method", hideBelow: "lg" },
          { key: "verified", header: "Verified", sortable: true, hideBelow: "md", format: "date" },
          { key: "fee", header: "Fee (ex GST)", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "gst", header: "GST", align: "right", format: "aud_cents", summary: "sum", hidden: true },
          { key: "amount", header: "Amount", align: "right", sortable: true, format: "aud_cents", summary: "sum" },
          { key: "status", header: "Status", sortable: true },
          { key: "reappeared", header: "Reappeared", format: "date", hidden: true },
        ]}
        facets={[
          ...(statuses.length > 1
            ? [{ key: "status", label: "Status", allLabel: "Any status", options: statuses.map((s) => ({ value: s, label: humanise(s) })) }]
            : []),
          ...(methods.length > 1
            ? [{ key: "method", label: "Method", allLabel: "Any method", options: methods.map((m) => ({ value: m, label: humanise(m) })) }]
            : []),
          ...(reappeared > 0
            ? [
                {
                  key: "visibility",
                  label: "Review visibility",
                  allLabel: "Removed or reappeared",
                  options: [
                    { value: "removed", label: "Still removed" },
                    { value: "reappeared", label: "Reappeared" },
                  ],
                },
              ]
            : []),
        ]}
        rows={tableRows}
        defaultSort={{ key: "verified", dir: "desc" }}
        empty={
          <EmptyState
            icon={TrophyIcon}
            title="No verified removals yet"
            description="Outcomes appear here once a person verifies a removal on a submitted case."
            action={
              <Button variant="outline" asChild>
                <Link href="/cases?view=monitoring">Go to Outcome Monitoring</Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}
