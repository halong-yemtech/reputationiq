import { RadioIcon } from "lucide-react";
import Link from "next/link";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import type { ProviderRequestRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";

const options = (values: Iterable<string>, label: (v: string) => string = humanise) =>
  [...new Set(values)].sort().map((value) => ({ value, label: label(value) }));

const purposeOf = (r: ProviderRequestRow) => (r.discovery_run_id ? "discovery_run" : r.business_id ? "business_refresh" : "other");
const PURPOSE_LABELS: Record<string, string> = { discovery_run: "Discovery run", business_refresh: "Business refresh", other: "Other" };

/**
 * The provider request ledger: every call (simulated or live) with its
 * intended use, outcome, latency and cost. Errors are stored already
 * sanitised by the worker (no credentials or response bodies). Inside a
 * card it sits flush with the panel edges.
 */
export function ProviderRequestsTable({
  requests,
  emptyText = "No provider requests yet",
}: {
  requests: ProviderRequestRow[];
  emptyText?: string;
}) {
  const rows: DataRow[] = requests.map((r) => ({
    id: String(r.id),
    search: `${r.provider_key} ${humanise(r.capability)} ${humanise(r.intended_use)} ${humanise(r.status)} ${r.completeness ? humanise(r.completeness) : ""} ${r.error ?? ""} ${PURPOSE_LABELS[purposeOf(r)]}`,
    facets: {
      provider: r.provider_key,
      capability: r.capability,
      use: r.intended_use,
      status: r.status,
      purpose: purposeOf(r),
      data: r.is_synthetic ? "synthetic" : "live",
    },
    sort: {
      when: r.requested_at,
      provider: r.provider_key,
      capability: r.capability,
      status: r.status,
      http: r.http_status,
      items: r.items_returned,
      latency: r.latency_ms,
      cost: r.cost_micros,
      estimate: r.estimated_cost_micros,
      purpose: purposeOf(r),
    },
    export: {
      capability: `${humanise(r.capability)} (use: ${humanise(r.intended_use)})`,
      status: `${humanise(r.status)}${r.completeness && r.completeness !== "complete" ? ` (${humanise(r.completeness)})` : ""}${r.error ? `: ${r.error}` : ""}`,
      purpose: PURPOSE_LABELS[purposeOf(r)],
    },
    cells: {
      when: <DateTime value={r.requested_at} />,
      provider: (
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs">{r.provider_key}</span>
          <SyntheticBadge synthetic={r.is_synthetic} />
        </div>
      ),
      capability: (
        <div>
          {humanise(r.capability)}
          <div className="text-xs text-foreground-lighter">Use: {humanise(r.intended_use)}</div>
        </div>
      ),
      status: (
        <div className="max-w-72 whitespace-normal">
          <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
          {r.completeness && r.completeness !== "complete" ? (
            <span className="ml-1 text-xs text-foreground-light">{humanise(r.completeness)}</span>
          ) : null}
          {r.error ? <p className="mt-1 text-xs text-foreground-light">{r.error}</p> : null}
        </div>
      ),
      http: r.http_status === null ? null : <span className="font-mono text-xs">{r.http_status}</span>,
      items: <span className="tabular-nums">{r.items_returned ?? "—"}</span>,
      latency: <span className="tabular-nums">{r.latency_ms === null ? "—" : `${r.latency_ms} ms`}</span>,
      cost: (
        <span className="tabular-nums">
          {r.cost_micros === null ? (
            <span title="Estimated; not yet finished">~{formatAudMicros(r.estimated_cost_micros)}</span>
          ) : (
            formatAudMicros(r.cost_micros)
          )}
        </span>
      ),
      estimate: <span className="tabular-nums">{formatAudMicros(r.estimated_cost_micros)}</span>,
      purpose: r.discovery_run_id ? (
        <Link href={`/discovery/runs/${r.discovery_run_id}`} className="text-brand-link hover:underline">
          Discovery run
        </Link>
      ) : r.business_id ? (
        <Link href={`/businesses/${r.business_id}`} className="text-brand-link hover:underline">
          Business refresh
        </Link>
      ) : (
        "—"
      ),
    },
  }));

  return (
    <div className="in-data-[slot=card-content]:-mx-(--card-px) in-data-[slot=card-content]:-my-(--card-py)">
      <DataTable
        className="[--card-px:0px] [--card-py:0px] in-data-[slot=card-content]:rounded-none in-data-[slot=card-content]:border-0 in-data-[slot=card-content]:shadow-none"
        noun="requests"
        searchPlaceholder="Provider, capability, outcome or error"
        columns={[
          { key: "when", header: "When", format: "date" },
          { key: "provider", header: "Provider" },
          { key: "capability", header: "Capability" },
          { key: "status", header: "Outcome" },
          { key: "http", header: "HTTP status", align: "right", format: "text", hidden: true },
          { key: "items", header: "Items", align: "right", format: "count", summary: "sum" },
          { key: "latency", header: "Latency (ms)", align: "right", format: "number", summary: "avg" },
          { key: "cost", header: "Cost", align: "right", format: "aud_micros", summary: "sum" },
          { key: "estimate", header: "Estimated cost", align: "right", format: "aud_micros", summary: "sum", hidden: true },
          { key: "purpose", header: "For" },
        ]}
        facets={[
          { key: "provider", label: "Provider", allLabel: "Any provider", options: options(requests.map((r) => r.provider_key), (v) => v) },
          { key: "capability", label: "Capability", allLabel: "Any capability", options: options(requests.map((r) => r.capability)) },
          { key: "use", label: "Intended use", allLabel: "Any use", options: options(requests.map((r) => r.intended_use)) },
          { key: "status", label: "Outcome", allLabel: "Any outcome", options: options(requests.map((r) => r.status)) },
          { key: "purpose", label: "For", allLabel: "Any purpose", options: options(requests.map(purposeOf), (v) => PURPOSE_LABELS[v] ?? humanise(v)) },
          {
            key: "data",
            label: "Data",
            allLabel: "Synthetic and live",
            options: options(
              requests.map((r) => (r.is_synthetic ? "synthetic" : "live")),
              (v) => (v === "synthetic" ? "Synthetic" : "Live"),
            ),
          },
        ]}
        rows={rows}
        defaultSort={{ key: "when", dir: "desc" }}
        empty={<EmptyState icon={RadioIcon} title={emptyText} className="py-8" />}
      />
    </div>
  );
}
