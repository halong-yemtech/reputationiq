import { z } from "zod";
import { betaQuantile } from "./beta";
import { chunkSeed, Random } from "./random";
import { quantileSorted } from "./survival";

/**
 * Monte Carlo forecast (STATISTICAL_MODELS.md §9). Each iteration draws the
 * stage rates from their Beta posteriors (parameter uncertainty, one draw per
 * iteration shared by every unit: the organisation-level segment) and then
 * simulates counts with binomial draws (process uncertainty). Runs are split
 * into chunks of 1,000 iterations; chunk i is seeded from (seed, i), so the
 * result is bit-identical however the chunks are scheduled.
 *
 * Every output is an estimate, not a guarantee.
 */

export const FORECAST_MODEL_VERSION = "mc-1";
export const CHUNK_SIZE = 1000;
export const MAX_ITERATIONS = 50_000;

const betaParam = z.object({
  alpha: z.number().positive(),
  beta: z.number().positive(),
  /** Successes and failures behind the posterior; 0 when only the prior is known. */
  n: z.number().int().min(0),
});

export const RATE_KEYS = ["qualification", "contactable", "delivery", "reply", "positive_reply", "agreement", "case_success", "payment"] as const;
export type RateKey = (typeof RATE_KEYS)[number];

export const forecastInputsSchema = z.object({
  discovered: z.number().int().min(1).max(1_000_000),
  rates: z.object(Object.fromEntries(RATE_KEYS.map((k) => [k, betaParam])) as Record<RateKey, typeof betaParam>),
  messages_per_prospect: z.number().min(1).max(10),
  cases_per_agreement: z.array(z.number().int().min(1).max(200)).min(1).max(2000),
  unit_prices_cents: z.array(z.number().int().min(0).max(100_000_000)).min(1).max(2000),
  /** Unit costs in AUD micro-dollars. */
  costs_micros: z.object({
    discovery_per_business: z.number().min(0),
    email: z.number().min(0),
    ai_per_reply: z.number().min(0),
    monitoring_per_case: z.number().min(0),
    payment_processing_per_invoice: z.number().min(0),
  }),
  labour: z.object({ minutes_per_case: z.number().min(0).max(10_000), rate_cents_per_hour: z.number().int().min(0).max(1_000_000) }),
  scenario: z.enum(["baseline", "conservative", "optimistic"]),
  target_contribution_cents: z.number().int().nullable(),
  /** Inputs that are assumptions rather than measurements, shown with the result. */
  assumptions: z.array(z.string()),
});
export type ForecastInputs = z.infer<typeof forecastInputsSchema>;

export const OUTPUT_KEYS = [
  "qualified", "contacted", "emails", "replies", "positive_replies", "agreements", "cases", "verified_successes",
  "invoiced_cents", "collected_cents", "expenses_cents", "contribution_cents", "receivables_cents", "workload_minutes",
] as const;
export type OutputKey = (typeof OUTPUT_KEYS)[number];

export interface Distribution {
  mean: number;
  /** Monte Carlo standard error of the mean: sd / √N. */
  mcse: number;
  p10: number;
  p50: number;
  p90: number;
  min: number;
  max: number;
  histogram: { from: number; to: number; count: number }[];
}

export interface ForecastResult {
  model_version: string;
  iterations: number;
  seed: string;
  scenario: ForecastInputs["scenario"];
  outputs: Record<OutputKey, Distribution>;
  probability_of_loss: number;
  probability_of_target: number | null;
}

const distributionSchema = z.object({
  mean: z.number(),
  mcse: z.number(),
  p10: z.number(),
  p50: z.number(),
  p90: z.number(),
  min: z.number(),
  max: z.number(),
  histogram: z.array(z.object({ from: z.number(), to: z.number(), count: z.number().int() })),
});

/** Stored results, parsed when read back from forecast_runs.results. */
export const forecastResultSchema = z.object({
  model_version: z.string(),
  iterations: z.number().int(),
  seed: z.string(),
  scenario: z.enum(["baseline", "conservative", "optimistic"]),
  outputs: z.object(Object.fromEntries(OUTPUT_KEYS.map((k) => [k, distributionSchema])) as Record<OutputKey, typeof distributionSchema>),
  probability_of_loss: z.number().min(0).max(1),
  probability_of_target: z.number().min(0).max(1).nullable(),
});

function fixedRates(inputs: ForecastInputs): Record<RateKey, number> | null {
  if (inputs.scenario === "baseline") return null;
  const q = inputs.scenario === "conservative" ? 0.25 : 0.75;
  return Object.fromEntries(RATE_KEYS.map((k) => [k, betaQuantile(q, inputs.rates[k].alpha, inputs.rates[k].beta)])) as Record<RateKey, number>;
}

function simulateOne(inputs: ForecastInputs, rng: Random, fixed: Record<RateKey, number> | null, out: Float64Array) {
  const rate = (k: RateKey) => fixed?.[k] ?? rng.beta(inputs.rates[k].alpha, inputs.rates[k].beta);
  const q = rate("qualification");
  const k = rate("contactable");
  const d = rate("delivery");
  const r = rate("reply");
  const pi = rate("positive_reply");
  const a = rate("agreement");
  const s = rate("case_success");
  const c = rate("payment");

  const qualified = rng.binomial(inputs.discovered, q);
  const contacted = rng.binomial(qualified, k);
  const emails = Math.round(contacted * inputs.messages_per_prospect);
  const delivered = rng.binomial(contacted, d);
  const replies = rng.binomial(delivered, r);
  const positive = rng.binomial(replies, pi);
  const agreements = rng.binomial(positive, a);
  let cases = 0;
  for (let i = 0; i < agreements; i += 1) cases += rng.pick(inputs.cases_per_agreement);
  const verified = rng.binomial(cases, s);
  let invoiced = 0;
  let collected = 0;
  let paidCount = 0;
  for (let i = 0; i < verified; i += 1) {
    const price = rng.pick(inputs.unit_prices_cents);
    invoiced += price;
    if (rng.uniform() < c) {
      collected += price;
      paidCount += 1;
    }
  }
  const cm = inputs.costs_micros;
  const costMicros =
    cm.discovery_per_business * inputs.discovered +
    cm.email * emails +
    cm.ai_per_reply * replies +
    cm.monitoring_per_case * cases +
    cm.payment_processing_per_invoice * paidCount;
  const workload = cases * inputs.labour.minutes_per_case;
  const labourCents = (workload / 60) * inputs.labour.rate_cents_per_hour;
  const expenses = costMicros / 10_000 + labourCents;

  out[0] = qualified;
  out[1] = contacted;
  out[2] = emails;
  out[3] = replies;
  out[4] = positive;
  out[5] = agreements;
  out[6] = cases;
  out[7] = verified;
  out[8] = invoiced;
  out[9] = collected;
  out[10] = expenses;
  out[11] = collected - expenses;
  out[12] = invoiced - collected;
  out[13] = workload;
}

function summarise(values: Float64Array): Distribution {
  const sorted = Array.from(values).sort((x, y) => x - y);
  const n = sorted.length;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  const variance = n > 1 ? sorted.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1) : 0;
  const min = sorted[0]!;
  const max = sorted[n - 1]!;
  const bins = 24;
  const width = max > min ? (max - min) / bins : 1;
  const histogram = Array.from({ length: max > min ? bins : 1 }, (_, i) => ({ from: min + i * width, to: min + (i + 1) * width, count: 0 }));
  for (const v of sorted) histogram[Math.min(histogram.length - 1, Math.floor((v - min) / width))]!.count += 1;
  return {
    mean,
    mcse: Math.sqrt(variance / n),
    p10: quantileSorted(sorted, 0.1)!,
    p50: quantileSorted(sorted, 0.5)!,
    p90: quantileSorted(sorted, 0.9)!,
    min,
    max,
    histogram,
  };
}

/** Runs the forecast. Deterministic for a given (inputs, iterations, seed). */
export function runForecast(inputs: ForecastInputs, iterations: number, seed: bigint): ForecastResult {
  if (!Number.isInteger(iterations) || iterations < 100 || iterations > MAX_ITERATIONS) {
    throw new RangeError(`Iterations must be between 100 and ${MAX_ITERATIONS}.`);
  }
  const fixed = fixedRates(inputs);
  const columns = OUTPUT_KEYS.map(() => new Float64Array(iterations));
  const row = new Float64Array(OUTPUT_KEYS.length);
  const chunks = Math.ceil(iterations / CHUNK_SIZE);
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const rng = new Random(chunkSeed(seed, chunk));
    const end = Math.min(iterations, (chunk + 1) * CHUNK_SIZE);
    for (let i = chunk * CHUNK_SIZE; i < end; i += 1) {
      simulateOne(inputs, rng, fixed, row);
      for (let k = 0; k < OUTPUT_KEYS.length; k += 1) columns[k]![i] = row[k]!;
    }
  }
  const contribution = columns[OUTPUT_KEYS.indexOf("contribution_cents")]!;
  let losses = 0;
  let hits = 0;
  for (const v of contribution) {
    if (v < 0) losses += 1;
    if (inputs.target_contribution_cents !== null && v >= inputs.target_contribution_cents) hits += 1;
  }
  return {
    model_version: FORECAST_MODEL_VERSION,
    iterations,
    seed: seed.toString(),
    scenario: inputs.scenario,
    outputs: Object.fromEntries(OUTPUT_KEYS.map((k, i) => [k, summarise(columns[i]!)])) as Record<OutputKey, Distribution>,
    probability_of_loss: losses / iterations,
    probability_of_target: inputs.target_contribution_cents === null ? null : hits / iterations,
  };
}

/** Expected values from posterior means (no simulation): the deterministic chain of §6.1. */
export function expectedChain(inputs: Pick<ForecastInputs, "discovered" | "rates" | "cases_per_agreement" | "unit_prices_cents">) {
  const mean = (k: RateKey) => inputs.rates[k].alpha / (inputs.rates[k].alpha + inputs.rates[k].beta);
  const avg = (xs: readonly number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
  const qualified = inputs.discovered * mean("qualification");
  const contacted = qualified * mean("contactable");
  const delivered = contacted * mean("delivery");
  const replies = delivered * mean("reply");
  const positive = replies * mean("positive_reply");
  const agreements = positive * mean("agreement");
  const cases = agreements * avg(inputs.cases_per_agreement);
  const verified = cases * mean("case_success");
  const invoiced = verified * avg(inputs.unit_prices_cents);
  return { qualified, contacted, delivered, replies, positive, agreements, cases, verified, invoiced_cents: invoiced, collected_cents: invoiced * mean("payment") };
}
