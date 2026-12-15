import {
  scrapedListingItemSchema,
  scrapedReviewItemSchema,
  type ScrapedListingItem,
  type ScrapedReviewItem,
} from "./datasets";

/**
 * Converts the scrape.ly exports of Google Maps (a JSON array of listings and
 * a JSON array of reviews) into import rows. Pure and client-safe: staff
 * choose the files, they are parsed in the browser, and only the mapped rows
 * are sent. The files are data, never instructions.
 *
 * Kept: name, address, phone, website, categories, location, rating, review
 * count and place ID of each listing; the rating, text, date and reviewer's
 * name of each review. Dropped: opening hours, images, owner updates, review
 * distributions, reviewer IDs, profile links and photos, owner replies and
 * review images. See docs/DATA_IMPORTS.md §9.
 */

type Json = Record<string, unknown>;

/** Google category -> industry key (public.industries). Checked in order; first hit wins. */
const INDUSTRY_RULES: [RegExp, string][] = [
  [/\b(dentist|dental|orthodontist)\b/i, "dental"],
  [/\b(veterinar\w*|animal hospital|pet groom\w*)\b/i, "veterinary"],
  [/\b(physiotherap|chiropract|podiatr|psycholog|optometr|audiolog|occupational therap|speech patholog|dietitian|counsell?or|osteopath)/i, "allied_health"],
  [/\b(doctor|medical|general practitioner|clinic|hospital|pathology)\b/i, "medical"],
  [/\b(accountant|accounting|bookkeeping|tax (preparation|consultant|agent|advisor)|payroll)\b/i, "accounting"],
  [/\b(law firm|lawyer|solicitor|barrister|attorney|conveyancer|legal|immigration)\b/i, "legal"],
  [/\b(real estate|property management)\b/i, "real_estate"],
  [/\b(electrician|electrical|solar)\b/i, "electrical"],
  [/\b(plumber|plumbing|air conditioning|hvac|drainage)\b/i, "plumbing"],
  [/\b(builder|construction|carpenter|cabinet maker|excavating|flooring contractor|fence contractor|roofing|tiler|renovation|concrete|handyman|drilling contractor|bricklayer|plasterer|painter)\b/i, "building"],
  [/\b(cleaning|cleaner|rubbish|waste management)\b/i, "cleaning"],
  [/\b(removalist|moving company|self-storage|storage facility|courier|freight forwarding)\b/i, "removalists"],
  [/\b(gardener|landscap\w*|arborist|tree service|swimming pool\w*)\b/i, "landscaping"],
  [/\b(cafe|café|coffee|bakery|patisserie)/i, "cafes"],
  [/\b(restaurant|steak house|takeaway|pizza|pub|bar|caterer|catering|fast food|bistro|diner)\b/i, "restaurants"],
  [/\b(hotel|motel|lodging|hostel|bed & breakfast|holiday park|serviced apartment|guest house)\b/i, "accommodation"],
  [/\b(hair\w*|barber|beauty|nail salon|spa|tattoo|massage)\b/i, "beauty"],
  [/\b(gym|fitness|personal trainer|yoga|pilates)\b/i, "fitness"],
  [/\b(car|auto|automotive|mechanic|tyre|tire|smash repair|panel beater|motorcycle)\b/i, "automotive"],
  [/\b(store|shop|boutique|retailer)\b/i, "retail"],
];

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
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The records of an export: a top-level array, or an object with an items array. */
function records(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  if (isObject(json) && Array.isArray(json.items)) return json.items;
  return [];
}

/** Industry for a listing from its Google categories, or null when unmapped. */
export function industryForCategories(categories: readonly string[]): string | null {
  for (const category of categories) {
    for (const [pattern, industry] of INDUSTRY_RULES) {
      if (pattern.test(category)) return industry;
    }
  }
  return null;
}

export interface ScrapedListingConversion {
  items: ScrapedListingItem[];
  /** Records read from the file. */
  read: number;
  skipped: { no_place_id: number; no_name: number; outside_australia: number; closed: number; duplicate: number; invalid: number };
}

export function convertScrapedListings(json: unknown, options: { defaultState: string }): ScrapedListingConversion {
  const out: ScrapedListingConversion = {
    items: [],
    read: 0,
    skipped: { no_place_id: 0, no_name: 0, outside_australia: 0, closed: 0, duplicate: 0, invalid: 0 },
  };
  const seen = new Set<string>();
  for (const record of records(json)) {
    out.read += 1;
    if (!isObject(record)) {
      out.skipped.invalid += 1;
      continue;
    }
    const placeId = str(record.placeId, 300);
    if (!placeId) {
      out.skipped.no_place_id += 1;
      continue;
    }
    const name = str(record.title, 200);
    if (!name) {
      out.skipped.no_name += 1;
      continue;
    }
    const country = str(record.countryCode, 2);
    if (country && country.toUpperCase() !== "AU") {
      out.skipped.outside_australia += 1;
      continue;
    }
    if (record.permanentlyClosed === true) {
      out.skipped.closed += 1;
      continue;
    }
    if (seen.has(placeId)) {
      out.skipped.duplicate += 1;
      continue;
    }
    seen.add(placeId);

    const rawState = str(record.state, 60);
    const state = rawState ? STATES[rawState.toLowerCase()] : options.defaultState;
    const categories = [
      ...new Set(
        [record.categoryName, ...(Array.isArray(record.categories) ? record.categories : [])]
          .map((c) => str(c, 80))
          .filter((c): c is string => c !== null),
      ),
    ].slice(0, 20);
    const location = isObject(record.location) ? record.location : {};
    const rating = num(record.totalScore);
    const reviews = num(record.reviewsCount);
    const postcode = str(record.postalCode, 4);
    const candidate = {
      provider_business_id: placeId,
      name,
      street: str(record.street, 200),
      suburb: str(record.city, 120),
      state,
      postcode: postcode && /^\d{4}$/.test(postcode) ? postcode : null,
      phone: str(record.phoneUnformatted, 40) ?? str(record.phone, 40),
      website: str(record.website, 300),
      categories,
      industry_key: industryForCategories(categories),
      latitude: num(location.lat),
      longitude: num(location.lng),
      rating: rating !== null && rating >= 1 && rating <= 5 ? rating : null,
      review_count: reviews !== null && Number.isInteger(reviews) && reviews >= 0 ? reviews : null,
    };
    const parsed = scrapedListingItemSchema.safeParse(candidate);
    if (!parsed.success) {
      out.skipped.invalid += 1;
      continue;
    }
    out.items.push(parsed.data);
  }
  return out;
}

export interface ScrapedReviewConversion {
  items: ScrapedReviewItem[];
  read: number;
  /** Distinct listings the reviews belong to. */
  businesses: number;
  skipped: { no_listing: number; duplicate: number; invalid: number };
}

/**
 * Reviews whose listing is not among `listingIds` (the place IDs of the
 * listings being imported) are skipped: a review is stored only with its
 * business.
 */
export function convertScrapedReviews(json: unknown, listingIds: ReadonlySet<string>): ScrapedReviewConversion {
  const out: ScrapedReviewConversion = { items: [], read: 0, businesses: 0, skipped: { no_listing: 0, duplicate: 0, invalid: 0 } };
  const seen = new Set<string>();
  const places = new Set<string>();
  for (const record of records(json)) {
    out.read += 1;
    if (!isObject(record)) {
      out.skipped.invalid += 1;
      continue;
    }
    const placeId = str(record.placeId, 300);
    if (placeId && !listingIds.has(placeId)) {
      out.skipped.no_listing += 1;
      continue;
    }
    const reviewId = str(record.reviewId, 300);
    if (reviewId && seen.has(`${placeId}:${reviewId}`)) {
      out.skipped.duplicate += 1;
      continue;
    }
    const text = typeof record.text === "string" && record.text.trim() ? record.text.trim().slice(0, 5000) : null;
    const parsed = scrapedReviewItemSchema.safeParse({
      place_id: placeId,
      provider_review_id: reviewId,
      rating: record.stars,
      text,
      author_label: str(record.name, 120),
      published_at: record.publishedAtDate,
    });
    if (!parsed.success) {
      out.skipped.invalid += 1;
      continue;
    }
    seen.add(`${parsed.data.place_id}:${parsed.data.provider_review_id}`);
    places.add(parsed.data.place_id);
    out.items.push(parsed.data);
  }
  out.businesses = places.size;
  return out;
}
