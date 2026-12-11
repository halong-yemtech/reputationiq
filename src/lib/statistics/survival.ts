import { Z_95, type Interval } from "./beta";
import { Random } from "./random";

/**
 * Time-to-event analysis (STATISTICAL_MODELS.md §7). Durations are in days.
 * Units still waiting are censored at the analysis date, so slow outcomes are
 * not dropped and the estimates are not biased towards fast ones.
 */

/** Type 7 quantile (linear interpolation between order statistics) of sorted values. */
export function quantileSorted(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

export interface Descriptive {
  n: number;
  mean: number | null;
  sd: number | null;
  median: number | null;
  p25: number | null;
  p75: number | null;
  p90: number | null;
  p95: number | null;
}

/** Descriptive statistics over completed units only ("among completed"). */
export function describe(values: readonly number[]): Descriptive {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = n === 0 ? null : sorted.reduce((s, v) => s + v, 0) / n;
  const sd = n < 2 || mean === null ? null : Math.sqrt(sorted.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  return {
    n,
    mean,
    sd,
    median: quantileSorted(sorted, 0.5),
    p25: quantileSorted(sorted, 0.25),
    p75: quantileSorted(sorted, 0.75),
    p90: quantileSorted(sorted, 0.9),
    p95: quantileSorted(sorted, 0.95),
  };
}

export interface SurvivalObservation {
  time: number;
  /** true when the event happened at `time`; false when censored there. */
  event: boolean;
}

export interface KmStep {
  time: number;
  atRisk: number;
  events: number;
  censored: number;
  survival: number;
  /** Greenwood standard error. */
  se: number;
  /** 95% log-log interval; null where it is undefined (survival 0 or 1). */
  interval: Interval | null;
  /** Fewer than 10 units remained at risk: shown, but not relied on. */
  sparse: boolean;
}

export interface KaplanMeier {
  n: number;
  events: number;
  steps: KmStep[];
  /** Smallest time with survival ≤ 0.5, or null when not reached. */
  median: number | null;
}

export const KM_MIN_AT_RISK = 10;

function groupTimes<T extends { time: number }>(observations: readonly T[]): [number, T[]][] {
  const sorted = [...observations].filter((o) => Number.isFinite(o.time) && o.time >= 0).sort((a, b) => a.time - b.time);
  const groups: [number, T[]][] = [];
  for (const o of sorted) {
    const last = groups[groups.length - 1];
    if (last && last[0] === o.time) last[1].push(o);
    else groups.push([o.time, [o]]);
  }
  return groups;
}

/** Kaplan–Meier with Greenwood variance and log-log intervals. Events at t precede censorings at t. */
export function kaplanMeier(observations: readonly SurvivalObservation[], z = Z_95): KaplanMeier {
  let atRisk = observations.filter((o) => Number.isFinite(o.time) && o.time >= 0).length;
  const n = atRisk;
  let survival = 1;
  let greenwood = 0;
  let totalEvents = 0;
  let median: number | null = null;
  const steps: KmStep[] = [];
  for (const [time, group] of groupTimes(observations)) {
    const events = group.filter((o) => o.event).length;
    const censored = group.length - events;
    if (events > 0) {
      survival *= 1 - events / atRisk;
      greenwood += atRisk - events > 0 ? events / (atRisk * (atRisk - events)) : Number.POSITIVE_INFINITY;
      totalEvents += events;
      const se = Number.isFinite(greenwood) ? survival * Math.sqrt(greenwood) : 0;
      let interval: Interval | null = null;
      if (survival > 0 && survival < 1 && Number.isFinite(greenwood)) {
        const sigma = Math.sqrt(greenwood) / Math.abs(Math.log(survival));
        interval = { low: Math.pow(survival, Math.exp(z * sigma)), high: Math.pow(survival, Math.exp(-z * sigma)) };
      }
      steps.push({ time, atRisk, events, censored, survival, se, interval, sparse: atRisk < KM_MIN_AT_RISK });
      if (median === null && survival <= 0.5) median = time;
    }
    atRisk -= group.length;
  }
  return { n, events: totalEvents, steps, median };
}

/** Survival at time t from a fitted curve (right-continuous step function). */
export function survivalAt(km: KaplanMeier, t: number): number {
  let s = 1;
  for (const step of km.steps) {
    if (step.time > t) break;
    s = step.survival;
  }
  return s;
}

export interface CompetingObservation {
  time: number;
  /** The outcome that happened at `time`, or null when censored. */
  cause: string | null;
}

export interface CifStep {
  time: number;
  atRisk: number;
  events: Record<string, number>;
  /** All-cause survival just after `time`. */
  survival: number;
  cif: Record<string, number>;
}

export interface CumulativeIncidence {
  n: number;
  causes: string[];
  steps: CifStep[];
}

/** Aalen–Johansen cumulative incidence per competing cause (§7.4). */
export function cumulativeIncidence(observations: readonly CompetingObservation[]): CumulativeIncidence {
  const valid = observations.filter((o) => Number.isFinite(o.time) && o.time >= 0);
  const causes = [...new Set(valid.map((o) => o.cause).filter((c): c is string => c !== null))].sort();
  let atRisk = valid.length;
  let survival = 1;
  const cif: Record<string, number> = Object.fromEntries(causes.map((c) => [c, 0]));
  const steps: CifStep[] = [];
  for (const [time, group] of groupTimes(valid)) {
    const events: Record<string, number> = {};
    let total = 0;
    for (const o of group) {
      if (o.cause !== null) {
        events[o.cause] = (events[o.cause] ?? 0) + 1;
        total += 1;
      }
    }
    if (total > 0) {
      for (const c of causes) cif[c] = cif[c]! + (survival * (events[c] ?? 0)) / atRisk;
      survival *= 1 - total / atRisk;
      steps.push({ time, atRisk, events, survival, cif: { ...cif } });
    }
    atRisk -= group.length;
  }
  return { n: valid.length, causes, steps };
}

export function cifAt(result: CumulativeIncidence, cause: string, t: number): number {
  let value = 0;
  for (const step of result.steps) {
    if (step.time > t) break;
    value = step.cif[cause] ?? 0;
  }
  return value;
}

/**
 * Percentile bootstrap intervals for CIF at fixed horizons (§7.4): resampling
 * units with replacement, B replicates, seeded so the same data gives the same
 * interval.
 */
export function bootstrapCif(
  observations: readonly CompetingObservation[],
  cause: string,
  horizons: readonly number[],
  options: { replicates?: number; seed?: bigint | number } = {},
): Interval[] {
  const valid = [...observations].filter((o) => Number.isFinite(o.time) && o.time >= 0).sort((a, b) => a.time - b.time);
  const n = valid.length;
  const replicates = options.replicates ?? 1000;
  if (n === 0) return horizons.map(() => ({ low: 0, high: 0 }));
  const rng = new Random(options.seed ?? 20261211);
  const samples: number[][] = horizons.map(() => []);
  const weights = new Float64Array(n);
  for (let b = 0; b < replicates; b += 1) {
    weights.fill(0);
    for (let i = 0; i < n; i += 1) weights[rng.int(n)]! += 1;
    // One pass over the sorted units with multiplicities.
    let atRisk = n;
    let survival = 1;
    let value = 0;
    let h = 0;
    let i = 0;
    while (i < n) {
      const time = valid[i]!.time;
      while (h < horizons.length && horizons[h]! < time) samples[h++]!.push(value);
      let total = 0;
      let ofCause = 0;
      let leaving = 0;
      while (i < n && valid[i]!.time === time) {
        const w = weights[i]!;
        leaving += w;
        if (valid[i]!.cause !== null) {
          total += w;
          if (valid[i]!.cause === cause) ofCause += w;
        }
        i += 1;
      }
      if (total > 0 && atRisk > 0) {
        value += (survival * ofCause) / atRisk;
        survival *= 1 - total / atRisk;
      }
      atRisk -= leaving;
    }
    while (h < horizons.length) samples[h++]!.push(value);
  }
  return samples.map((values) => {
    const sorted = values.sort((a, b) => a - b);
    return { low: quantileSorted(sorted, 0.025) ?? 0, high: quantileSorted(sorted, 0.975) ?? 0 };
  });
}
