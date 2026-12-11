import { INDUSTRY_KEYS, type IndustryKey, type StateCode } from "@/lib/discovery/reference";
import { normaliseBusinessName } from "@/lib/identity/matching";
import { FICTITIOUS_PHONE_RANGES, SUBURBS, type Suburb } from "./geography";
import { hashString, intBetween, pick, rngFor } from "./prng";

/**
 * The synthetic "world" every mock provider observes: the same seed yields
 * the same businesses, so two providers can report the same business under
 * different listing ids (which is what cross-provider deduplication is for).
 *
 * Everything is fictitious: names are composed from word lists, phone
 * numbers come from ACMA's fictitious ranges, websites use the reserved
 * .example TLD, and ABNs/ACNs are random but checksum-valid. Every record
 * is flagged synthetic.
 */
export interface WorldBusiness {
  index: number;
  state: StateCode;
  industry_key: IndustryKey;
  name: string;
  legal_name: string | null;
  suburb: Suburb;
  street: string;
  phone_digits: string | null; // national format digits, e.g. "0255501234"
  domain: string | null;
  categories: string[];
  abn: string | null;
  acn: string | null;
  place_id: string;
  rating: number | null;
  review_count: number;
  latitude: number;
  longitude: number;
  second_location: { street: string; suburb: Suburb } | null;
}

const SURNAMES = [
  "Smith", "Nguyen", "Williams", "Brown", "Wilson", "Taylor", "Johnson", "White", "Martin", "Anderson",
  "Thompson", "Walker", "Harris", "Lee", "Ryan", "Robinson", "Kelly", "King", "Davis", "Wright",
  "Patel", "Singh", "Chen", "Wang", "Kaur", "Murphy", "O'Brien", "Campbell", "Mitchell", "Tran",
] as const;

const ADJECTIVES = [
  "Blue", "Golden", "Coastal", "Southern", "Harbour", "Summit", "Bright", "Precision", "Trusted", "Premier",
  "Local", "Urban", "Red Gum", "Wattle", "Banksia", "Riverside", "Bayside", "Northside", "Hillside", "Ironbark",
] as const;

const STREET_NAMES = [
  "High", "Main", "King", "Queen", "George", "Victoria", "Elizabeth", "Station", "Church", "Railway",
  "Pacific", "Ocean", "Bridge", "Park", "Market", "Albert", "William", "Hunter", "Beach", "Wattle",
] as const;
const STREET_TYPES = ["Street", "Road", "Avenue", "Parade", "Highway", "Lane", "Drive", "Terrace"] as const;

const INDUSTRY_WORDS: Record<IndustryKey, { nouns: readonly string[]; categories: readonly string[] }> = {
  automotive: {
    nouns: ["Auto Repairs", "Mechanical", "Smash Repairs", "Tyres", "Car Care", "Automotive"],
    categories: ["Mechanic", "Smash repairer", "Tyre shop", "Car detailing"],
  },
  restaurants: {
    nouns: ["Kitchen", "Bistro", "Grill", "Dining", "Thai", "Pizzeria", "Dumpling House"],
    categories: ["Restaurant", "Takeaway", "Thai restaurant", "Italian restaurant"],
  },
  cafes: { nouns: ["Cafe", "Espresso", "Bakery", "Coffee Co", "Roasters"], categories: ["Cafe", "Bakery", "Coffee shop"] },
  accommodation: {
    nouns: ["Motel", "Motor Inn", "Holiday Park", "Guest House", "Hotel"],
    categories: ["Motel", "Hotel", "Caravan park", "Bed and breakfast"],
  },
  real_estate: {
    nouns: ["Real Estate", "Property", "Realty", "Property Group"],
    categories: ["Real estate agency", "Property management"],
  },
  electrical: {
    nouns: ["Electrical", "Electrics", "Solar & Electrical", "Sparkies"],
    categories: ["Electrician", "Solar installer", "Data cabling"],
  },
  plumbing: {
    nouns: ["Plumbing", "Plumbing & Gas", "Drains", "Plumbers"],
    categories: ["Plumber", "Gasfitter", "Drainer"],
  },
  building: {
    nouns: ["Builders", "Constructions", "Renovations", "Carpentry", "Homes"],
    categories: ["Builder", "Renovator", "Carpenter"],
  },
  cleaning: {
    nouns: ["Cleaning", "Cleaning Services", "Carpet Care", "Window Cleaning"],
    categories: ["House cleaning", "Commercial cleaning", "Carpet cleaning"],
  },
  dental: {
    nouns: ["Dental", "Dental Care", "Smiles", "Family Dental", "Orthodontics"],
    categories: ["Dentist", "Orthodontist", "Dental clinic"],
  },
  medical: {
    nouns: ["Medical Centre", "Family Practice", "Health Clinic", "GP Clinic"],
    categories: ["General practitioner", "Medical centre", "Skin clinic"],
  },
  allied_health: {
    nouns: ["Physiotherapy", "Chiropractic", "Podiatry", "Psychology", "Physio"],
    categories: ["Physiotherapist", "Chiropractor", "Podiatrist", "Psychologist"],
  },
  beauty: {
    nouns: ["Hair", "Barbers", "Beauty", "Nails", "Hair Studio", "Skin & Beauty"],
    categories: ["Hair salon", "Barber", "Beauty salon", "Nail salon"],
  },
  fitness: {
    nouns: ["Fitness", "Gym", "Pilates", "Yoga", "Strength"],
    categories: ["Gym", "Personal trainer", "Pilates studio", "Yoga studio"],
  },
  legal: {
    nouns: ["Lawyers", "Legal", "Conveyancing", "Law"],
    categories: ["Law firm", "Conveyancer", "Migration agent", "Family lawyer"],
  },
  accounting: {
    nouns: ["Accountants", "Accounting", "Tax", "Bookkeeping", "Advisory"],
    categories: ["Accountant", "Bookkeeper", "Tax agent"],
  },
  veterinary: {
    nouns: ["Vet", "Veterinary Clinic", "Animal Hospital", "Pet Grooming"],
    categories: ["Veterinarian", "Pet groomer", "Animal hospital"],
  },
  retail: {
    nouns: ["Store", "Supplies", "Outlet", "Emporium", "Boutique"],
    categories: ["Clothing store", "Hardware store", "Gift shop", "Bike shop"],
  },
  removalists: {
    nouns: ["Removals", "Removalists", "Movers", "Storage"],
    categories: ["Removalist", "Storage facility", "Courier"],
  },
  landscaping: {
    nouns: ["Landscaping", "Gardens", "Tree Services", "Pools", "Lawn Care"],
    categories: ["Landscaper", "Gardener", "Arborist", "Pool service"],
  },
};

const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;

function digits(rng: () => number, count: number): string {
  let out = "";
  for (let i = 0; i < count; i += 1) out += String(Math.floor(rng() * 10));
  return out;
}

/** A checksum-valid ACN from 8 random digits. */
export function syntheticAcn(rng: () => number): string {
  const body = digits(rng, 8);
  let sum = 0;
  for (let i = 0; i < 8; i += 1) sum += Number(body[i]) * (8 - i);
  return body + String((10 - (sum % 10)) % 10);
}

/** A checksum-valid ABN whose last nine digits are `tail` (companies use their ACN). */
export function syntheticAbn(tail: string): string {
  let tailSum = 0;
  for (let i = 0; i < 9; i += 1) tailSum += Number(tail[i]) * ABN_WEIGHTS[i + 2]!;
  // Prefix p (10..98) contributes p - 10 to the weighted sum.
  const prefix = 10 + ((((-tailSum) % 89) + 89) % 89);
  return String(prefix) + tail;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
}

function phoneDigits(state: StateCode, industryIndex: number, index: number): string {
  const r = FICTITIOUS_PHONE_RANGES[state];
  const slot = r.offset + industryIndex * r.size + (index % r.size);
  return `0${r.area}${r.prefix}${String(slot).padStart(4, "0")}`;
}

function street(rng: () => number): string {
  const unit = rng() < 0.2 ? `Shop ${intBetween(rng, 1, 12)}/` : "";
  return `${unit}${intBetween(rng, 1, 400)} ${pick(rng, STREET_NAMES)} ${pick(rng, STREET_TYPES)}`;
}

function rating(rng: () => number): number | null {
  const r = rng();
  if (r < 0.05) return null;
  if (r < 0.2) return Math.round((1.5 + rng() * 1.9) * 10) / 10; // 1.5–3.4: likely prospects
  if (r < 0.9) return Math.round((3.5 + rng() * 1.2) * 10) / 10;
  return Math.round((4.8 + rng() * 0.2) * 10) / 10;
}

const cache = new Map<string, WorldBusiness[]>();

/** The businesses of one state × industry segment for a seed (memoised, bounded). */
export function segmentBusinesses(seed: number, state: StateCode, industry: IndustryKey, count: number): WorldBusiness[] {
  const cacheKey = `${seed}|${state}|${industry}|${count}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;
  const words = INDUSTRY_WORDS[industry];
  const industryIndex = INDUSTRY_KEYS.indexOf(industry);
  const suburbs = SUBURBS[state];
  const out: WorldBusiness[] = [];
  // Distinct businesses never share a name within a postcode, or a website:
  // otherwise deduplication would (correctly) merge what the generator meant
  // as two businesses.
  const namesInPostcode = new Set<string>();
  const domains = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const rng = rngFor("world", seed, state, industry, index);
    const suburb = pick(rng, suburbs);
    let name = "";
    let suburbInName = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const noun = pick(rng, words.nouns);
      const pattern = rng();
      suburbInName = false;
      if (pattern < 0.35) name = `${pick(rng, SURNAMES)} ${noun}`;
      else if (pattern < 0.6) {
        name = `${suburb.suburb} ${noun}`;
        suburbInName = true;
      } else if (pattern < 0.85) name = `${pick(rng, ADJECTIVES)} ${noun}`;
      else if (pattern < 0.93) name = `${pick(rng, SURNAMES)} & Sons ${noun}`;
      else name = `The ${pick(rng, ADJECTIVES)} ${noun}`;
      if (attempt === 5) name = `${name} ${index + 1}`;
      if (!namesInPostcode.has(`${normaliseBusinessName(name)}|${suburb.postcode}`)) break;
    }
    namesInPostcode.add(`${normaliseBusinessName(name)}|${suburb.postcode}`);

    const isCompany = rng() < 0.55;
    const acn = isCompany ? syntheticAcn(rng) : null;
    const hasAbn = isCompany || rng() < 0.7;
    const abn = hasAbn ? syntheticAbn(acn ?? digits(rng, 9)) : null;
    const hasWebsite = rng() < 0.85;
    const hasPhone = rng() < 0.95;
    const r = rating(rng);
    const reviews = r === null ? 0 : 3 + Math.floor(rng() ** 2 * 640);
    const categoryCount = rng() < 0.4 ? 2 : 1;
    const categories = [...new Set(Array.from({ length: categoryCount }, () => pick(rng, words.categories)))];
    let domain: string | null = null;
    if (hasWebsite) {
      domain = `${slug(name)}${suburbInName ? "" : `-${slug(suburb.suburb)}`}.example`;
      if (domains.has(domain)) domain = domain.replace(/\.example$/, `-${index + 1}.example`);
      domains.add(domain);
    }
    out.push({
      index,
      state,
      industry_key: industry,
      name,
      legal_name: isCompany ? `${name} Pty Ltd` : null,
      suburb,
      street: street(rng),
      phone_digits: hasPhone ? phoneDigits(state, industryIndex, index) : null,
      domain,
      categories,
      abn,
      acn,
      place_id: `syn_place_${hashString(`${seed}|${state}|${industry}|${index}`).toString(36)}`,
      rating: r,
      review_count: reviews,
      latitude: Math.round((suburb.latitude + (rng() - 0.5) * 0.04) * 1e6) / 1e6,
      longitude: Math.round((suburb.longitude + (rng() - 0.5) * 0.04) * 1e6) / 1e6,
      second_location: rng() < 0.12 ? { street: street(rng), suburb: pick(rng, suburbs) } : null,
    });
  }
  if (cache.size > 200) cache.clear();
  cache.set(cacheKey, out);
  return out;
}

/** Formats national digits "0255501234" in one of the ways listings write numbers. */
export function formatPhone(nationalDigits: string, style: number): string {
  const area = nationalDigits.slice(0, 2);
  const a = nationalDigits.slice(2, 6);
  const b = nationalDigits.slice(6);
  switch (style % 3) {
    case 0:
      return `(${area}) ${a} ${b}`;
    case 1:
      return `${area} ${a} ${b}`;
    default:
      return `+61 ${area.slice(1)} ${a} ${b}`;
  }
}
