/**
 * Market-map rating bands. Mirrors private.market_band_bounds(): band 0 is
 * every rated listing and bands 1-4 partition it, so they add up to band 0.
 */
export const MARKET_BANDS = [
  { band: 0, label: "All rated", short: "All rated", min: 1.0, max: 5.0 },
  { band: 1, label: "Under 3.0", short: "< 3.0", min: 1.0, max: 2.9 },
  { band: 2, label: "3.0 to 3.9", short: "3.0–3.9", min: 3.0, max: 3.9 },
  { band: 3, label: "4.0 to 4.4", short: "4.0–4.4", min: 4.0, max: 4.4 },
  { band: 4, label: "4.5 and above", short: "4.5+", min: 4.5, max: 5.0 },
] as const;

export type MarketBand = (typeof MARKET_BANDS)[number]["band"];

export const CELLS_PER_INDUSTRY = MARKET_BANDS.length;

/** Counts for one area and industry, by band (undefined = not counted). */
export type BandCounts = Partial<Record<MarketBand, number>>;

/** "Under 4.0": the opportunity view (bands 1 + 2), or null unless both are known. */
export function underFour(counts: BandCounts): number | null {
  return counts[1] === undefined || counts[2] === undefined ? null : counts[1] + counts[2];
}

/** Whether bands 1-4 add up to band 0 (a sanity check the live probe relies on). */
export function bandsConsistent(counts: BandCounts): boolean | null {
  if ([0, 1, 2, 3, 4].some((b) => counts[b as MarketBand] === undefined)) return null;
  return counts[1]! + counts[2]! + counts[3]! + counts[4]! === counts[0]!;
}

/** Listings per 10,000 residents, or null without a population. */
export function per10k(count: number | undefined, population: number | null): number | null {
  if (count === undefined || !population) return null;
  return Math.round((count / population) * 100_000) / 10;
}
