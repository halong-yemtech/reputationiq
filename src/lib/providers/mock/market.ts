import type { AreaCountQuery } from "../types";
import { rngFor } from "./prng";

/**
 * Synthetic place counts for the market map (simulation only). A count is
 * listings per 100k residents for the industry, times the area's population,
 * times the share of the rating band, with seeded jitter. Band 0 (every
 * rated listing) is exactly the sum of bands 1-4, as it should be live.
 */

/** Rated listings per 100k residents, a plausible shape for an Australian city. */
export const PER_100K: Record<string, number> = {
  automotive: 95,
  restaurants: 190,
  cafes: 120,
  accommodation: 35,
  real_estate: 60,
  electrical: 70,
  plumbing: 65,
  building: 85,
  cleaning: 45,
  dental: 38,
  medical: 55,
  allied_health: 80,
  beauty: 150,
  fitness: 45,
  legal: 40,
  accounting: 50,
  veterinary: 16,
  retail: 260,
  removalists: 22,
  landscaping: 40,
};

/** Share of rated listings in bands 1-4 (under 3.0, 3.0-3.9, 4.0-4.4, 4.5+). */
export const BAND_SHARE = [0.07, 0.11, 0.24, 0.58];

function bandOf(min: number, max: number): number {
  if (min <= 1 && max >= 5) return 0;
  if (max < 3) return 1;
  if (max < 4) return 2;
  if (max < 4.5) return 3;
  return 4;
}

function bandCount(seed: number, query: AreaCountQuery, band: number): number {
  const population = query.area.population_estimate ?? Math.round(Math.PI * (query.area.radius_m / 1000) ** 2 * 400);
  const perCapita = (PER_100K[query.industry_key] ?? 50) * (population / 100_000);
  const rng = rngFor("market", seed, query.area.key, query.industry_key, band);
  const jitter = 0.8 + rng() * 0.4;
  return Math.max(0, Math.round(perCapita * BAND_SHARE[band - 1]! * jitter));
}

export function syntheticPlaceCount(seed: number, query: AreaCountQuery): number {
  const band = bandOf(query.min_rating, query.max_rating);
  if (band === 0) return [1, 2, 3, 4].reduce((sum, b) => sum + bandCount(seed, query, b), 0);
  return bandCount(seed, query, band);
}
