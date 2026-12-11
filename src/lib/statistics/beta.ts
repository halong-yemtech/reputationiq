/**
 * Proportions: Wilson score intervals and the Beta-Binomial model
 * (docs/STATISTICAL_MODELS.md §5). Pure and dependency-free, so the same code
 * runs in the worker, in Server Components and in tests. Validated against the
 * known-answer cases in §14 (tests/unit/statistics.test.ts).
 */

/** z for a two-sided 95% interval. */
export const Z_95 = 1.959964;

/** Flag thresholds from §5.2: fewer than 30 observations or a 95% interval wider than 0.20. */
export const LOW_EVIDENCE_MIN_N = 30;
export const LOW_EVIDENCE_MAX_WIDTH = 0.2;

export interface Interval {
  low: number;
  high: number;
}

export interface BetaParameters {
  alpha: number;
  beta: number;
}

function assertCount(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer.`);
}

function assertShape(alpha: number, beta: number): void {
  if (!(alpha > 0) || !(beta > 0) || !Number.isFinite(alpha) || !Number.isFinite(beta)) {
    throw new RangeError("Beta parameters must be positive and finite.");
  }
}

/**
 * Wilson score interval for x successes in n trials (§5.1). Returns null when
 * n = 0: no data is "no data", never 0%.
 */
export function wilsonInterval(successes: number, trials: number, z = Z_95): Interval | null {
  assertCount("successes", successes);
  assertCount("trials", trials);
  if (successes > trials) throw new RangeError("successes cannot exceed trials.");
  if (trials === 0) return null;
  const n = trials;
  const p = successes / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

// Lanczos approximation (g = 7, n = 9): about 15 significant digits for x > 0.
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Γ(x) for x > 0. */
export function logGamma(x: number): number {
  if (!(x > 0)) throw new RangeError("logGamma is defined here for x > 0 only.");
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const y = x - 1;
  let a = LANCZOS[0]!;
  const t = y + 7.5;
  for (let i = 1; i < LANCZOS.length; i += 1) a += LANCZOS[i]! / (y + i);
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(a);
}

/** ln B(a, b). */
export function logBeta(a: number, b: number): number {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

const FPMIN = 1e-300;

/** Continued fraction for I_x(a, b), evaluated with the modified Lentz method. */
function betaContinuedFraction(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 10_000; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-16) return h;
  }
  throw new Error("The incomplete beta continued fraction did not converge.");
}

/** Regularised incomplete beta function I_x(a, b): the Beta(a, b) CDF at x. */
export function betaCdf(x: number, a: number, b: number): number {
  assertShape(a, b);
  if (Number.isNaN(x)) throw new RangeError("x must be a number.");
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(a * Math.log(x) + b * Math.log1p(-x) - logBeta(a, b));
  // Use the expansion that converges fastest, by symmetry I_x(a,b) = 1 − I_{1−x}(b,a).
  if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a;
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

/**
 * Inverse of the Beta(a, b) CDF: the x with I_x(a, b) = p. Safeguarded Newton
 * steps that fall back to bisection, to an absolute tolerance well below 1e-10.
 */
export function betaQuantile(p: number, a: number, b: number): number {
  assertShape(a, b);
  if (!(p >= 0 && p <= 1)) throw new RangeError("p must be between 0 and 1.");
  if (p === 0) return 0;
  if (p === 1) return 1;
  const lnB = logBeta(a, b);
  let lo = 0;
  let hi = 1;
  let x = Math.min(1 - 1e-12, Math.max(1e-12, a / (a + b)));
  for (let i = 0; i < 300; i += 1) {
    const f = betaCdf(x, a, b) - p;
    if (f === 0) return x;
    if (f < 0) lo = x;
    else hi = x;
    if (hi - lo < 1e-14) return (lo + hi) / 2;
    const density = Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log1p(-x) - lnB);
    let next = x - f / density;
    if (!Number.isFinite(next) || next <= lo || next >= hi) next = (lo + hi) / 2;
    if (Math.abs(next - x) < 1e-15) return next;
    x = next;
  }
  return x;
}

/** Posterior α = α₀ + s, β = β₀ + f (pending outcomes are excluded). */
export function betaPosterior(prior: BetaParameters, successes: number, failures: number): BetaParameters {
  assertShape(prior.alpha, prior.beta);
  assertCount("successes", successes);
  assertCount("failures", failures);
  return { alpha: prior.alpha + successes, beta: prior.beta + failures };
}

export interface BetaSummary {
  mean: number;
  variance: number;
  /** Only defined when α, β > 1. */
  mode: number | null;
  /** Equal-tailed credible interval. */
  interval: Interval;
}

export function summariseBeta({ alpha, beta }: BetaParameters, level = 0.95): BetaSummary {
  assertShape(alpha, beta);
  if (!(level > 0 && level < 1)) throw new RangeError("level must be between 0 and 1.");
  const total = alpha + beta;
  const tail = (1 - level) / 2;
  return {
    mean: alpha / total,
    variance: (alpha * beta) / (total * total * (total + 1)),
    mode: alpha > 1 && beta > 1 ? (alpha - 1) / (total - 2) : null,
    interval: { low: betaQuantile(tail, alpha, beta), high: betaQuantile(1 - tail, alpha, beta) },
  };
}

export function isLowEvidence(n: number, interval: Interval): boolean {
  return n < LOW_EVIDENCE_MIN_N || interval.high - interval.low > LOW_EVIDENCE_MAX_WIDTH;
}

/**
 * Empirical-Bayes shrinkage prior for a segment g inside a parent G (§5.3):
 * centred on the parent's rate computed without g (leave-one-out), with
 * strength m pseudo-observations. `base` is the parent's own prior; with the
 * default Beta(1, 1) this is exactly μ = (s_G − s_g + 1) / (n_G − n_g + 2).
 */
export function shrinkagePrior(input: {
  parentSuccesses: number;
  parentFailures: number;
  segmentSuccesses: number;
  segmentFailures: number;
  strength: number;
  base?: BetaParameters;
}): BetaParameters & { mu: number } {
  const base = input.base ?? { alpha: 1, beta: 1 };
  assertShape(base.alpha, base.beta);
  for (const [name, value] of Object.entries({
    parentSuccesses: input.parentSuccesses,
    parentFailures: input.parentFailures,
    segmentSuccesses: input.segmentSuccesses,
    segmentFailures: input.segmentFailures,
  })) {
    assertCount(name, value);
  }
  if (input.segmentSuccesses > input.parentSuccesses || input.segmentFailures > input.parentFailures) {
    throw new RangeError("A segment cannot have more outcomes than its parent.");
  }
  if (!(input.strength > 0) || !Number.isFinite(input.strength)) throw new RangeError("strength must be positive.");
  const s = input.parentSuccesses - input.segmentSuccesses;
  const f = input.parentFailures - input.segmentFailures;
  const mu = (base.alpha + s) / (base.alpha + base.beta + s + f);
  return { alpha: input.strength * mu, beta: input.strength * (1 - mu), mu };
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

/** "67% (16–99%), n = 1, low evidence": the display rule of §5.2. Never "100%" from one trial. */
export function formatEstimate(mean: number, interval: Interval, n: number): string {
  const text = `${pct(mean)} (${Math.round(interval.low * 100)}–${pct(interval.high)}), n = ${n}`;
  return isLowEvidence(n, interval) ? `${text}, low evidence` : text;
}
