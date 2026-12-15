import { ProviderError } from "../errors";
import { RATED_PLACES_LIST_MAX, type GeoRect, type PlaceIdPage, type PlaceSweepQuery, type RatedRectQuery, type SweepArea } from "../types";
import { BAND_SHARE, PER_100K } from "./market";
import { hashString, rngFor } from "./prng";

/**
 * A synthetic world of places for place-ID sweeps and the low-rated finder
 * (simulation only). Each area and industry gets a fixed set of places,
 * denser towards the centre like a real city, with the market map's
 * per-capita rates and rating shares. A place's rating comes from its ID
 * alone, so a sweep, the finder and a live listing of the same ID agree.
 * IDs ("synsweep_...") can never be mistaken for real Google place IDs.
 */

export interface SyntheticPlace {
  place_id: string;
  latitude: number;
  longitude: number;
  rating: number | null;
}

const SWEEP_ID = /^synsweep_[a-z0-9]{2}_[a-z0-9]{1,6}_[0-9a-f]{6}$/;
/** Google's Text Search returns at most 60 results, 20 a page. */
export const SWEEP_RESULT_CAP = 60;
const PAGE_SIZE = 20;
/** Share of listings without a rating yet. */
const UNRATED_SHARE = 0.06;
const BAND_BOUNDS: [number, number][] = [
  [1.0, 2.9],
  [3.0, 3.9],
  [4.0, 4.4],
  [4.5, 5.0],
];

export function isSyntheticSweepPlaceId(placeId: string): boolean {
  return SWEEP_ID.test(placeId);
}

/** The rating of a synthetic swept place (null when it has none), from its ID. */
export function syntheticSweepRating(seed: number, placeId: string): number | null {
  const rng = rngFor("sweep_rating", seed, placeId);
  if (rng() < UNRATED_SHARE) return null;
  let r = rng();
  let band = 0;
  while (band < BAND_SHARE.length - 1 && r >= BAND_SHARE[band]!) {
    r -= BAND_SHARE[band]!;
    band += 1;
  }
  const [lo, hi] = BAND_BOUNDS[band]!;
  return Math.round((lo + rng() * (hi - lo)) * 10) / 10;
}

const worlds = new Map<string, SyntheticPlace[]>();
const WORLD_CACHE = 64;

export function syntheticAreaPlaces(seed: number, area: SweepArea, industryKey: string): SyntheticPlace[] {
  const key = `${seed}|${area.key}|${area.latitude}|${area.longitude}|${area.radius_m}|${area.population_estimate}|${industryKey}`;
  const cached = worlds.get(key);
  if (cached) return cached;
  const population = area.population_estimate ?? Math.round(Math.PI * (area.radius_m / 1000) ** 2 * 400);
  const rated = ((PER_100K[industryKey] ?? 50) * population) / 100_000;
  const total = Math.round(rated / (1 - UNRATED_SHARE));
  const tag = hashString(industryKey).toString(36).padStart(2, "0").slice(-2);
  const rng = rngFor("sweep_world", seed, area.key, industryKey);
  const cosLat = Math.cos((area.latitude * Math.PI) / 180);
  const places: SyntheticPlace[] = [];
  for (let k = 0; k < total; k += 1) {
    const suffix = (hashString(`${seed}|${area.key}|${industryKey}|${k}`) & 0xffffff).toString(16).padStart(6, "0");
    const placeId = `synsweep_${tag}_${k.toString(36)}_${suffix}`;
    // Distance uniform in [0, radius): density falls off from the centre.
    const d = area.radius_m * rng();
    const a = 2 * Math.PI * rng();
    places.push({
      place_id: placeId,
      latitude: area.latitude + (d * Math.cos(a)) / 111_320,
      longitude: area.longitude + (d * Math.sin(a)) / (111_320 * cosLat),
      rating: syntheticSweepRating(seed, placeId),
    });
  }
  if (worlds.size >= WORLD_CACHE) worlds.delete(worlds.keys().next().value!);
  worlds.set(key, places);
  return places;
}

function inRect(p: SyntheticPlace, r: GeoRect): boolean {
  return p.latitude >= r.south && p.latitude < r.north && p.longitude >= r.west && p.longitude < r.east;
}

/** One page of an ID-only search: at most 60 results in all, 20 a page, like Google. */
export function syntheticSweepPage(seed: number, query: PlaceSweepQuery): PlaceIdPage {
  const page = query.page_token === null ? 1 : Number(/^synpage_([23])$/.exec(query.page_token)?.[1] ?? NaN);
  if (!Number.isInteger(page)) throw new ProviderError("invalid_request", "The page token is not valid.");
  const found = syntheticAreaPlaces(seed, query.area, query.industry_key)
    .filter((p) => inRect(p, query.rect))
    .map((p) => p.place_id)
    .sort()
    .slice(0, SWEEP_RESULT_CAP);
  const start = (page - 1) * PAGE_SIZE;
  return {
    place_ids: found.slice(start, start + PAGE_SIZE),
    next_page_token: start + PAGE_SIZE < found.length ? `synpage_${page + 1}` : null,
  };
}

function ratedInRect(seed: number, query: RatedRectQuery): string[] {
  return syntheticAreaPlaces(seed, query.area, query.industry_key)
    .filter((p) => p.rating !== null && p.rating >= query.min_rating && p.rating <= query.max_rating && inRect(p, query.rect))
    .map((p) => p.place_id)
    .sort();
}

export function syntheticRatedCount(seed: number, query: RatedRectQuery): number {
  return ratedInRect(seed, query).length;
}

/** Place IDs only when 100 or fewer match, as Google's Places Aggregate API documents. */
export function syntheticRatedList(seed: number, query: RatedRectQuery): string[] {
  const ids = ratedInRect(seed, query);
  if (ids.length > RATED_PLACES_LIST_MAX) {
    throw new ProviderError("invalid_request", `More than ${RATED_PLACES_LIST_MAX} places match; split the area first.`);
  }
  return ids;
}
