import { haversineKm } from "@/lib/providers/mock/geography";
import type { PlaceMatch, PlaceQuery } from "@/lib/providers/types";

/**
 * Decides whether a provider's place is the business on record, from the
 * business's own address and the provider's address fields. Runs in memory
 * inside the adapter: only the returned verdict and yes/no checks are kept,
 * never the provider's address (docs/COMPLIANCE.md §6).
 */
export interface ProviderAddress {
  postcode: string | null;
  street_number: string | null;
  route: string | null;
  latitude: number | null;
  longitude: number | null;
}

const STREET_TYPES = new Map([
  ["st", "street"], ["rd", "road"], ["ave", "avenue"], ["av", "avenue"], ["hwy", "highway"], ["dr", "drive"],
  ["pde", "parade"], ["cres", "crescent"], ["cr", "crescent"], ["ct", "court"], ["pl", "place"], ["tce", "terrace"],
  ["bvd", "boulevard"], ["blvd", "boulevard"], ["ln", "lane"], ["cl", "close"], ["cct", "circuit"], ["esp", "esplanade"],
  ["gr", "grove"], ["sq", "square"], ["wy", "way"], ["mews", "mews"],
]);

function streetTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => STREET_TYPES.get(t) ?? t);
}

/** "Shop 3, 12-14 Smith St" -> { number: "12", name: "smith street" }. */
export function parseStreet(street: string | null): { number: string | null; name: string | null } {
  if (!street) return { number: null, name: null };
  const tail = street.split(",").pop()!.trim();
  const m = /(?:^|\s)(?:\d+[a-z]?\/)?(\d+)[a-z]?(?:\s*-\s*\d+[a-z]?)?\s+(.+)$/i.exec(tail);
  if (!m) return { number: null, name: streetTokens(tail).join(" ") || null };
  return { number: m[1]!, name: streetTokens(m[2]!).join(" ") || null };
}

export function distanceBand(metres: number): PlaceMatch["distance_band"] {
  if (metres < 100) return "under_100m";
  if (metres < 500) return "under_500m";
  return "over_500m";
}

export function comparePlace(query: PlaceQuery, place: ProviderAddress): PlaceMatch {
  const ours = parseStreet(query.street);
  const theirs = { number: place.street_number?.replace(/[^0-9].*$/, "") || null, name: place.route ? streetTokens(place.route).join(" ") : null };
  const samePostcode = query.postcode && place.postcode ? query.postcode === place.postcode.trim() : null;
  const sameNumber = ours.number && theirs.number ? ours.number === theirs.number : null;
  const sameStreet = ours.name && theirs.name ? ours.name === theirs.name : null;
  let band: PlaceMatch["distance_band"] = null;
  if (query.latitude !== null && query.longitude !== null && place.latitude !== null && place.longitude !== null) {
    band = distanceBand(haversineKm(query.latitude, query.longitude, place.latitude, place.longitude) * 1000);
  }

  let verdict: PlaceMatch["verdict"] = "unsure";
  if (samePostcode === false || (band === "over_500m" && sameStreet !== true)) verdict = "mismatch";
  else if (sameNumber === true && sameStreet === true) verdict = "match";
  else if (band === "under_100m" && sameStreet !== false) verdict = "match";
  return { verdict, same_postcode: samePostcode, same_street_number: sameNumber, same_street: sameStreet, distance_band: band };
}
