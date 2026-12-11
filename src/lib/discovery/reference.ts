/**
 * Discovery reference data. Mirrors public.au_states and public.industries
 * (tests/db/parity.test.ts keeps them identical).
 */
export const AU_STATES = [
  { code: "NSW", name: "New South Wales", capital: "Sydney" },
  { code: "VIC", name: "Victoria", capital: "Melbourne" },
  { code: "QLD", name: "Queensland", capital: "Brisbane" },
  { code: "WA", name: "Western Australia", capital: "Perth" },
  { code: "SA", name: "South Australia", capital: "Adelaide" },
  { code: "TAS", name: "Tasmania", capital: "Hobart" },
  { code: "ACT", name: "Australian Capital Territory", capital: "Canberra" },
  { code: "NT", name: "Northern Territory", capital: "Darwin" },
] as const;

export type StateCode = (typeof AU_STATES)[number]["code"];
export const STATE_CODES = AU_STATES.map((s) => s.code) as StateCode[];

export const INDUSTRIES = [
  { key: "automotive", name: "Automotive", description: "Mechanics, smash repairs, tyres, dealers and detailing." },
  { key: "restaurants", name: "Restaurants", description: "Restaurants, takeaway and dining." },
  { key: "cafes", name: "Cafes", description: "Cafes, bakeries and coffee shops." },
  { key: "accommodation", name: "Accommodation", description: "Hotels, motels, B&Bs and holiday parks." },
  { key: "real_estate", name: "Real estate", description: "Sales and property management agencies." },
  { key: "electrical", name: "Electrical contractors", description: "Electricians, solar and data cabling." },
  { key: "plumbing", name: "Plumbing", description: "Plumbers, gasfitters and drainers." },
  { key: "building", name: "Building and construction", description: "Builders, renovators and carpenters." },
  { key: "cleaning", name: "Cleaning", description: "Domestic and commercial cleaning." },
  { key: "dental", name: "Dental", description: "Dentists, orthodontists and dental clinics." },
  { key: "medical", name: "Medical", description: "General practices and specialist clinics." },
  {
    key: "allied_health",
    name: "Allied health",
    description: "Physiotherapy, chiropractic, podiatry and psychology.",
  },
  { key: "beauty", name: "Hair and beauty", description: "Hair salons, barbers, beauty and nail salons." },
  { key: "fitness", name: "Fitness", description: "Gyms, personal trainers, yoga and pilates studios." },
  { key: "legal", name: "Legal", description: "Law firms, conveyancers and migration agents." },
  { key: "accounting", name: "Accounting", description: "Accountants, bookkeepers and tax agents." },
  { key: "veterinary", name: "Veterinary", description: "Vets, groomers and pet care." },
  { key: "retail", name: "Retail", description: "Shops and specialist retailers." },
  { key: "removalists", name: "Removalists", description: "Removals, storage and courier services." },
  { key: "landscaping", name: "Landscaping", description: "Landscapers, gardeners, arborists and pool services." },
] as const;

export type IndustryKey = (typeof INDUSTRIES)[number]["key"];
export const INDUSTRY_KEYS = INDUSTRIES.map((i) => i.key) as IndustryKey[];

const STATE_NAMES = new Map<string, string>(AU_STATES.map((s) => [s.code, s.name]));
const INDUSTRY_NAMES = new Map<string, string>(INDUSTRIES.map((i) => [i.key, i.name]));

export function stateName(code: string | null | undefined): string {
  return (code && STATE_NAMES.get(code)) || code || "Unknown";
}

export function industryName(key: string | null | undefined): string {
  return (key && INDUSTRY_NAMES.get(key)) || key || "Unassigned";
}

export function isStateCode(value: string): value is StateCode {
  return STATE_NAMES.has(value);
}

export function isIndustryKey(value: string): value is IndustryKey {
  return INDUSTRY_NAMES.has(value);
}
