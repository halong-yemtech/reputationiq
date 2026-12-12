import { CalendarClockIcon, MapPinIcon, UserRoundIcon } from "lucide-react";
import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { NameAvatar } from "@/components/common/name-avatar";
import { SortableHead } from "@/components/common/sortable-head";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OpportunityListRow } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ComplianceBadge, ScoreFlags, ScoreMeter } from "./score-display";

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
          <SortableHead sort="score" defaultSort={leads ? "due" : "score"} toggle={false}>
            Score
          </SortableHead>
          <SortableHead sort="value" defaultSort={leads ? "due" : "score"} toggle={false} align="right">
            Expected value
          </SortableHead>
          <TableHead className={cn("hidden md:table-cell", leads && "md:hidden 2xl:table-cell")}>Cases</TableHead>
          <TableHead>Compliance</TableHead>
          {leads ? (
            <>
              <TableHead className="hidden lg:table-cell">Owner</TableHead>
              <SortableHead sort="due" defaultSort="due" firstDir="asc" toggle={false}>
                Next action
              </SortableHead>
            </>
          ) : (
            <TableHead>Status</TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell className="max-w-72 min-w-52 whitespace-normal align-top">
              <div className="flex items-start gap-3">
                <NameAvatar name={o.business.display_name} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/opportunities/${o.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                      {o.business.display_name}
                    </Link>
                  </div>
                  <div className="text-xs text-foreground-lighter">{industryName(o.industry_key)}</div>
                  {o.business.suburb || o.state ? (
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-foreground-lighter">
                      <MapPinIcon className="size-3" aria-hidden />
                      {[o.business.suburb, o.state].filter(Boolean).join(" ")}
                    </div>
                  ) : null}
                </div>
              </div>
            </TableCell>
            <TableCell className="align-top">
              <ScoreMeter score={o.score} />
              {o.score_flags.length > 0 ? (
                <div className="mt-1.5 max-w-56 min-w-44 whitespace-normal">
                  <ScoreFlags flags={o.score_flags} />
                </div>
              ) : null}
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">
              <span className="font-medium text-foreground">{formatAudMicros(o.expected_value_micros)}</span>
              {o.expected_cases !== null ? (
                <div className="text-xs text-foreground-lighter">{o.expected_cases.toFixed(2)} expected cases</div>
              ) : null}
              {/* Leads make room for owner and next action: the case counts move here below 2xl. */}
              {leads ? (
                <div className="text-xs text-foreground-lighter 2xl:hidden">
                  <span className="tabular-nums">{o.confirmed_count}</span> confirmed
                  {o.dataset === "sample" ? <span className="text-warning"> · sample</span> : null}
                </div>
              ) : null}
            </TableCell>
            <TableCell className={cn("hidden align-top text-sm md:table-cell", leads && "md:hidden 2xl:table-cell")}>
              <span className="tabular-nums">{o.confirmed_count}</span> confirmed
              <div className="text-xs text-foreground-lighter">
                <span className="tabular-nums">{o.flagged_count}</span> awaiting a person
              </div>
              {o.dataset === "sample" ? <div className="text-xs text-warning">From a review sample</div> : null}
            </TableCell>
            <TableCell className="max-w-64 min-w-44 whitespace-normal align-top">
              <ComplianceBadge status={o.compliance_status} />
              {o.compliance_reasons[0] ? (
                <div className="mt-1 text-xs text-foreground-lighter">{o.compliance_reasons[0]}</div>
              ) : null}
            </TableCell>
            {leads ? (
              <>
                <TableCell className="hidden align-top lg:table-cell">
                  {o.owner_id ? (
                    <span className="flex max-w-36 items-center gap-1.5" title={ownerNames.get(o.owner_id) ?? "Member"}>
                      <UserRoundIcon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
                      <span className="truncate">{ownerNames.get(o.owner_id) ?? "Member"}</span>
                    </span>
                  ) : (
                    <span className="text-foreground-lighter">Unassigned</span>
                  )}
                </TableCell>
                <TableCell className="max-w-64 whitespace-normal align-top text-sm">
                  {o.next_action ?? <span className="text-foreground-lighter">None set</span>}
                  {o.next_action_due_at ? (
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-foreground-lighter">
                      <CalendarClockIcon className="size-3" aria-hidden />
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
