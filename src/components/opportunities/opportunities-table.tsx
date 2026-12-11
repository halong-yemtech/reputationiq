import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OpportunityListRow } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { ComplianceBadge, ScoreFlags } from "./score-display";

export function OpportunitiesTable({
  rows,
  leads = false,
  ownerNames,
}: {
  rows: OpportunityListRow[];
  leads?: boolean;
  ownerNames: Map<string, string>;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Business</TableHead>
          <TableHead className="text-right">Score</TableHead>
          <TableHead className="text-right">Expected value</TableHead>
          <TableHead>Cases</TableHead>
          <TableHead>Compliance</TableHead>
          {leads ? (
            <>
              <TableHead>Owner</TableHead>
              <TableHead>Next action</TableHead>
            </>
          ) : (
            <TableHead>Status</TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell className="max-w-64 whitespace-normal align-top">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/opportunities/${o.id}`} className="font-medium text-brand-link hover:underline">
                  {o.business.display_name}
                </Link>
                <SyntheticBadge synthetic={o.is_synthetic} />
              </div>
              <div className="text-xs text-foreground-lighter">
                {[industryName(o.industry_key), [o.business.suburb, o.state].filter(Boolean).join(" ")]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">
              {o.score ?? "—"}
              {o.score_flags.length > 0 ? (
                <div className="mt-1 max-w-48 text-left">
                  <ScoreFlags flags={o.score_flags} />
                </div>
              ) : null}
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">
              {formatAudMicros(o.expected_value_micros)}
              {o.expected_cases !== null ? (
                <div className="text-xs text-foreground-lighter">{o.expected_cases.toFixed(2)} expected cases</div>
              ) : null}
            </TableCell>
            <TableCell className="align-top text-sm">
              {o.confirmed_count} confirmed
              <div className="text-xs text-foreground-light">{o.flagged_count} awaiting a person</div>
              {o.dataset === "sample" ? <div className="text-xs text-warning">From a review sample</div> : null}
            </TableCell>
            <TableCell className="max-w-64 whitespace-normal align-top">
              <ComplianceBadge status={o.compliance_status} />
              {o.compliance_reasons[0] ? (
                <div className="mt-1 text-xs text-foreground-light">{o.compliance_reasons[0]}</div>
              ) : null}
            </TableCell>
            {leads ? (
              <>
                <TableCell className="align-top">{o.owner_id ? (ownerNames.get(o.owner_id) ?? "Member") : "—"}</TableCell>
                <TableCell className="max-w-64 whitespace-normal align-top text-sm">
                  {o.next_action ?? <span className="text-foreground-lighter">None set</span>}
                  {o.next_action_due_at ? (
                    <div className="text-xs text-foreground-light">
                      Due <DateTime value={o.next_action_due_at} />
                    </div>
                  ) : null}
                </TableCell>
              </>
            ) : (
              <TableCell className="align-top">
                <StatusBadge tone={toneForStatus(o.status)}>{humanise(o.status)}</StatusBadge>
                {o.disqualification_code ? (
                  <div className="mt-1 text-xs text-foreground-lighter">{humanise(o.disqualification_code)}</div>
                ) : null}
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
