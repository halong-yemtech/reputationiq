import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ProviderRequestRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";

/**
 * The provider request ledger: every call (simulated or live) with its
 * intended use, outcome, latency and cost. Errors are stored already
 * sanitised by the worker (no credentials or response bodies).
 */
export function ProviderRequestsTable({
  requests,
  emptyText = "No provider requests yet.",
}: {
  requests: ProviderRequestRow[];
  emptyText?: string;
}) {
  if (requests.length === 0) return <p className="p-4 text-sm text-foreground-light">{emptyText}</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>Provider</TableHead>
          <TableHead>Capability</TableHead>
          <TableHead>Outcome</TableHead>
          <TableHead className="text-right">Items</TableHead>
          <TableHead className="text-right">Latency</TableHead>
          <TableHead className="text-right">Cost</TableHead>
          <TableHead>For</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {requests.map((r) => (
          <TableRow key={r.id}>
            <TableCell className="align-top">
              <DateTime value={r.requested_at} />
            </TableCell>
            <TableCell className="align-top">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs">{r.provider_key}</span>
                <SyntheticBadge synthetic={r.is_synthetic} />
              </div>
            </TableCell>
            <TableCell className="align-top">
              {humanise(r.capability)}
              <div className="text-xs text-foreground-lighter">Use: {humanise(r.intended_use)}</div>
            </TableCell>
            <TableCell className="max-w-72 align-top whitespace-normal">
              <StatusBadge tone={toneForStatus(r.status)}>{humanise(r.status)}</StatusBadge>
              {r.completeness && r.completeness !== "complete" ? (
                <span className="ml-1 text-xs text-foreground-light">{humanise(r.completeness)}</span>
              ) : null}
              {r.error ? <p className="mt-1 text-xs text-foreground-light">{r.error}</p> : null}
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">{r.items_returned ?? "—"}</TableCell>
            <TableCell className="text-right align-top tabular-nums">
              {r.latency_ms === null ? "—" : `${r.latency_ms} ms`}
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">
              {r.cost_micros === null ? (
                <span title="Estimated; not yet finished">~{formatAudMicros(r.estimated_cost_micros)}</span>
              ) : (
                formatAudMicros(r.cost_micros)
              )}
            </TableCell>
            <TableCell className="align-top">
              {r.discovery_run_id ? (
                <Link href={`/discovery/runs/${r.discovery_run_id}`} className="text-brand-link hover:underline">
                  Discovery run
                </Link>
              ) : r.business_id ? (
                <Link href={`/businesses/${r.business_id}`} className="text-brand-link hover:underline">
                  Business refresh
                </Link>
              ) : (
                "—"
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
