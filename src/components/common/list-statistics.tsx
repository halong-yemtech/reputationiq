import {
  ActivityIcon,
  AlertTriangleIcon,
  BanknoteIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  CircleDollarSignIcon,
  GaugeIcon,
  GlobeIcon,
  HandIcon,
  HashIcon,
  InboxIcon,
  MailIcon,
  MessageSquareIcon,
  SendIcon,
  ShieldCheckIcon,
  StarIcon,
  UserXIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { cache, type ReactNode } from "react";
import { AnalysisDisclosure } from "@/components/common/analysis-disclosure";
import { AnalysisSheet } from "@/components/common/analysis-sheet";
import { BarList, ChartCard, Sparkline, TrendChart } from "@/components/common/charts";
import { HeroBaseline, HeroTile, HeroTiles, HeroTilesSkeleton, HeroTilesUnavailable } from "@/components/common/hero-tiles";
import { StatGridSkeleton } from "@/components/common/skeletons";
import { StatCard, StatCardGrid, type StatTone, toneWhen } from "@/components/common/stat-card";
import { StatStrip, StatStripSkeleton } from "@/components/common/stat-strip";
import { humanise } from "@/components/common/status-badge";
import {
  fetchListStatistics,
  statBuckets,
  statDays,
  statFigure,
  type ListStatistics as Stats,
  type StatBucket,
  type StatList,
} from "@/lib/data/queries";
import { STAGE_META } from "@/components/businesses/stage-badge";
import { industryName } from "@/lib/discovery/reference";
import { describeDomain } from "@/lib/events/catalog";
import { formatValue, type ValueFormat } from "@/lib/format-value";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

/*
 * Statistics for everything a server-paged list's filters select (not just
 * the page on screen), from one get_list_statistics call streamed beside the
 * table: headline cards always, breakdown charts and a 30-day series behind
 * a Show analysis switch. Counts are exact up to a cap; past it the
 * breakdowns describe the newest rows and say so.
 */

interface CardSpec {
  label: string;
  icon: LucideIcon;
  tone?: StatTone;
  value: (s: Stats) => number | null;
  format?: ValueFormat;
  /** Shown under the value; may use the statistics. */
  hint?: (s: Stats) => string | null;
  /** A daily series to draw as a sparkline. */
  spark?: string;
}

interface BreakdownSpec {
  title: string;
  /** Key of a [{key, count}] breakdown, or "rating.bands". */
  key: string;
  label?: (key: string) => string;
  /** Keep the server's order (bands) instead of largest first. */
  ordered?: boolean;
}

interface Preset {
  noun: string;
  cap: number;
  cards: CardSpec[];
  daily?: { key: string; title: string; label: string };
  breakdowns: BreakdownSpec[];
}

const bucket = (s: Stats, key: string, value: string) => statBuckets(s, key).find((b) => b.key === value)?.count ?? 0;
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}% of matching` : null);
const label = (key: string) => (key === "none" ? "Not set" : humanise(key));
const stars = (key: string) => (key === "none" ? "Not set" : `${key} star${key === "1" ? "" : "s"}`);
const industry = (key: string) => (key === "none" ? "Not set" : industryName(key));
const domain = (key: string) => (key === "none" ? "Not set" : describeDomain(key));
const stage = (key: string) => STAGE_META[key as keyof typeof STAGE_META]?.label ?? humanise(key);

const PRESETS: Record<StatList, Preset> = {
  businesses: {
    noun: "businesses",
    cap: 100_000,
    cards: [
      { label: "Matching businesses", icon: UsersIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "first_seen_daily" },
      {
        label: "Average rating",
        icon: StarIcon,
        tone: "rating",
        value: (s) => s.rating?.mean ?? null,
        format: "number",
        hint: (s) =>
          s.rating && s.rating.rated > 0
            ? `Median ${formatValue("number", s.rating.median)} · ${formatValue("count", s.rating.rated)} rated`
            : "No ratings yet",
      },
      {
        label: "Reviews on record",
        icon: MessageSquareIcon,
        value: (s) => s.rating?.review_count_total ?? null,
        format: "count",
        hint: (s) => (s.rating?.rating_sampled ? "Across the newest 20,000" : null),
      },
      {
        label: "With a website",
        icon: GlobeIcon,
        value: (s) => statFigure(s, "with_website"),
        format: "count",
        hint: (s) => {
          const phone = statFigure(s, "with_phone") ?? 0;
          return `${share(statFigure(s, "with_website") ?? 0, s.count) ?? "—"} · ${formatValue("count", phone)} with a phone`;
        },
      },
    ],
    daily: { key: "first_seen_daily", title: "First seen", label: "Businesses" },
    breakdowns: [
      { title: "Rating", key: "rating.bands", label: (k) => `${k} stars`, ordered: true },
      { title: "Stage", key: "by_stage", label: stage },
      { title: "State", key: "by_state", label: (k) => (k === "none" ? "Not set" : k) },
      { title: "Industry", key: "by_industry", label: industry },
      { title: "Business structure", key: "by_structure", label },
      { title: "Record status", key: "by_status", label },
      { title: "Source", key: "by_source", label },
    ],
  },
  assessments: {
    noun: "assessments",
    cap: 50_000,
    cards: [
      { label: "Matching assessments", icon: ShieldCheckIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "assessed_daily" },
      { label: "Average review rating", icon: StarIcon, tone: "rating", value: (s) => statFigure(s, "mean_rating"), format: "number" },
      {
        label: "Awaiting verification",
        icon: HandIcon,
        tone: "warning",
        value: (s) => bucket(s, "by_verification", "unverified"),
        format: "count",
        hint: (s) => share(bucket(s, "by_verification", "unverified"), s.count),
      },
      {
        label: "Confirmed or corrected",
        icon: CheckCheckIcon,
        value: (s) => bucket(s, "by_verification", "confirmed") + bucket(s, "by_verification", "corrected"),
        format: "count",
        hint: (s) => share(bucket(s, "by_verification", "confirmed") + bucket(s, "by_verification", "corrected"), s.count),
      },
    ],
    daily: { key: "assessed_daily", title: "Assessed", label: "Assessments" },
    breakdowns: [
      { title: "Classification", key: "by_classification", label },
      { title: "Eligibility", key: "by_eligibility", label },
      { title: "Verification", key: "by_verification", label },
      { title: "Review rating", key: "by_rating", label: stars },
      { title: "Sentiment", key: "by_sentiment", label },
      { title: "Confidence", key: "by_confidence", label },
    ],
  },
  opportunities: {
    noun: "opportunities",
    cap: 100_000,
    cards: [
      {
        label: "Matching {noun}",
        icon: UsersIcon,
        tone: "brand",
        value: (s) => s.count,
        format: "count",
        hint: (s) => `Average score ${formatValue("number", statFigure(s, "mean_score"))}`,
      },
      { label: "Expected value", icon: CircleDollarSignIcon, value: (s) => statFigure(s, "expected_value_micros"), format: "aud_micros" },
      { label: "Expected revenue", icon: BanknoteIcon, value: (s) => statFigure(s, "expected_revenue_micros"), format: "aud_micros" },
      {
        label: "Overdue next actions",
        icon: CalendarClockIcon,
        tone: "warning",
        value: (s) => statFigure(s, "overdue_actions"),
        format: "count",
        hint: (s) => `${formatValue("count", statFigure(s, "unassigned"))} unassigned`,
      },
    ],
    breakdowns: [
      { title: "Score", key: "score_bands", label, ordered: true },
      { title: "Status", key: "by_status", label },
      { title: "Compliance", key: "by_compliance", label },
      { title: "Stage", key: "by_stage", label: stage },
      { title: "State", key: "by_state", label: (k) => (k === "none" ? "Not set" : k) },
      { title: "Industry", key: "by_industry", label: industry },
    ],
  },
  email_messages: {
    noun: "messages",
    cap: 100_000,
    cards: [
      { label: "Matching messages", icon: MailIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "sent_daily" },
      {
        label: "Sent or delivered",
        icon: SendIcon,
        value: (s) => bucket(s, "by_status", "sent") + bucket(s, "by_status", "delivered"),
        format: "count",
        hint: (s) => share(bucket(s, "by_status", "sent") + bucket(s, "by_status", "delivered"), s.count),
      },
      {
        label: "Blocked",
        icon: AlertTriangleIcon,
        tone: "warning",
        value: (s) => bucket(s, "by_status", "blocked"),
        format: "count",
        hint: (s) => share(bucket(s, "by_status", "blocked"), s.count),
      },
      { label: "Sending cost", icon: CircleDollarSignIcon, value: (s) => statFigure(s, "cost_micros"), format: "aud_micros" },
    ],
    daily: { key: "sent_daily", title: "Sent", label: "Messages sent" },
    breakdowns: [
      { title: "Status", key: "by_status", label },
      { title: "Kind", key: "by_kind", label },
      { title: "Campaign", key: "by_campaign", label: (k) => k },
    ],
  },
  conversations: {
    noun: "conversations",
    cap: 100_000,
    cards: [
      { label: "Matching conversations", icon: InboxIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "inbound_daily" },
      {
        label: "Needs attention",
        icon: AlertTriangleIcon,
        tone: "warning",
        value: (s) => bucket(s, "by_status", "needs_attention"),
        format: "count",
        hint: (s) => share(bucket(s, "by_status", "needs_attention"), s.count),
      },
      { label: "Unread messages", icon: MailIcon, value: (s) => statFigure(s, "unread_messages"), format: "count" },
      { label: "Taken over by staff", icon: HandIcon, value: (s) => statFigure(s, "taken_over"), format: "count" },
    ],
    daily: { key: "inbound_daily", title: "Latest inbound message", label: "Conversations" },
    breakdowns: [
      { title: "Status", key: "by_status", label },
      { title: "Awaiting", key: "by_awaiting", label },
      { title: "Latest category", key: "by_category", label },
    ],
  },
  activity: {
    noun: "events",
    cap: 50_000,
    cards: [
      { label: "Matching events", icon: ActivityIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "daily" },
      { label: "Areas", icon: GaugeIcon, value: (s) => statBuckets(s, "by_domain").length, format: "count", hint: (s) => topLine(statBuckets(s, "by_domain"), domain) },
      { label: "Event types", icon: HashIcon, value: (s) => statBuckets(s, "by_event_type").length, format: "count", hint: (s) => topLine(statBuckets(s, "by_event_type"), (k) => k) },
      {
        label: "By people",
        icon: UsersIcon,
        value: (s) => bucket(s, "by_actor_type", "user"),
        format: "count",
        hint: (s) => share(bucket(s, "by_actor_type", "user"), s.count),
      },
    ],
    daily: { key: "daily", title: "Events", label: "Events" },
    breakdowns: [
      { title: "Area", key: "by_domain", label: domain },
      { title: "Event type", key: "by_event_type", label: (k) => k },
      { title: "Record type", key: "by_entity_type", label },
      { title: "Actor", key: "by_actor_type", label },
    ],
  },
  audit: {
    noun: "entries",
    cap: 50_000,
    cards: [
      { label: "Matching entries", icon: ShieldCheckIcon, tone: "brand", value: (s) => s.count, format: "count", spark: "daily" },
      { label: "Actions", icon: HashIcon, value: (s) => statBuckets(s, "by_action").length, format: "count", hint: (s) => topLine(statBuckets(s, "by_action"), (k) => k) },
      { label: "Record types", icon: GaugeIcon, value: (s) => statBuckets(s, "by_entity_type").length, format: "count", hint: (s) => topLine(statBuckets(s, "by_entity_type"), label) },
      {
        label: "By the system",
        icon: UserXIcon,
        value: (s) => s.count - bucket(s, "by_actor_type", "user"),
        format: "count",
        hint: (s) => share(s.count - bucket(s, "by_actor_type", "user"), s.count),
      },
    ],
    daily: { key: "daily", title: "Entries", label: "Entries" },
    breakdowns: [
      { title: "Action", key: "by_action", label: (k) => k },
      { title: "Record type", key: "by_entity_type", label },
      { title: "Actor", key: "by_actor_type", label },
    ],
  },
};

function topLine(buckets: StatBucket[], name: (k: string) => string): string | null {
  const top = buckets[0];
  return top ? `Most: ${name(top.key)} (${formatValue("count", top.count)})` : null;
}

/** At most eight bars; the rest fold into "Other" so the chart stays readable. */
function bars(buckets: StatBucket[], spec: BreakdownSpec) {
  const name = spec.label ?? label;
  const sorted = spec.ordered ? buckets : [...buckets].sort((a, b) => b.count - a.count);
  const items = sorted.map((b) => ({ label: name(b.key), value: b.count }));
  if (items.length <= 8) return items;
  const rest = items.slice(7).reduce((sum, i) => sum + i.value, 0);
  return [...items.slice(0, 7), { label: `Other (${items.length - 7})`, value: rest }];
}

function bucketsFor(stats: Stats, key: string): StatBucket[] {
  return key === "rating.bands" ? (stats.rating?.bands ?? []) : statBuckets(stats, key);
}

/**
 * Cards and analysis for a server-paged list. Render it inside <Suspense> so
 * the table never waits for it; if the statistics cannot be read it says so
 * and the list still works.
 */
/** One statistics request per list and filters per page render, shared by the preload and the component. */
const loadStatistics = cache(async (list: StatList, orgId: string, key: string): Promise<Stats> =>
  fetchListStatistics(await createClient(), orgId, list, JSON.parse(key) as Record<string, unknown>),
);

/** Filters as a stable key: keys sorted, empty values dropped, so the preload and the component match. */
function statisticsKey(filters: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(filters)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
}

/**
 * Starts a list's statistics request at the top of the page, so it runs while
 * the page loads its rows instead of after them. Pass the same filters as
 * <ListStatistics>; failures surface there.
 */
export function preloadListStatistics(list: StatList, orgId: string, filters: Record<string, unknown>): void {
  loadStatistics(list, orgId, statisticsKey(filters)).catch(() => undefined);
}

/** The same statistics as data, shared with any preload or component in this request. */
export function loadListStatistics(list: StatList, orgId: string, filters: Record<string, unknown>): Promise<Stats> {
  return loadStatistics(list, orgId, statisticsKey(filters));
}

/** The scope sentence and the breakdown charts shared by every variant and by ListAnalysis. */
function analysisParts(preset: Preset, stats: Stats, rows: string, filtered: boolean) {
  const days = preset.daily ? statDays(stats, preset.daily.key) : [];
  const total = days.reduce((sum, d) => sum + d.count, 0);
  const charts = preset.breakdowns
    .map((spec) => ({ spec, items: bars(bucketsFor(stats, spec.key), spec) }))
    .filter((c) => c.items.length > 0);

  const scope = (
    <>
      Statistics cover all {formatValue("count", stats.count)}
      {stats.sampled ? "+" : ""} {filtered ? "matching " : ""}
      {rows}, not just this page.
    </>
  );
  const breakdowns = (wide: boolean) => (
    <div className={wide ? "grid gap-4 lg:grid-cols-2 2xl:grid-cols-3" : "grid gap-4 md:grid-cols-2"}>
      {preset.daily ? (
        <ChartCard
          title={`${preset.daily.title}, last 30 days`}
          description={`${formatValue("count", total)} in the period`}
          className={wide ? "lg:col-span-2 2xl:col-span-3" : "md:col-span-2"}
          table={<DayTable days={days} label={preset.daily.label} />}
        >
          <TrendChart
            data={days.map((d) => ({ date: d.day, value: d.count }))}
            series={[{ key: "value", label: preset.daily.label }]}
            kind="bar"
            height={200}
          />
        </ChartCard>
      ) : null}
      {charts.map(({ spec, items }) => (
        <ChartCard key={spec.key} title={`By ${spec.title.toLowerCase()}`} table={<BucketTable items={items} heading={spec.title} total={stats.count} />}>
          <BarList items={items} />
        </ChartCard>
      ))}
    </div>
  );

  return { scope, breakdowns };
}

function analysisSheet(
  preset: Preset,
  stats: Stats,
  rows: string,
  scope: ReactNode,
  breakdowns: (wide: boolean) => ReactNode,
  size: "default" | "sm" = "sm",
) {
  return (
    <AnalysisSheet
      size={size}
      title={`Analysis: ${rows}`}
      description={
        <>
          {scope}
          {stats.sampled ? ` Breakdowns describe the newest ${formatValue("count", preset.cap)}.` : null}
        </>
      }
    >
      {breakdowns(false)}
    </AnalysisSheet>
  );
}

/**
 * Just the Analysis button and its side panel, for pages that draw their own
 * headline figures. Shares the statistics read with any preload in the request.
 */
export async function ListAnalysis({
  list,
  orgId,
  filters,
  filtered = false,
  noun,
  size = "default",
}: {
  list: StatList;
  orgId: string;
  filters: Record<string, unknown>;
  filtered?: boolean;
  noun?: string;
  /** The button's size, to match the header's other actions. */
  size?: "default" | "sm";
}) {
  const preset = PRESETS[list];
  const rows = noun ?? preset.noun;
  let stats: Stats;
  try {
    stats = await loadStatistics(list, orgId, statisticsKey(filters));
  } catch {
    return null;
  }
  const { scope, breakdowns } = analysisParts(preset, stats, rows, filtered);
  return analysisSheet(preset, stats, rows, scope, breakdowns, size);
}

export async function ListStatistics({
  list,
  orgId,
  filters,
  filtered = false,
  cards = true,
  noun,
  analysisClassName,
  variant = "cards",
  actions,
}: {
  list: StatList;
  orgId: string;
  /** The same filters the list uses (paging excluded). */
  filters: Record<string, unknown>;
  /** Whether filters narrow the list, for the wording. */
  filtered?: boolean;
  /** Leave out the headline cards when the page already shows its own. */
  cards?: boolean;
  /** What the rows are called on this page, when not the list's usual word. */
  noun?: string;
  /** Classes for the open analysis panel (see AnalysisDisclosure). */
  analysisClassName?: string;
  /**
   * cards: headline cards, then the breakdowns behind Show analysis.
   * strip: one slim row of figures with the breakdowns in a side panel, for
   * pages that give the height to their table.
   * tiles: the strip's figures as small cards of their own, for a row above
   * the table's panel.
   * hero: the figures as the hero tiles of All Businesses, for PageHeader's
   * children; put ListAnalysis in the header's actions for the breakdowns.
   */
  variant?: "cards" | "strip" | "tiles" | "hero";
  /** Buttons at the right of the strip (strip variant), e.g. Clear filters. */
  actions?: ReactNode;
}) {
  const preset = PRESETS[list];
  const rows = noun ?? preset.noun;
  let stats: Stats;
  try {
    stats = await loadStatistics(list, orgId, statisticsKey(filters));
  } catch {
    if (variant === "hero") return <HeroTilesUnavailable />;
    if (variant !== "cards") {
      return (
        <div
          className={cn(
            "flex min-h-12 items-center justify-between gap-3 px-4 py-2 text-[13px] text-foreground-lighter",
            variant === "tiles" && "rounded-xl border border-dashed",
          )}
        >
          <p>Statistics for this list are unavailable right now. The list below is unaffected.</p>
          {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
        </div>
      );
    }
    return <p className="rounded-lg border border-dashed px-4 py-3 text-[13px] text-foreground-lighter">Statistics for this list are unavailable right now. The list below is unaffected.</p>;
  }

  if (variant === "hero") {
    return (
      <HeroTiles count={preset.cards.length}>
        {preset.cards.map((card, i) => {
          const days = card.spark ? statDays(stats, card.spark) : null;
          const text = card.label.replace("{noun}", rows);
          const recent = days?.reduce((sum, d) => sum + d.count, 0) ?? 0;
          return (
            <HeroTile
              key={card.label}
              icon={card.icon}
              tone={toneWhen(card.tone, card.value(stats))}
              // "Matching" only when filters narrow the list.
              label={filtered ? text : text.replace(/^Matching (\w)/, (_, c: string) => c.toUpperCase())}
              aside={days ? "30 days" : undefined}
              value={`${formatValue(card.format ?? "count", card.value(stats))}${i === 0 && stats.sampled ? "+" : ""}`}
              hint={card.hint?.(stats) ?? (days ? `${formatValue("count", recent)} in the last 30 days` : undefined)}
              side={days ? recent > 0 ? <Sparkline values={days.map((d) => d.count)} /> : <HeroBaseline /> : undefined}
            />
          );
        })}
      </HeroTiles>
    );
  }

  const { scope, breakdowns } = analysisParts(preset, stats, rows, filtered);

  if (variant !== "cards") {
    return (
      <StatStrip
        tiles={variant === "tiles"}
        items={preset.cards.map((card) => {
          const spark = card.spark ? statDays(stats, card.spark).map((d) => d.count) : null;
          return {
            label: card.label.replace("{noun}", rows),
            icon: card.icon,
            tone: toneWhen(card.tone, card.value(stats)),
            value: formatValue(card.format ?? "count", card.value(stats)),
            hint: card.hint?.(stats) ?? undefined,
            chart: spark ? <Sparkline values={spark} /> : undefined,
          };
        })}
        actions={
          <>
            {actions}
            {analysisSheet(preset, stats, rows, scope, breakdowns)}
          </>
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      {cards ? (
      <StatCardGrid>
        {preset.cards.map((card) => {
          const spark = card.spark ? statDays(stats, card.spark).map((d) => d.count) : null;
          return (
            <StatCard
              key={card.label}
              label={card.label.replace("{noun}", rows)}
              icon={card.icon}
              tone={toneWhen(card.tone, card.value(stats))}
              value={formatValue(card.format ?? "count", card.value(stats))}
              hint={card.hint?.(stats) ?? (spark ? "Trend: last 30 days" : undefined)}
              chart={spark ? <Sparkline values={spark} /> : undefined}
            />
          );
        })}
      </StatCardGrid>
      ) : null}
      <AnalysisDisclosure
        storageKey={list}
        title={scope}
        note={stats.sampled ? `Breakdowns describe the newest ${formatValue("count", preset.cap)}.` : undefined}
        panelClassName={analysisClassName}
      >
        {breakdowns(true)}
      </AnalysisDisclosure>
    </div>
  );
}

function BucketTable({ items, heading, total }: { items: { label: string; value: number }[]; heading: string; total: number }) {
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="border-b text-left text-xs text-foreground-lighter">
          <th className="py-1.5 font-medium">{heading}</th>
          <th className="py-1.5 text-right font-medium">Count</th>
          <th className="py-1.5 text-right font-medium">Share</th>
        </tr>
      </thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.label} className="border-b last:border-0">
            <td className="py-1.5 text-foreground-light">{i.label}</td>
            <td className="py-1.5 text-right text-foreground tabular-nums">{formatValue("count", i.value)}</td>
            <td className="py-1.5 text-right text-foreground-lighter tabular-nums">{total > 0 ? formatValue("percent", i.value / total) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DayTable({ days, label: heading }: { days: { day: string; count: number }[]; label: string }) {
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="border-b text-left text-xs text-foreground-lighter">
          <th className="py-1.5 font-medium">Day</th>
          <th className="py-1.5 text-right font-medium">{heading}</th>
        </tr>
      </thead>
      <tbody>
        {[...days].reverse().map((d) => (
          <tr key={d.day} className="border-b last:border-0">
            <td className="py-1.5 text-foreground-light">{formatValue("date", d.day)}</td>
            <td className="py-1.5 text-right text-foreground tabular-nums">{formatValue("count", d.count)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Suspense fallback shaped like the cards and the analysis line. */
export function ListStatisticsSkeleton({
  cards = true,
  variant = "cards",
}: {
  cards?: boolean;
  variant?: "cards" | "strip" | "tiles" | "hero";
}) {
  if (variant === "hero") return <HeroTilesSkeleton />;
  if (variant !== "cards") return <StatStripSkeleton tiles={variant === "tiles"} />;
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading statistics">
      {cards ? <StatGridSkeleton /> : null}
      <div className="flex items-center justify-between">
        <div className="h-4 w-72 max-w-[60%] animate-pulse rounded bg-surface-200" />
        <div className="h-8 w-36 animate-pulse rounded-md bg-surface-200" />
      </div>
    </div>
  );
}
