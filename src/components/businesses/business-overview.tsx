import { GlobeIcon, MessageSquareIcon, MilestoneIcon, PhoneIcon, StarIcon, UsersIcon, type LucideIcon } from "lucide-react";
import { Sparkline } from "@/components/common/charts";
import { loadListStatistics } from "@/components/common/list-statistics";
import { HeroBaseline, HeroTile, HeroTiles, HeroTilesSkeleton, HeroTilesUnavailable, HeroUnit } from "@/components/common/hero-tiles";
import { StarRating } from "@/components/common/star-rating";
import { BUSINESS_STAGES, statBuckets, statDays, statFigure, type ListStatistics } from "@/lib/data/queries";
import { PHASES, STAGE_META, type StagePhase } from "./stage-badge";

/*
 * The businesses overview: five figures for everything the filters select
 * (not just the page on screen), each with a small picture of what is behind
 * it. Reads the same cached statistics as the Analysis panel, so the page
 * makes one statistics call.
 */

const n = (v: number) => v.toLocaleString("en-AU");
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** Rating bands from get_list_statistics, lowest first, with the short label shown under each bar. */
const BANDS = [
  { key: "1–1.9", short: "1", label: "1 to 1.9 stars" },
  { key: "2–2.9", short: "2", label: "2 to 2.9 stars" },
  { key: "3–3.9", short: "3", label: "3 to 3.9 stars" },
  { key: "4–4.4", short: "4", label: "4 to 4.4 stars" },
  { key: "4.5–5", short: "4.5+", label: "4.5 to 5 stars" },
];

export async function BusinessOverviewTiles({ orgId, filters }: { orgId: string; filters: Record<string, unknown> }) {
  let stats: ListStatistics;
  try {
    stats = await loadListStatistics("businesses", orgId, filters);
  } catch {
    return <HeroTilesUnavailable />;
  }

  const count = stats.count;
  const days = statDays(stats, "first_seen_daily");
  const recent = days.reduce((sum, d) => sum + d.count, 0);
  const rating = stats.rating;
  const bandCounts = new Map((rating?.bands ?? []).map((b) => [b.key, b.count]));
  const bands = BANDS.map((b) => ({ ...b, count: bandCounts.get(b.key) ?? 0 }));
  const rated = rating?.rated ?? 0;
  const reviews = rating?.review_count_total ?? 0;
  const phones = statFigure(stats, "with_phone") ?? 0;
  const sites = statFigure(stats, "with_website") ?? 0;
  const siteActive = statFigure(stats, "site_active");
  const stages = new Map(statBuckets(stats, "by_stage").map((b) => [b.key, b.count]));
  const phases = pipelinePhases(stages);
  const engaged = phases.reduce((sum, p) => sum + p.count, 0);
  const clients = stages.get("client") ?? 0;
  const staged = engaged + (stages.get("none") ?? 0);

  return (
    <HeroTiles count={5}>
      <HeroTile
        icon={UsersIcon}
        tone="brand"
        label="Businesses"
        aside="30 days"
        value={`${n(count)}${stats.sampled ? "+" : ""}`}
        hint={recent > 0 ? `${n(recent)} first seen in the last 30 days` : "None first seen in the last 30 days"}
      >
        <div className="h-11">{recent > 0 ? <Sparkline values={days.map((d) => d.count)} /> : <HeroBaseline />}</div>
      </HeroTile>

      <HeroTile
        icon={MilestoneIcon}
        tone="info"
        label="Pipeline"
        value={n(engaged)}
        after={<HeroUnit>contacted</HeroUnit>}
        hint={
          stages.size === 0
            ? "Stages are not available yet"
            : engaged > 0
              ? `${pct(engaged, staged)}% of businesses · ${n(clients)} client${clients === 1 ? "" : "s"}`
              : "No collaboration emails sent yet"
        }
      >
        <PipelineBar phases={phases} total={engaged} />
      </HeroTile>

      <HeroTile
        icon={StarIcon}
        tone="rating"
        label="Average rating"
        value={rating?.mean != null ? rating.mean.toFixed(1) : "—"}
        after={rating?.mean != null ? <StarRating value={rating.mean} showValue={false} size="xs" /> : null}
        hint={rated > 0 ? `Median ${rating?.median?.toFixed(1) ?? "—"} · ${n(rated)} rated` : "No ratings yet"}
      >
        <RatingHistogram bands={bands} />
      </HeroTile>

      <HeroTile
        icon={MessageSquareIcon}
        tone="info"
        label="Reviews on record"
        value={n(reviews)}
        hint={
          rated > 0
            ? `About ${n(Math.round(reviews / rated))} per rated business${rating?.rating_sampled ? " (newest 20,000)" : ""}`
            : "No review counts yet"
        }
      >
        <Meter label="Have a rating" part={rated} whole={count} />
      </HeroTile>

      <HeroTile
        icon={PhoneIcon}
        tone="default"
        label="Contact details"
        value={`${pct(phones, count)}%`}
        after={<HeroUnit>have a phone</HeroUnit>}
        hint={siteActive !== null && sites > 0 ? `${n(sites)} websites · ${n(siteActive)} active` : `${n(phones)} phones · ${n(sites)} websites`}
        className="hidden xl:flex"
      >
        <div className="space-y-1.5">
          <Meter label="Phone" icon={PhoneIcon} part={phones} whole={count} />
          <Meter label="Website" icon={GlobeIcon} part={sites} whole={count} />
        </div>
      </HeroTile>
    </HeroTiles>
  );
}

export function BusinessOverviewTilesSkeleton() {
  return <HeroTilesSkeleton count={5} hideFrom={4} pictures />;
}

/** Businesses per rating band as five small bars, each labelled; the numbers are in the label for screen readers. */
function RatingHistogram({ bands }: { bands: { key: string; short: string; label: string; count: number }[] }) {
  const max = Math.max(...bands.map((b) => b.count), 0);
  const description = bands.map((b) => `${b.label}: ${n(b.count)}`).join(", ");
  return (
    <div className="flex h-11 items-end gap-1" role="img" aria-label={`Businesses by rating. ${description}`}>
      {bands.map((b) => (
        <div key={b.key} className="flex h-full flex-1 flex-col items-center justify-end gap-0.5" title={`${b.label}: ${n(b.count)} businesses`}>
          <div
            className="w-full rounded-t-[3px] bg-rating"
            style={{ height: `${max > 0 ? Math.max(2, (b.count / max) * 30) : 2}px`, opacity: b.count > 0 ? 0.9 : 0.25 }}
          />
          <span className="text-[9px] leading-3 text-foreground-lighter tabular-nums">{b.short}★</span>
        </div>
      ))}
    </div>
  );
}

function Meter({ label, icon: Icon, part, whole }: { label: string; icon?: LucideIcon; part: number; whole: number }) {
  const share = pct(part, whole);
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="flex items-center gap-1 text-foreground-light">
          {Icon ? <Icon className="size-3" aria-hidden /> : null}
          {label}
        </span>
        <span className="text-foreground tabular-nums">{share}%</span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-300"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share}
        aria-valuetext={`${share}% (${n(part)} of ${n(whole)})`}
      >
        <div className="h-full rounded-full bg-brand" style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

const PIPELINE_PHASES: StagePhase[] = ["outreach", "onboarding", "disputing", "billing", "client"];

/** Contacted businesses per phase, in pipeline order. */
function pipelinePhases(stages: Map<string, number>) {
  return PIPELINE_PHASES.map((phase) => ({
    phase,
    label: PHASES[phase].label,
    color: PHASES[phase].color,
    count: BUSINESS_STAGES.filter((s) => STAGE_META[s].phase === phase).reduce((sum, s) => sum + (stages.get(s) ?? 0), 0),
  }));
}

/** One bar split by phase (a 2px gap between segments), and a labelled count for each phase beneath it. */
function PipelineBar({ phases, total }: { phases: ReturnType<typeof pipelinePhases>; total: number }) {
  const description = phases.map((p) => `${p.label}: ${n(p.count)}`).join(", ");
  return (
    <div role="img" aria-label={`Contacted businesses by phase. ${description}`} className="flex h-11 flex-col justify-end gap-1.5">
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-surface-300">
        {total > 0
          ? phases
              .filter((p) => p.count > 0)
              .map((p) => (
                <span
                  key={p.phase}
                  className="h-full min-w-1.5 first:rounded-l-full last:rounded-r-full"
                  style={{ flexGrow: p.count, backgroundColor: p.color }}
                  title={`${p.label}: ${n(p.count)}`}
                />
              ))
          : null}
      </div>
      <ul className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] leading-3 text-foreground-lighter">
        {phases.map((p) => (
          <li key={p.phase} className="inline-flex items-center gap-1" title={`${p.label}: ${n(p.count)}`}>
            <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: p.color }} />
            {p.phase === "disputing" ? "Disputing" : p.label}
            <span className="font-medium text-foreground-light tabular-nums">{n(p.count)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
