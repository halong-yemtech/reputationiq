import { haversineKm } from "@/lib/providers/mock/geography";
import { osmImportItemSchema, type OsmImportItem } from "./datasets";

/**
 * Converts an OpenStreetMap Overpass JSON export into import rows. Pure and
 * client-safe: staff choose the file, it is parsed in the browser, and only
 * the mapped rows are sent. Emails and opening hours are not imported
 * (public contact details are not consent, CLAUDE.md rule 8).
 *
 * The Overpass query for Perth is in docs/DATA_IMPORTS.md. Elements need
 * `out center` so ways and relations carry a centre point.
 */

interface OsmElement {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown };
  tags?: Record<string, unknown>;
}

/** Tag value -> industry key (public.industries). Checked in order; first hit wins. */
const INDUSTRY_RULES: [string, readonly string[], string][] = [
  ["amenity", ["restaurant", "fast_food", "food_court", "pub", "bar", "biergarten"], "restaurants"],
  ["amenity", ["cafe", "ice_cream"], "cafes"],
  ["shop", ["bakery", "coffee", "pastry", "confectionery"], "cafes"],
  ["amenity", ["dentist"], "dental"],
  ["healthcare", ["dentist"], "dental"],
  ["amenity", ["doctors", "clinic"], "medical"],
  ["healthcare", ["doctor", "clinic", "centre", "laboratory"], "medical"],
  ["healthcare", ["physiotherapist", "chiropractor", "podiatrist", "psychotherapist", "optometrist", "audiologist", "occupational_therapist", "speech_therapist", "dietitian", "counselling"], "allied_health"],
  ["shop", ["optician", "hearing_aids"], "allied_health"],
  ["amenity", ["veterinary"], "veterinary"],
  ["shop", ["pet_grooming"], "veterinary"],
  ["shop", ["hairdresser", "beauty", "massage", "tattoo", "cosmetics", "nail_salon"], "beauty"],
  ["amenity", ["spa"], "beauty"],
  ["leisure", ["fitness_centre", "sports_centre", "dance"], "fitness"],
  ["amenity", ["gym"], "fitness"],
  ["shop", ["car_repair", "car", "tyres", "car_parts", "motorcycle", "motorcycle_repair"], "automotive"],
  ["amenity", ["car_wash", "vehicle_inspection"], "automotive"],
  ["craft", ["electrician", "electronics_repair"], "electrical"],
  ["craft", ["plumber", "hvac"], "plumbing"],
  ["craft", ["builder", "carpenter", "roofer", "tiler", "plasterer", "painter", "glaziery", "stonemason", "window_construction", "floorer", "joiner"], "building"],
  ["office", ["construction_company", "architect"], "building"],
  ["shop", ["dry_cleaning", "laundry"], "cleaning"],
  ["craft", ["cleaning"], "cleaning"],
  ["office", ["estate_agent", "property_management"], "real_estate"],
  ["office", ["lawyer", "notary", "migration_agent"], "legal"],
  ["office", ["accountant", "tax_advisor", "financial_advisor"], "accounting"],
  ["office", ["moving_company"], "removalists"],
  ["shop", ["storage_rental"], "removalists"],
  ["craft", ["gardener", "landscaper", "arborist"], "landscaping"],
  ["shop", ["garden_centre"], "landscaping"],
  ["tourism", ["hotel", "motel", "guest_house", "hostel", "caravan_site", "apartment", "chalet"], "accommodation"],
];

/** Amenity values that are businesses customers review (others: benches, parking, schools, ...). */
const BUSINESS_AMENITIES = new Set(
  INDUSTRY_RULES.filter(([key]) => key === "amenity").flatMap(([, values]) => values),
);
const NON_BUSINESS_OFFICES = new Set(["government", "diplomatic", "religion", "political_party", "union", "ngo", "association", "educational_institution"]);
const LODGING = new Set(INDUSTRY_RULES.filter(([key]) => key === "tourism").flatMap(([, values]) => values));

const STATES: Record<string, string> = {
  wa: "WA", "western australia": "WA", nsw: "NSW", "new south wales": "NSW", vic: "VIC", victoria: "VIC",
  qld: "QLD", queensland: "QLD", sa: "SA", "south australia": "SA", tas: "TAS", tasmania: "TAS",
  act: "ACT", "australian capital territory": "ACT", nt: "NT", "northern territory": "NT",
};

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : null;
};
const first = (v: unknown, max: number) => str(typeof v === "string" ? v.split(";")[0] : v, max);
const humanise = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Whether the element is a business, and its industry key (null when unmapped) and categories. */
export function classifyOsmTags(tags: Record<string, unknown>): { business: boolean; industry: string | null; categories: string[] } {
  const value = (k: string) => (typeof tags[k] === "string" ? (tags[k] as string) : null);
  const categories = ["shop", "amenity", "craft", "office", "healthcare", "tourism", "leisure"]
    .map(value)
    .filter((v): v is string => Boolean(v) && v !== "yes")
    .map(humanise)
    .slice(0, 5);
  for (const [key, values, industry] of INDUSTRY_RULES) {
    const v = value(key);
    if (v && values.includes(v)) return { business: true, industry, categories };
  }
  const shop = value("shop");
  if (shop && shop !== "vacant" && shop !== "no") return { business: true, industry: "retail", categories };
  const office = value("office");
  if (office && !NON_BUSINESS_OFFICES.has(office)) return { business: true, industry: null, categories };
  if (value("craft")) return { business: true, industry: null, categories };
  const amenity = value("amenity");
  if (amenity && BUSINESS_AMENITIES.has(amenity)) return { business: true, industry: null, categories };
  const tourism = value("tourism");
  if (tourism && LODGING.has(tourism)) return { business: true, industry: "accommodation", categories };
  return { business: false, industry: null, categories };
}

export interface OsmConversion {
  items: OsmImportItem[];
  /** Elements read from the file. */
  read: number;
  skipped: { not_business: number; no_name: number; outside_area: number; invalid: number; duplicate: number };
}

export interface OsmConversionOptions {
  /** State for elements without addr:state (the import's region). */
  defaultState: string;
  /** Keep only elements within this circle (e.g. Perth: 50 km of the CBD). */
  within?: { latitude: number; longitude: number; radiusKm: number } | null;
}

export function convertOverpass(json: unknown, options: OsmConversionOptions): OsmConversion {
  const out: OsmConversion = { items: [], read: 0, skipped: { not_business: 0, no_name: 0, outside_area: 0, invalid: 0, duplicate: 0 } };
  const elements = (json && typeof json === "object" && Array.isArray((json as { elements?: unknown }).elements)
    ? (json as { elements: unknown[] }).elements
    : []) as OsmElement[];
  const seen = new Set<string>();
  for (const el of elements) {
    out.read += 1;
    const tags = el.tags && typeof el.tags === "object" ? el.tags : {};
    const kind = classifyOsmTags(tags);
    if (!kind.business) {
      out.skipped.not_business += 1;
      continue;
    }
    const name = str(tags.name, 200) ?? str(tags.brand, 200);
    if (!name) {
      out.skipped.no_name += 1;
      continue;
    }
    const lat = typeof el.lat === "number" ? el.lat : typeof el.center?.lat === "number" ? el.center.lat : null;
    const lon = typeof el.lon === "number" ? el.lon : typeof el.center?.lon === "number" ? el.center.lon : null;
    if (options.within && (lat === null || lon === null || haversineKm(options.within.latitude, options.within.longitude, lat, lon) > options.within.radiusKm)) {
      out.skipped.outside_area += 1;
      continue;
    }
    const id = `osm:${String(el.type)}/${String(el.id)}`;
    if (seen.has(id)) {
      out.skipped.duplicate += 1;
      continue;
    }
    seen.add(id);
    const houseNumber = str(tags["addr:housenumber"], 20);
    const unit = str(tags["addr:unit"], 20);
    const streetName = str(tags["addr:street"], 160);
    const street = streetName ? [unit && houseNumber ? `${unit}/${houseNumber}` : houseNumber, streetName].filter(Boolean).join(" ") : null;
    const stateTag = str(tags["addr:state"], 40);
    const postcode = str(tags["addr:postcode"], 10);
    const candidate = {
      provider_business_id: id,
      name,
      street,
      suburb: str(tags["addr:suburb"], 120) ?? str(tags["addr:city"], 120),
      state: (stateTag && STATES[stateTag.toLowerCase()]) || options.defaultState,
      postcode: postcode && /^\d{4}$/.test(postcode) ? postcode : null,
      phone: first(tags.phone ?? tags["contact:phone"], 40),
      website: first(tags.website ?? tags["contact:website"] ?? tags.url, 300),
      categories: kind.categories,
      industry_key: kind.industry,
      latitude: lat === null ? null : Math.round(lat * 1e6) / 1e6,
      longitude: lon === null ? null : Math.round(lon * 1e6) / 1e6,
    };
    const parsed = osmImportItemSchema.safeParse(candidate);
    if (!parsed.success) {
      out.skipped.invalid += 1;
      continue;
    }
    out.items.push(parsed.data);
  }
  return out;
}
