/**
 * Predictive model validation metrics (STATISTICAL_MODELS.md §10.3–10.4).
 * Ready for the baseline models that arrive once mature labelled cohorts
 * exist. Labels are 0/1; scores are probabilities in [0, 1].
 */

export interface Confusion {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}

export function confusion(labels: readonly number[], scores: readonly number[], threshold: number): Confusion {
  const c = { tp: 0, fp: 0, tn: 0, fn: 0 };
  labels.forEach((y, i) => {
    const predicted = scores[i]! >= threshold;
    if (predicted && y === 1) c.tp += 1;
    else if (predicted) c.fp += 1;
    else if (y === 1) c.fn += 1;
    else c.tn += 1;
  });
  return c;
}

export function precisionRecallF1(c: Confusion) {
  const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : null;
  const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  return { precision, recall, f1 };
}

/** ROC-AUC by the Mann–Whitney statistic; ties count one half. */
export function rocAuc(labels: readonly number[], scores: readonly number[]): number | null {
  const pairs = labels.map((y, i) => [scores[i]!, y] as const).sort((a, b) => a[0] - b[0]);
  const positives = labels.filter((y) => y === 1).length;
  const negatives = labels.length - positives;
  if (positives === 0 || negatives === 0) return null;
  let rankSum = 0;
  let i = 0;
  while (i < pairs.length) {
    let j = i;
    while (j < pairs.length && pairs[j]![0] === pairs[i]![0]) j += 1;
    const averageRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k += 1) if (pairs[k]![1] === 1) rankSum += averageRank;
    i = j;
  }
  return (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

/** Average precision Σ (Rₙ − Rₙ₋₁) Pₙ, reported with the base rate. */
export function averagePrecision(labels: readonly number[], scores: readonly number[]): { ap: number; baseRate: number } | null {
  const positives = labels.filter((y) => y === 1).length;
  if (positives === 0) return null;
  const order = labels.map((y, i) => [scores[i]!, y] as const).sort((a, b) => b[0] - a[0]);
  let tp = 0;
  let fp = 0;
  let previousRecall = 0;
  let ap = 0;
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j < order.length && order[j]![0] === order[i]![0]) {
      if (order[j]![1] === 1) tp += 1;
      else fp += 1;
      j += 1;
    }
    const recall = tp / positives;
    ap += (recall - previousRecall) * (tp / (tp + fp));
    previousRecall = recall;
    i = j;
  }
  return { ap, baseRate: positives / labels.length };
}

export function brierScore(labels: readonly number[], scores: readonly number[]): number | null {
  if (labels.length === 0) return null;
  return labels.reduce((s, y, i) => s + (scores[i]! - y) ** 2, 0) / labels.length;
}

/** Reliability diagram over equal-frequency bins, and the expected calibration error. */
export function calibration(labels: readonly number[], scores: readonly number[], bins = 10) {
  const order = labels.map((y, i) => [scores[i]!, y] as const).sort((a, b) => a[0] - b[0]);
  const n = order.length;
  const out: { meanScore: number; observedRate: number; n: number }[] = [];
  let ece = 0;
  for (let b = 0; b < bins; b += 1) {
    const slice = order.slice(Math.floor((b * n) / bins), Math.floor(((b + 1) * n) / bins));
    if (slice.length === 0) continue;
    const meanScore = slice.reduce((s, [p]) => s + p, 0) / slice.length;
    const observedRate = slice.reduce((s, [, y]) => s + y, 0) / slice.length;
    out.push({ meanScore, observedRate, n: slice.length });
    ece += (slice.length / n) * Math.abs(observedRate - meanScore);
  }
  return { bins: out, ece: n > 0 ? ece : null };
}

/** Population stability index over fixed bins: < 0.10 stable, 0.10–0.25 monitor, > 0.25 investigate. */
export function populationStabilityIndex(expected: readonly number[], actual: readonly number[]): number {
  const e = expected.reduce((s, v) => s + v, 0);
  const a = actual.reduce((s, v) => s + v, 0);
  const floor = 1e-4;
  return expected.reduce((sum, ev, i) => {
    const ep = Math.max(ev / e, floor);
    const ap = Math.max((actual[i] ?? 0) / a, floor);
    return sum + (ap - ep) * Math.log(ap / ep);
  }, 0);
}
