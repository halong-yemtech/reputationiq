import { describe, expect, it } from "vitest";
import { computeStageEstimates, type StageCounts } from "@/lib/intelligence/estimates";
import {
  betaCdf,
  betaPosterior,
  betaQuantile,
  formatEstimate,
  isLowEvidence,
  logGamma,
  shrinkagePrior,
  summariseBeta,
  wilsonInterval,
} from "@/lib/statistics/beta";

/**
 * Known answers from docs/STATISTICAL_MODELS.md §14, plus independent oracles
 * computed here without the code under test: closed-form quantiles and, for
 * integer shapes, the binomial-sum identity I_x(a, b) = P(Binomial(a+b−1, x) ≥ a).
 */
function binomialTailCdf(x: number, a: number, b: number): number {
  const n = a + b - 1;
  let total = 0;
  let logChoose = 0; // ln C(n, 0)
  for (let j = 0; j <= n; j += 1) {
    if (j > 0) logChoose += Math.log(n - j + 1) - Math.log(j);
    if (j >= a) total += Math.exp(logChoose + j * Math.log(x) + (n - j) * Math.log1p(-x));
  }
  return total;
}

function bisect(f: (x: number) => number, target: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

describe("Wilson interval", () => {
  it("matches the §14 known answers", () => {
    const zero = wilsonInterval(0, 10)!;
    expect(zero.low).toBe(0);
    expect(zero.high).toBeCloseTo(0.2775, 4);
    const mid = wilsonInterval(45, 100)!;
    expect(mid.low).toBeCloseTo(0.3561, 4);
    expect(mid.high).toBeCloseTo(0.5476, 4);
  });

  it("treats no trials as no data, not 0%", () => {
    expect(wilsonInterval(0, 0)).toBeNull();
  });

  it("rejects impossible counts", () => {
    expect(() => wilsonInterval(3, 2)).toThrow(RangeError);
    expect(() => wilsonInterval(-1, 2)).toThrow(RangeError);
    expect(() => wilsonInterval(1.5, 2)).toThrow(RangeError);
  });
});

describe("Beta distribution", () => {
  it("computes ln Γ accurately", () => {
    expect(logGamma(1)).toBeCloseTo(0, 12);
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 12);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 12);
    expect(logGamma(0.1)).toBeCloseTo(2.252712651734206, 10);
  });

  it("matches the §14 quantile cases", () => {
    expect(betaQuantile(0.025, 1, 1)).toBeCloseTo(0.025, 10);
    expect(betaQuantile(0.975, 1, 1)).toBeCloseTo(0.975, 10);
    expect(betaQuantile(0.025, 2, 1)).toBeCloseTo(0.1581, 4);
    expect(betaQuantile(0.975, 2, 1)).toBeCloseTo(0.9874, 4);
  });

  it.each([0.001, 0.025, 0.1, 0.5, 0.9, 0.975, 0.999])("matches closed-form quantiles at q = %s", (q) => {
    for (const a of [0.5, 2, 7.5, 40]) expect(betaQuantile(q, a, 1)).toBeCloseTo(q ** (1 / a), 9);
    for (const b of [0.5, 3, 12, 250]) expect(betaQuantile(q, 1, b)).toBeCloseTo(1 - (1 - q) ** (1 / b), 9);
    expect(betaQuantile(q, 0.5, 0.5)).toBeCloseTo(Math.sin((Math.PI * q) / 2) ** 2, 9);
  });

  it.each([
    [2, 3],
    [5, 5],
    [1, 30],
    [17, 4],
    [60, 140],
  ])("agrees with the binomial-sum identity for Beta(%i, %i)", (a, b) => {
    for (const x of [0.01, 0.1, 0.3, 0.5, 0.7, 0.95]) {
      expect(betaCdf(x, a, b)).toBeCloseTo(binomialTailCdf(x, a, b), 10);
    }
    for (const q of [0.025, 0.5, 0.975]) {
      const oracle = bisect((x) => binomialTailCdf(x, a, b), q);
      expect(betaQuantile(q, a, b)).toBeCloseTo(oracle, 9);
    }
  });

  it("inverts the CDF", () => {
    for (const [a, b] of [
      [0.3, 0.7],
      [2.5, 9.1],
      [120, 3],
    ] as const) {
      for (const q of [0.01, 0.4, 0.99]) expect(betaCdf(betaQuantile(q, a, b), a, b)).toBeCloseTo(q, 10);
    }
  });

  it("rejects invalid parameters", () => {
    expect(() => betaCdf(0.5, 0, 1)).toThrow(RangeError);
    expect(() => betaQuantile(1.2, 1, 1)).toThrow(RangeError);
    expect(() => summariseBeta({ alpha: 1, beta: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});

describe("Beta-Binomial posterior", () => {
  it("matches the §14 posterior case and never reports one success as 100%", () => {
    const posterior = betaPosterior({ alpha: 1, beta: 1 }, 1, 0);
    expect(posterior).toEqual({ alpha: 2, beta: 1 });
    const summary = summariseBeta(posterior);
    expect(summary.mean).toBeCloseTo(0.6667, 4);
    expect(summary.interval.low).toBeCloseTo(0.158, 3);
    expect(summary.interval.high).toBeCloseTo(0.987, 3);
    expect(summary.mode).toBeNull();
    expect(formatEstimate(summary.mean, summary.interval, 1)).toBe("67% (16–99%), n = 1, low evidence");
  });

  it("flags low evidence by sample size or interval width", () => {
    expect(isLowEvidence(29, { low: 0.4, high: 0.5 })).toBe(true);
    expect(isLowEvidence(30, { low: 0.4, high: 0.5 })).toBe(false);
    expect(isLowEvidence(300, { low: 0.2, high: 0.41 })).toBe(true);
  });

  it("computes variance and mode", () => {
    const s = summariseBeta({ alpha: 3, beta: 7 });
    expect(s.mean).toBeCloseTo(0.3, 12);
    expect(s.variance).toBeCloseTo((3 * 7) / (100 * 11), 12);
    expect(s.mode).toBeCloseTo(2 / 8, 12);
  });
});

describe("shrinkage prior", () => {
  it("centres on the parent's rate without the segment (§5.3)", () => {
    const prior = shrinkagePrior({
      parentSuccesses: 30,
      parentFailures: 70,
      segmentSuccesses: 1,
      segmentFailures: 0,
      strength: 20,
    });
    expect(prior.mu).toBeCloseTo((30 - 1 + 1) / (100 - 1 + 2), 12);
    expect(prior.alpha + prior.beta).toBeCloseTo(20, 12);
    // One success from one observation stays near the parent, far from 100%.
    const s = summariseBeta(betaPosterior(prior, 1, 0));
    expect(s.mean).toBeLessThan(0.36);
  });

  it("rejects segments larger than the parent", () => {
    expect(() =>
      shrinkagePrior({ parentSuccesses: 1, parentFailures: 1, segmentSuccesses: 2, segmentFailures: 0, strength: 20 }),
    ).toThrow(RangeError);
  });
});

describe("stage estimates", () => {
  const counts: StageCounts = {
    stage: "suitable_prospect",
    has_data_source: true,
    organisation: { successes: 12, failures: 28, pending: 5 },
    industries: [
      { key: "plumbing", successes: 1, failures: 0, pending: 0 },
      { key: "dental", successes: 0, failures: 0, pending: 0 },
    ],
    states: [{ key: "NSW", successes: 6, failures: 10, pending: 2 }],
  };

  it("uses the configured prior for the organisation and shrinkage for segments", () => {
    const rows = computeStageEstimates(counts, { alpha: 1, beta: 1 }, 20);
    expect(rows.map((r) => `${r.segment_type}:${r.segment_key}`)).toEqual(["organisation:", "industry:plumbing", "state:NSW"]);
    const org = rows[0]!;
    expect(org).toMatchObject({ prior_alpha: 1, prior_beta: 1, posterior_alpha: 13, posterior_beta: 29, pending: 5 });
    expect(org.posterior_mean).toBeCloseTo(13 / 42, 6);
    const plumbing = rows[1]!;
    expect(plumbing.prior_source).toBe("shrinkage");
    expect(plumbing.prior_alpha + plumbing.prior_beta).toBeCloseTo(20, 5);
    expect(plumbing.posterior_mean).toBeLessThan(0.4);
    expect(plumbing.low_evidence).toBe(true);
  });

  it("labels stages without a data source", () => {
    const rows = computeStageEstimates(
      { ...counts, stage: "reply", has_data_source: false, industries: [], states: [], organisation: { successes: 0, failures: 0, pending: 0 } },
      { alpha: 1, beta: 9 },
      20,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ data_status: "no_data_source", posterior_mean: 0.1, low_evidence: true });
  });
});
