import { betaCdf, betaQuantile, logBeta, logGamma, wilsonInterval, Z_95, type Interval } from "./beta";

/**
 * A/B test statistics (STATISTICAL_MODELS.md §8). Intention-to-treat on
 * assigned units; results stay hidden until the pre-registered sample size
 * and minimum duration are reached (see `readiness`).
 */

/** Complementary error function (Numerical Recipes erfcc, fractional error < 1.2e-7). */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

export function normalCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2);
}

/** Inverse standard normal CDF (Acklam's rational approximation plus one Halley step). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError("p must be in (0, 1).");
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const low = 0.02425;
  let x: number;
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (p <= 1 - low) {
    const q = p - 0.5;
    const r = q * q;
    x = ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  const e = normalCdf(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

/** Regularised upper incomplete gamma Q(a, x) (series / continued fraction). */
export function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const gln = logGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    let ap = a;
    for (let n = 0; n < 500; n += 1) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - gln) * h;
}

export function chiSquareSurvival(statistic: number, df: number): number {
  return gammaQ(df / 2, statistic / 2);
}

/** Per-arm sample size for a two-sided test of two proportions (§8.3). */
export function sampleSizeTwoProportions(p1: number, p2: number, alpha = 0.05, power = 0.8): number {
  if (!(p1 > 0 && p1 < 1 && p2 > 0 && p2 < 1) || p1 === p2) throw new RangeError("Rates must differ and lie in (0, 1).");
  const za = normalQuantile(1 - alpha / 2);
  const zb = normalQuantile(power);
  const pbar = (p1 + p2) / 2;
  const n = (za * Math.sqrt(2 * pbar * (1 - pbar)) + zb * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2;
  return Math.ceil(n - 1e-9);
}

/** Newcombe hybrid score interval for p_B − p_A (§8.4). */
export function newcombeInterval(xA: number, nA: number, xB: number, nB: number, z = Z_95): { delta: number; interval: Interval } | null {
  const wa = wilsonInterval(xA, nA, z);
  const wb = wilsonInterval(xB, nB, z);
  if (!wa || !wb) return null;
  const pa = xA / nA;
  const pb = xB / nB;
  const delta = pb - pa;
  return {
    delta,
    interval: {
      low: delta - Math.sqrt((pb - wb.low) ** 2 + (wa.high - pa) ** 2),
      high: delta + Math.sqrt((wb.high - pb) ** 2 + (pa - wa.low) ** 2),
    },
  };
}

/** Relative lift Δ/p_A with an interval from the log risk ratio; null when either arm has no successes. */
export function relativeLift(xA: number, nA: number, xB: number, nB: number, z = Z_95): { lift: number; interval: Interval } | null {
  if (xA <= 0 || xB <= 0 || nA <= 0 || nB <= 0) return null;
  const rr = xB / nB / (xA / nA);
  const se = Math.sqrt(1 / xB - 1 / nB + 1 / xA - 1 / nA);
  return { lift: rr - 1, interval: { low: Math.exp(Math.log(rr) - z * se) - 1, high: Math.exp(Math.log(rr) + z * se) - 1 } };
}

/** Pooled two-proportion z-test, two-sided. */
export function twoProportionZTest(xA: number, nA: number, xB: number, nB: number): { z: number; pValue: number } | null {
  if (nA <= 0 || nB <= 0) return null;
  const pooled = (xA + xB) / (nA + nB);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  if (se === 0) return { z: 0, pValue: 1 };
  const z = (xB / nB - xA / nA) / se;
  return { z, pValue: Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))) };
}

const logChoose = (n: number, k: number) => logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);

/** Fisher's exact test, two-sided (sum of tables no more likely than the observed one). */
export function fisherExact(xA: number, nA: number, xB: number, nB: number): number {
  const total = xA + xB;
  const lo = Math.max(0, total - nB);
  const hi = Math.min(total, nA);
  const logP = (k: number) => logChoose(nA, k) + logChoose(nB, total - k) - logChoose(nA + nB, total);
  const observed = logP(xA);
  let p = 0;
  for (let k = lo; k <= hi; k += 1) {
    const lp = logP(k);
    if (lp <= observed + 1e-7) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

// 5-point Gauss–Legendre nodes and weights on [-1, 1].
const GL_NODES = [0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664];
const GL_WEIGHTS = [0.5688888888888889, 0.4786286704993665, 0.4786286704993665, 0.2369268850561891, 0.2369268850561891];

/** P(p_B > p_A) under independent Beta posteriors, by composite Gauss–Legendre quadrature over B's support. */
export function probabilityBBeatsA(alphaA: number, betaA: number, alphaB: number, betaB: number): number {
  const lo = betaQuantile(1e-10, alphaB, betaB);
  const hi = betaQuantile(1 - 1e-10, alphaB, betaB);
  const panels = 400;
  const width = (hi - lo) / panels;
  const lb = logBeta(alphaB, betaB);
  let total = 0;
  for (let i = 0; i < panels; i += 1) {
    const mid = lo + (i + 0.5) * width;
    for (let j = 0; j < 5; j += 1) {
      const x = mid + (GL_NODES[j]! * width) / 2;
      if (x <= 0 || x >= 1) continue;
      const density = Math.exp((alphaB - 1) * Math.log(x) + (betaB - 1) * Math.log1p(-x) - lb);
      total += (GL_WEIGHTS[j]! * width * density * betaCdf(x, alphaA, betaA)) / 2;
    }
  }
  return Math.min(1, Math.max(0, total));
}

/** Sample ratio mismatch: chi-square of assigned counts against allocation weights. */
export function sampleRatioMismatch(counts: readonly number[], weights: readonly number[]): { statistic: number; pValue: number } | null {
  const n = counts.reduce((s, c) => s + c, 0);
  const w = weights.reduce((s, c) => s + c, 0);
  if (n === 0 || counts.length < 2 || w <= 0) return null;
  let statistic = 0;
  counts.forEach((c, i) => {
    const expected = (n * weights[i]!) / w;
    if (expected > 0) statistic += (c - expected) ** 2 / expected;
  });
  return { statistic, pValue: chiSquareSurvival(statistic, counts.length - 1) };
}

/** Holm–Bonferroni adjusted p-values (family-wise error). */
export function holm(pValues: readonly number[]): number[] {
  const order = pValues.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const adjusted = new Array<number>(pValues.length);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (pValues.length - rank) * p));
    adjusted[i] = running;
  });
  return adjusted;
}

/** Benjamini–Hochberg q-values (false discovery rate; exploratory metrics). */
export function benjaminiHochberg(pValues: readonly number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => [p, i] as const).sort((a, b) => b[0] - a[0]);
  const adjusted = new Array<number>(m);
  let running = 1;
  order.forEach(([p, i], idx) => {
    const rank = m - idx;
    running = Math.min(running, (p * m) / rank);
    adjusted[i] = Math.min(1, running);
  });
  return adjusted;
}

/** Lan–DeMets O'Brien–Fleming-type alpha spent by information fraction t (§8.5). */
export function obrienFlemingAlphaSpent(alpha: number, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return alpha;
  return 2 - 2 * normalCdf(normalQuantile(1 - alpha / 2) / Math.sqrt(t));
}

export interface ArmCounts {
  key: string;
  n: number;
  x: number;
}

export interface ArmComparison {
  arm: string;
  rate: number | null;
  rateInterval: Interval | null;
  delta: number | null;
  deltaInterval: Interval | null;
  relativeLift: { lift: number; interval: Interval } | null;
  pValue: number | null;
  test: "z" | "fisher" | null;
  adjustedPValue: number | null;
  probabilityBetter: number | null;
}

/** Each variant against the control (first arm), with Holm adjustment across variants. */
export function compareArms(arms: readonly ArmCounts[], options: { adjust?: "holm" | "bh" } = {}): { control: ArmCounts; comparisons: ArmComparison[] } | null {
  const [control, ...variants] = arms;
  if (!control) return null;
  const raw = variants.map((v): ArmComparison => {
    const nc = newcombeInterval(control.x, control.n, v.x, v.n);
    const pooled = (control.x + v.x) / Math.max(1, control.n + v.n);
    const minExpected = Math.min(control.n * pooled, control.n * (1 - pooled), v.n * pooled, v.n * (1 - pooled));
    const useFisher = minExpected < 5;
    const p = control.n > 0 && v.n > 0 ? (useFisher ? fisherExact(control.x, control.n, v.x, v.n) : twoProportionZTest(control.x, control.n, v.x, v.n)!.pValue) : null;
    return {
      arm: v.key,
      rate: v.n > 0 ? v.x / v.n : null,
      rateInterval: wilsonInterval(v.x, v.n),
      delta: nc?.delta ?? null,
      deltaInterval: nc?.interval ?? null,
      relativeLift: relativeLift(control.x, control.n, v.x, v.n),
      pValue: p,
      test: p === null ? null : useFisher ? "fisher" : "z",
      adjustedPValue: null,
      probabilityBetter: control.n > 0 && v.n > 0 ? probabilityBBeatsA(1 + control.x, 1 + control.n - control.x, 1 + v.x, 1 + v.n - v.x) : null,
    };
  });
  const tested = raw.filter((r) => r.pValue !== null);
  const adjusted = options.adjust === "bh" ? benjaminiHochberg(tested.map((r) => r.pValue!)) : holm(tested.map((r) => r.pValue!));
  tested.forEach((r, i) => (r.adjustedPValue = adjusted[i]!));
  return { control, comparisons: raw };
}
