/**
 * The outreach programme's daily volume (docs/OUTREACH_PROGRAMME.md §5). Mirrors
 * private.outreach_ramp_levels, private.outreach_ramp_decision and
 * private.outreach_project_days (20261217000100_outreach_programme.sql);
 * tests/db/outreach-programme.test.ts keeps them identical. The database
 * decides; this mirror is for the planner and the programme page.
 */
export const RAMP_LEVELS = [50, 75, 100, 150, 200, 300, 400, 500, 650, 800, 1000, 1250, 1500, 1750, 2000] as const;

/** Thresholds in basis points of the programme's own email over 7 days. */
export const RAMP_RULES = {
  /** Fewer emails than this in 7 days: hold. */
  minSample: 50,
  /** Up only below both, after minDaysAtLevel business days at the level. */
  upBounceBp: 200,
  upComplaintBp: 10,
  minDaysAtLevel: 3,
  /** Down at or above either. */
  downBounceBp: 300,
  downComplaintBp: 20,
} as const;

/** Default programme ceiling (emails a day). */
export const DEFAULT_PROGRAMME_CEILING = 2000;
/** At most this many programme emails a day are really sent to the test inbox; the rest are simulated. */
export const TEST_INBOX_LIVE_DAILY_CAP = 20;
/**
 * Programme email goes out on business-day mornings in the business's own time zone:
 * Monday to Friday, public holidays in its state skipped, the window ending by 12:00
 * (owner decision 2026-12-17; also a database constraint). Default 9:00 to 12:00.
 */
export const PROGRAMME_WINDOW = { defaultStart: 9, defaultEnd: 12, latestEnd: 12, earliestStart: 6, days: [1, 2, 3, 4, 5] } as const;

/** Hours in a sending window (at least 1). */
export function windowHours(start: number, end: number): number {
  return Math.max(end - start, 1);
}

export type RampDecision = "start" | "up" | "down" | "hold";
export type RampReason =
  | "started"
  | "fewer_than_50_sent"
  | "unhealthy"
  | "unhealthy_at_first_level"
  | "at_ceiling"
  | "too_soon"
  | "healthy"
  | "between_thresholds";

export const RAMP_REASON_LABELS: Record<RampReason, string> = {
  started: "Programme started at the first level",
  fewer_than_50_sent: "Fewer than 50 emails in the last 7 days",
  unhealthy: "Bounces or complaints too high",
  unhealthy_at_first_level: "Bounces or complaints too high, already at the first level",
  at_ceiling: "At the ceiling",
  too_soon: "Fewer than 3 business days at this level",
  healthy: "Healthy for 3 business days",
  between_thresholds: "Between the up and down thresholds",
};

export const LIMITED_BY_LABELS: Record<string, string> = {
  ramp: "Ramp level",
  ceiling: "Programme ceiling",
  identity_warmup: "Sending identity warm-up",
  identity_daily_limit: "Sending identity daily limit",
};

export function rampCap(level: number): number {
  const i = Math.min(Math.max(Math.trunc(level), 1), RAMP_LEVELS.length) - 1;
  return RAMP_LEVELS[i]!;
}

/** The level whose cap first reaches the ceiling (the climb stops there). */
export function ceilingLevel(ceiling: number): number {
  const i = RAMP_LEVELS.findIndex((cap) => cap >= ceiling);
  return i === -1 ? RAMP_LEVELS.length : i + 1;
}

export interface RampInput {
  level: number;
  /** Business days already evaluated at this level, before today. */
  daysAtLevel: number;
  sent: number;
  hardBounced: number;
  complained: number;
  /** The level's cap already reaches the programme's ceiling. */
  atCeiling: boolean;
}

export interface RampResult {
  decision: Exclude<RampDecision, "start">;
  level: number;
  reason: Exclude<RampReason, "started">;
}

/** Mirror of private.outreach_ramp_decision (integer arithmetic, as in SQL). */
export function rampDecision(input: RampInput): RampResult {
  const max = RAMP_LEVELS.length;
  const level = Math.min(Math.max(Math.trunc(input.level || 1), 1), max);
  const sent = Math.max(input.sent, 0);
  const bounced = Math.max(input.hardBounced, 0);
  const complained = Math.max(input.complained, 0);
  if (sent < RAMP_RULES.minSample) return { decision: "hold", level, reason: "fewer_than_50_sent" };
  if (bounced * 10_000 >= RAMP_RULES.downBounceBp * sent || complained * 10_000 >= RAMP_RULES.downComplaintBp * sent) {
    return level > 1
      ? { decision: "down", level: level - 1, reason: "unhealthy" }
      : { decision: "hold", level, reason: "unhealthy_at_first_level" };
  }
  if (bounced * 10_000 < RAMP_RULES.upBounceBp * sent && complained * 10_000 < RAMP_RULES.upComplaintBp * sent) {
    if (input.atCeiling || level >= max) return { decision: "hold", level, reason: "at_ceiling" };
    if (input.daysAtLevel < RAMP_RULES.minDaysAtLevel) return { decision: "hold", level, reason: "too_soon" };
    return { decision: "up", level: level + 1, reason: "healthy" };
  }
  return { decision: "hold", level, reason: "between_thresholds" };
}

/**
 * Business days to send `remaining` emails from a ramp position, assuming healthy
 * delivery (each level lasts 3 business days until the ceiling). Mirror of
 * private.outreach_project_days.
 */
export function projectCycleDays(remaining: number, level: number, daysAtLevel: number, ceiling: number, identityCap: number | null): number {
  let lvl = Math.min(Math.max(Math.trunc(level || 1), 1), RAMP_LEVELS.length);
  let daysAt = Math.max(daysAtLevel, 0);
  const ceil = Math.max(ceiling || 1, 1);
  let left = Math.max(remaining, 0);
  let days = 0;
  while (left > 0 && days < 10_000) {
    if (daysAt >= RAMP_RULES.minDaysAtLevel && lvl < RAMP_LEVELS.length && RAMP_LEVELS[lvl - 1]! < ceil) {
      lvl += 1;
      daysAt = 0;
    }
    const cap = Math.max(Math.min(RAMP_LEVELS[lvl - 1]!, ceil, identityCap ?? Number.MAX_SAFE_INTEGER), 1);
    left -= cap;
    days += 1;
    daysAt += 1;
  }
  return days;
}

/** Business days for the ramp to reach the ceiling when every step is healthy. */
export function businessDaysToCeiling(ceiling: number): number {
  return (ceilingLevel(ceiling) - 1) * RAMP_RULES.minDaysAtLevel;
}

/** The day's cap is sent in hourly batches of ceil(cap / window hours). */
export function hourlyBatch(cap: number, hours: number = windowHours(PROGRAMME_WINDOW.defaultStart, PROGRAMME_WINDOW.defaultEnd)): number {
  return Math.ceil(Math.max(cap, 0) / Math.max(hours, 1));
}

/** Programme email: least(identity gap, window / cap) seconds between sends, plus jitter up to a third of it. */
export function programmeGapSeconds(
  identityGapSeconds: number,
  cap: number,
  hours: number = windowHours(PROGRAMME_WINDOW.defaultStart, PROGRAMME_WINDOW.defaultEnd),
): number {
  return Math.min(identityGapSeconds, Math.floor((3600 * Math.max(hours, 1)) / Math.max(cap, 1)));
}

/** Programme email: at least a quarter of the hourly batch to one receiving domain an hour. */
export function programmeDomainHourlyLimit(
  identityLimit: number,
  cap: number,
  hours: number = windowHours(PROGRAMME_WINDOW.defaultStart, PROGRAMME_WINDOW.defaultEnd),
): number {
  return Math.max(identityLimit, Math.ceil(hourlyBatch(cap, hours) / 4));
}

/** Business days as words for the planner: "8 business days", "about 12 weeks", "about 11 months". */
export function businessDaysLabel(days: number): string {
  if (days <= 0) return "Nothing to send";
  if (days < 10) return `${days} business day${days === 1 ? "" : "s"}`;
  const weeks = Math.round(days / 5);
  return weeks < 9 ? `About ${weeks} weeks` : `About ${Math.round(days / 21.7)} months`;
}
