import type { LiveListing, LiveReview, PlaceCandidates, PlaceMatch, PlaceQuery } from "../types";
import { hashString, rngFor } from "./prng";
import { chooseTemplate, syntheticReviewText } from "./reviews";
import { isSyntheticSweepPlaceId, syntheticSweepRating } from "./sweep";

/**
 * Synthetic stand-ins for Google place lookups (simulation only). Place IDs
 * are deterministic from the business's own name and postcode, carry their
 * candidate rank, and are obviously fake ("synplace_..."), so they can never
 * be mistaken for, or collide with, real Google place IDs.
 */

const PLACE_ID = /^synplace_([0-9a-f]{8})_([0-4])$/;

function lookupKey(query: PlaceQuery): string {
  const name = query.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return `${name}|${query.postcode ?? ""}|${(query.suburb ?? "").toLowerCase()}`;
}

/** Up to three candidates; about 8% of businesses have no listing at all. */
export function syntheticPlaceCandidates(seed: number, query: PlaceQuery): PlaceCandidates {
  const key = lookupKey(query);
  const rng = rngFor("places", seed, key);
  if (rng() < 0.08) return { place_ids: [] };
  const n = 1 + Math.floor(rng() * 3);
  const base = hashString(`${seed}|${key}`).toString(16).padStart(8, "0");
  return { place_ids: Array.from({ length: n }, (_, i) => `synplace_${base}_${i}`) };
}

export function isSyntheticPlaceId(placeId: string): boolean {
  return PLACE_ID.test(placeId);
}

/** The top candidate usually matches; lower-ranked ones rarely do. */
export function syntheticPlaceMatch(seed: number, placeId: string, query: PlaceQuery): PlaceMatch | null {
  const m = PLACE_ID.exec(placeId);
  if (!m) return null;
  const rank = Number(m[2]);
  const r = rngFor("place_match", seed, placeId, lookupKey(query))();
  const [match, unsure] = rank === 0 ? [0.8, 0.1] : rank === 1 ? [0.4, 0.2] : [0.1, 0.1];
  if (r < match) {
    return { verdict: "match", same_postcode: true, same_street_number: query.street ? true : null, same_street: query.street ? true : null, distance_band: "under_100m" };
  }
  if (r < match + unsure) {
    return { verdict: "unsure", same_postcode: true, same_street_number: false, same_street: query.street ? true : null, distance_band: "under_500m" };
  }
  return { verdict: "mismatch", same_postcode: r < 0.95, same_street_number: false, same_street: false, distance_band: "over_500m" };
}

const RELATIVE = ["a week ago", "2 weeks ago", "a month ago", "2 months ago", "5 months ago", "a year ago", "2 years ago"];
const RELATIVE_DAYS = [7, 14, 30, 60, 150, 365, 730];

/** A listing like Google's: rating, count and at most five reviews, all synthetic. */
export function syntheticLiveListing(seed: number, placeId: string, now: Date): LiveListing | null {
  const swept = isSyntheticSweepPlaceId(placeId);
  if (!swept && !PLACE_ID.test(placeId)) return null;
  const rng = rngFor("listing", seed, placeId);
  let rating: number | null;
  if (swept) {
    // A swept place's rating is fixed by its ID, so it matches what the finder saw.
    rating = syntheticSweepRating(seed, placeId);
  } else {
    const hasReviews = rng() > 0.06;
    // Skewed high, like real listings, with a tail of poorly rated ones.
    const centre = rng() < 0.18 ? 1.6 + rng() * 2.2 : 3.9 + rng() * 1.1;
    rating = hasReviews ? Math.min(5, Math.round(centre * 10) / 10) : null;
  }
  const reviewCount = rating !== null ? 3 + Math.floor(rng() ** 2 * 600) : 0;
  const reviews: LiveReview[] = [];
  for (let i = 0; i < Math.min(5, reviewCount); i += 1) {
    const r = rngFor("listing_review", seed, placeId, i);
    const stars = Math.min(5, Math.max(1, Math.round((rating ?? 3) + (r() - 0.5) * 3)));
    const slot = Math.floor(r() * RELATIVE.length);
    reviews.push({
      author_name: `Synthetic reviewer ${i + 1}`,
      author_url: null,
      rating: stars,
      text: syntheticReviewText(chooseTemplate(stars, r(), r())),
      relative_time: RELATIVE[slot]!,
      published_at: new Date(now.getTime() - RELATIVE_DAYS[slot]! * 86_400_000).toISOString(),
    });
  }
  return {
    place_id: placeId,
    // Linked places show the CRM business's own name; swept ones need a label.
    name: swept ? `Synthetic place ${placeId.slice(-6)}` : null,
    rating,
    review_count: reviewCount,
    maps_url: null,
    reviews,
    attributions: [{ text: "Synthetic listing generated in simulation", url: null }],
    is_synthetic: true,
  };
}
