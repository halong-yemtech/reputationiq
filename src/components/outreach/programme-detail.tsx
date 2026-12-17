import type { ReactNode } from "react";
import { DateTime } from "@/components/common/date-time";
import { DetailGrid, DetailItem, DetailLayout, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { StatCard, StatCardGrid, toneWhen } from "@/components/common/stat-card";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ExclusionRuleRow, OutreachProgramme, RampLogRow } from "@/lib/data/queries";
import { skipReasonLabel } from "@/lib/email/programme";
import { businessDaysLabel, LIMITED_BY_LABELS, RAMP_REASON_LABELS, RAMP_RULES, type RampReason } from "@/lib/email/ramp";
import { formatAudMicros } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ExclusionRules } from "./exclusion-rules";

const n = (v: number) => v.toLocaleString("en-AU");
const pct = (bp: number) => `${(bp / 100).toLocaleString("en-AU", { maximumFractionDigits: 2 })}%`;
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : "—");
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

const DECISION: Record<RampLogRow["decision"], { label: string; tone: Tone }> = {
  start: { label: "Start", tone: "info" },
  up: { label: "Up", tone: "ok" },
  down: { label: "Down", tone: "critical" },
  hold: { label: "Hold", tone: "neutral" },
};

/** A three-part bar (enrolled, skipped, pending) with a text legend; colour is never the only signal. */
function CycleBar({ enrolled, skipped, pending }: { enrolled: number; skipped: number; pending: number }) {
  const total = enrolled + skipped + pending;
  const w = (v: number) => (total > 0 ? `${(v / total) * 100}%` : "0%");
  return (
    <div className="space-y-2">
      <div className="flex h-2 overflow-hidden rounded-full bg-surface-200" aria-hidden>
        <div className="h-full bg-success" style={{ width: w(enrolled) }} />
        <div className="h-full bg-foreground-muted" style={{ width: w(skipped) }} />
      </div>
      <p className="text-xs text-foreground-light">
        <span className="font-medium text-foreground">{n(enrolled)}</span> emailed · <span className="font-medium text-foreground">{n(skipped)}</span>{" "}
        skipped · <span className="font-medium text-foreground">{n(pending)}</span> still to take, of {n(total)} in this cycle
      </p>
    </div>
  );
}

function FunnelTable<T extends { sent: number; delivered: number; bounced: number; complained: number; opened: number; clicked: number; visited: number; replied: number; ordered: number }>({
  rows,
  first,
  firstHeader,
  extra,
}: {
  rows: T[];
  first: (row: T) => ReactNode;
  firstHeader: string;
  extra?: { header: string; cell: (row: T) => ReactNode }[];
}) {
  const stages: { key: keyof T & string; header: string }[] = [
    { key: "sent", header: "Sent" },
    { key: "delivered", header: "Delivered" },
    { key: "bounced", header: "Bounced" },
    { key: "complained", header: "Complaints" },
    { key: "opened", header: "Opened" },
    { key: "clicked", header: "Clicked" },
    { key: "visited", header: "Visited" },
    { key: "replied", header: "Replied" },
    { key: "ordered", header: "Ordered" },
  ];
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{firstHeader}</TableHead>
          {extra?.map((e) => (
            <TableHead key={e.header} className="text-right">
              {e.header}
            </TableHead>
          ))}
          {stages.map((s) => (
            <TableHead key={s.key} className="text-right">
              {s.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={i}>
            <TableCell className="font-medium">{first(r)}</TableCell>
            {extra?.map((e) => (
              <TableCell key={e.header} className="text-right tabular-nums">
                {e.cell(r)}
              </TableCell>
            ))}
            {stages.map((s) => (
              <TableCell key={s.key} className="text-right tabular-nums">
                {n(r[s.key] as number)}
                {s.key !== "sent" && r.sent > 0 ? (
                  <span className="block text-[11px] text-foreground-lighter">{share(r[s.key] as number, r.sent)}</span>
                ) : null}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * The programme page below the header: the cycle, today, the ramp, delivery health, skipped
 * businesses, the funnel and the shared exclusion rules (docs/OUTREACH_PROGRAMME.md §8.1).
 */
export function ProgrammeDetail({
  programme: p,
  rules,
  organisationId,
  canManage,
  edit,
}: {
  programme: OutreachProgramme;
  rules: ExclusionRuleRow[] | null;
  organisationId: string;
  canManage: boolean;
  edit?: ReactNode;
}) {
  const q = p.queue;
  const t = p.today;
  const levelCount = p.ramp.levels.length;
  const bounceTone = p.health.sent >= RAMP_RULES.minSample && p.health.bounce_bp >= RAMP_RULES.downBounceBp ? "critical" : p.health.bounce_bp >= RAMP_RULES.upBounceBp ? "warning" : "default";
  const complaintTone =
    p.health.sent >= RAMP_RULES.minSample && p.health.complaint_bp >= RAMP_RULES.downComplaintBp
      ? "critical"
      : p.health.complaint_bp >= RAMP_RULES.upComplaintBp
        ? "warning"
        : "default";
  const cycleDone = p.cycle.completed_at !== null;

  return (
    <>
      <StatCardGrid>
        <StatCard
          label={`Cycle ${p.cycle.current || "—"}`}
          value={q.total > 0 ? share(q.enrolled + q.skipped, q.total) : "Not started"}
          hint={cycleDone ? `Complete · next starts ${p.cycle.next_cycle_on ? day(p.cycle.next_cycle_on) : "soon"}` : `${n(q.pending)} businesses still to take`}
        />
        <StatCard
          label="Sent today"
          value={`${n(t.sent)} / ${n(t.cap)}`}
          hint={t.is_business_day ? `Limited by: ${(LIMITED_BY_LABELS[t.limited_by] ?? t.limited_by).toLowerCase()}` : "Not a sending day"}
        />
        <StatCard label="Ramp" value={`${n(t.level_cap)} a day`} hint={`Level ${p.ramp.level} of ${levelCount} · ceiling ${n(t.ceiling)}`} />
        <StatCard
          label="Hard bounces, 7 days"
          value={pct(p.health.bounce_bp)}
          tone={toneWhen(bounceTone, p.health.bounce_bp)}
          hint={`${pct(p.health.complaint_bp)} complaints · ${n(p.health.sent)} sent`}
        />
      </StatCardGrid>

      <DetailLayout
        main={
          <>
            <SectionCard
              title="Cycle progress"
              description="Every business in the audience once per cycle, in a random order fixed when it was queued."
            >
              <div className="space-y-4">
                <CycleBar enrolled={q.enrolled} skipped={q.skipped} pending={q.pending} />
                <DetailGrid columns={3}>
                  <DetailItem label="Started">{p.cycle.started_at ? <DateTime value={p.cycle.started_at} /> : "Not yet"}</DetailItem>
                  <DetailItem label={cycleDone ? "Completed" : "Remaining at the ramp"}>
                    {cycleDone && p.cycle.completed_at ? (
                      <DateTime value={p.cycle.completed_at} />
                    ) : (
                      <>
                        {businessDaysLabel(p.projection.business_days)}
                        <span className="block text-xs text-foreground-lighter">{n(p.projection.business_days)} business days, if healthy</span>
                      </>
                    )}
                  </DetailItem>
                  <DetailItem label="Budget this cycle">
                    <span className="tabular-nums">
                      {formatAudMicros(p.budget.cycle_spent_micros)} of {formatAudMicros(p.budget.budget_micros)}
                    </span>
                  </DetailItem>
                </DetailGrid>
              </div>
            </SectionCard>

            <SectionCard
              title="Ramp"
              description={`Evaluated once each business day on this programme's own email of the last 7 days. Up after ${RAMP_RULES.minDaysAtLevel} business days below ${pct(RAMP_RULES.upBounceBp)} bounces and ${pct(RAMP_RULES.upComplaintBp)} complaints; down at ${pct(RAMP_RULES.downBounceBp)} or ${pct(RAMP_RULES.downComplaintBp)}; at least ${RAMP_RULES.minSample} emails, else it holds.`}
            >
              <div className="space-y-4">
                <ol className="flex flex-wrap gap-1" aria-label="Ramp levels">
                  {p.ramp.levels.map((cap, i) => {
                    const current = i + 1 === p.ramp.level;
                    const above = cap > t.ceiling;
                    return (
                      <li
                        key={cap}
                        aria-current={current ? "step" : undefined}
                        className={cn(
                          "rounded-md border px-1.5 py-0.5 text-xs tabular-nums",
                          current ? "border-success bg-success/10 font-semibold text-foreground" : "bg-surface-100 text-foreground-light",
                          above && "opacity-50",
                        )}
                      >
                        {n(cap)}
                      </li>
                    );
                  })}
                </ol>
                <p className="text-xs text-foreground-lighter">
                  At level {p.ramp.level}
                  {p.ramp.level_since ? ` since ${day(p.ramp.level_since)}` : ""}. Next evaluation {day(p.ramp.next_evaluation_on)}, before the
                  first send.
                </p>
                {p.ramp.log.length === 0 ? (
                  <p className="text-sm text-foreground-lighter">No decisions yet: the first is made when the programme starts.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Day</TableHead>
                        <TableHead>Decision</TableHead>
                        <TableHead className="text-right">Day&apos;s cap</TableHead>
                        <TableHead className="text-right">Sent, 7 days</TableHead>
                        <TableHead className="text-right">Bounces</TableHead>
                        <TableHead className="text-right">Complaints</TableHead>
                        <TableHead className="hidden md:table-cell">Why</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {p.ramp.log.map((l) => (
                        <TableRow key={l.day}>
                          <TableCell>{day(l.day)}</TableCell>
                          <TableCell>
                            <StatusBadge tone={DECISION[l.decision].tone}>{DECISION[l.decision].label}</StatusBadge>
                            <span className="ml-2 text-xs text-foreground-lighter">level {l.level}</span>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{n(l.day_cap)}</TableCell>
                          <TableCell className="text-right tabular-nums">{n(l.sent)}</TableCell>
                          <TableCell className="text-right tabular-nums">{pct(l.bounce_bp)}</TableCell>
                          <TableCell className="text-right tabular-nums">{pct(l.complaint_bp)}</TableCell>
                          <TableCell className="hidden text-xs text-foreground-light md:table-cell">
                            {RAMP_REASON_LABELS[l.reason as RampReason] ?? l.reason}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </SectionCard>

            <SectionCard
              title="Funnel by cycle"
              description="Visits and orders within 30 days of a business's programme email are credited to it. Opens and clicks need tracking on the sending identity (always simulated in simulation)."
              contentClassName="p-0"
            >
              {p.funnel.by_cycle.length === 0 ? (
                <EmptyState title="Nothing sent yet" description="The funnel fills as the programme sends." />
              ) : (
                <FunnelTable
                  rows={p.funnel.by_cycle}
                  firstHeader="Cycle"
                  first={(r) => `Cycle ${r.cycle}`}
                  extra={[
                    { header: "Queued", cell: (r) => n(r.queued) },
                    { header: "Skipped", cell: (r) => n(r.skipped) },
                  ]}
                />
              )}
            </SectionCard>

            <SectionCard title="Funnel by template version" description="Each email records the version it used, so the effect of each update shows here." contentClassName="p-0">
              {p.funnel.by_version.length === 0 ? (
                <EmptyState title="Nothing sent yet" description="Each template version gets a row once it is used." />
              ) : (
                <FunnelTable
                  rows={p.funnel.by_version}
                  firstHeader="Version"
                  first={(r) => (
                    <>
                      v{r.version}
                      {r.status !== "approved" ? <span className="ml-1 text-xs font-normal text-foreground-lighter">({r.status})</span> : null}
                    </>
                  )}
                />
              )}
            </SectionCard>

            <SectionCard
              title="Exclusions"
              description="Shared by every programme of the company: checked when a cycle is queued, when each business is taken and again before each email is sent."
            >
              {rules === null ? (
                <p className="text-sm text-foreground-lighter">Exclusion rules are unavailable until the database has the outreach programme migration.</p>
              ) : (
                <ExclusionRules organisationId={organisationId} rules={rules} canManage={canManage} />
              )}
            </SectionCard>
            {edit}
          </>
        }
        side={
          <>
            <SectionCard title="Today" description={t.is_business_day ? `${day(t.date)}, in hourly batches` : `${day(t.date)} is not a sending day`}>
              <DetailGrid columns={2}>
                <DetailItem label="Cap">
                  <span className="tabular-nums">{n(t.cap)}</span>
                  <span className="block text-xs text-foreground-lighter">{LIMITED_BY_LABELS[t.limited_by] ?? t.limited_by}</span>
                </DetailItem>
                <DetailItem label="Hourly batch">
                  <span className="tabular-nums">{n(t.hourly_batch)}</span>
                  <span className="block text-xs text-foreground-lighter">{n(t.enrolled_this_hour)} taken this hour</span>
                </DetailItem>
                <DetailItem label="Taken today">
                  <span className="tabular-nums">{n(t.enrolled)}</span>
                </DetailItem>
                <DetailItem label="Sent today">
                  <span className="tabular-nums">{n(t.sent)}</span>
                </DetailItem>
                <DetailItem label="Ramp level cap">
                  <span className="tabular-nums">{n(t.level_cap)}</span>
                </DetailItem>
                <DetailItem label="Identity cap">
                  {t.identity_cap === null ? (
                    <span className="text-xs text-foreground-lighter">Applies to real email to businesses only</span>
                  ) : (
                    <span className="tabular-nums">{n(t.identity_cap)}</span>
                  )}
                </DetailItem>
              </DetailGrid>
              {p.test_mode ? (
                <p className="mt-4 text-xs text-foreground-light">
                  Test inbox:{" "}
                  {p.test_inbox.live
                    ? `${n(p.test_inbox.live_today)} of at most ${n(p.test_inbox.live_cap)} really sent today; the rest are simulated.`
                    : "real email is off; every email is simulated."}
                </p>
              ) : null}
            </SectionCard>

            <SectionCard title="Health, 7 days" description="This programme's own email. The sending identity's guard still suspends it at its own limits.">
              <DetailGrid columns={2}>
                <DetailItem label="Sent">
                  <span className="tabular-nums">{n(p.health.sent)}</span>
                </DetailItem>
                <DetailItem label="Delivered">
                  <span className="tabular-nums">{n(p.health.delivered)}</span>
                </DetailItem>
                <DetailItem label="Hard bounces">
                  <span className={cn("tabular-nums", bounceTone === "critical" ? "text-destructive" : bounceTone === "warning" ? "text-warning" : "")}>
                    {n(p.health.hard_bounced)} · {pct(p.health.bounce_bp)}
                  </span>
                </DetailItem>
                <DetailItem label="Complaints">
                  <span className={cn("tabular-nums", complaintTone === "critical" ? "text-destructive" : complaintTone === "warning" ? "text-warning" : "")}>
                    {n(p.health.complained)} · {pct(p.health.complaint_bp)}
                  </span>
                </DetailItem>
              </DetailGrid>
            </SectionCard>

            <SectionCard title="Skipped this cycle" description="Counted when the cycle is queued and when each business is taken." contentClassName="p-0">
              {q.by_reason.length === 0 ? (
                <p className="px-6 pb-6 text-sm text-foreground-lighter">Nobody skipped.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Reason</TableHead>
                      <TableHead className="text-right">Businesses</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {q.by_reason.map((r) => (
                      <TableRow key={r.reason}>
                        <TableCell>{skipReasonLabel(r.reason)}</TableCell>
                        <TableCell className="text-right tabular-nums">{n(r.count)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </SectionCard>

            <SectionCard title="Template" description={p.template.name ?? undefined}>
              {p.template.latest_version ? (
                <p className="text-sm text-foreground-light">Follows the latest approved version, now v{p.template.latest_version}.</p>
              ) : (
                <p className="text-sm text-warning">No approved version: nothing is sent until one is approved.</p>
              )}
            </SectionCard>
          </>
        }
      />
    </>
  );
}
