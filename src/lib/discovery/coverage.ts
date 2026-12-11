import { AU_STATES, INDUSTRIES } from "./reference";

/**
 * Aggregations over get_discovery_coverage cells for the Geographic Coverage
 * and Industries pages. Pure so they can be unit-tested.
 */
export interface CoverageCell {
  state: string;
  industry_key: string;
  businesses: number;
  synthetic_businesses: number;
  sweeps: number;
  last_swept_at: string | null;
  last_stop_reason: string | null;
}

export interface CoverageTotals {
  businesses: number;
  synthetic: number;
  sweeps: number;
  segmentsSwept: number;
  lastSweptAt: string | null;
}

const EMPTY: CoverageTotals = { businesses: 0, synthetic: 0, sweeps: 0, segmentsSwept: 0, lastSweptAt: null };

function add(t: CoverageTotals, c: CoverageCell): CoverageTotals {
  return {
    businesses: t.businesses + c.businesses + c.synthetic_businesses,
    synthetic: t.synthetic + c.synthetic_businesses,
    sweeps: t.sweeps + c.sweeps,
    segmentsSwept: t.segmentsSwept + (c.sweeps > 0 ? 1 : 0),
    lastSweptAt:
      c.last_swept_at && (!t.lastSweptAt || c.last_swept_at > t.lastSweptAt) ? c.last_swept_at : t.lastSweptAt,
  };
}

export function coverageIndex(cells: readonly CoverageCell[]): Map<string, CoverageCell> {
  return new Map(cells.map((c) => [`${c.state}:${c.industry_key}`, c]));
}

export function totalsBy(cells: readonly CoverageCell[], key: "state" | "industry_key"): Map<string, CoverageTotals> {
  const out = new Map<string, CoverageTotals>();
  for (const c of cells) out.set(c[key], add(out.get(c[key]) ?? EMPTY, c));
  return out;
}

export function grandTotal(cells: readonly CoverageCell[]): CoverageTotals {
  return cells.reduce(add, EMPTY);
}

/** Segments (state × industry) of the reference grid that have been swept at least once. */
export function sweptShare(cells: readonly CoverageCell[]): { swept: number; total: number } {
  const known = new Set<string>(AU_STATES.map((s) => s.code));
  const industries = new Set<string>(INDUSTRIES.map((i) => i.key));
  const swept = cells.filter((c) => c.sweeps > 0 && known.has(c.state) && industries.has(c.industry_key)).length;
  return { swept, total: AU_STATES.length * INDUSTRIES.length };
}
