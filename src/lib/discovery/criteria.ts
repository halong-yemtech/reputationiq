import { z } from "zod";
import { INDUSTRY_KEYS, STATE_CODES } from "./reference";

/**
 * Discovery campaign criteria. Mirrors private.validate_discovery_criteria()
 * (the database re-validates; this drives the form and the mock provider).
 */
export const MAX_SEGMENTS = 60;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const discoveryCriteriaSchema = z
  .strictObject({
    country: z.literal("AU").optional(),
    states: z.array(z.enum(STATE_CODES as [string, ...string[]])).min(1, "Choose at least one state or territory.").max(8),
    industry_keys: z
      .array(z.enum(INDUSTRY_KEYS as [string, ...string[]]))
      .min(1, "Choose at least one industry.")
      .max(20),
    city: optionalText(80),
    suburb: optionalText(80),
    postcodes: z.array(z.string().regex(/^\d{4}$/, "Postcodes are four digits.")).max(50).optional(),
    categories: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    keyword: optionalText(80),
    geo: z
      .strictObject({
        latitude: z.number().min(-44).max(-9),
        longitude: z.number().min(112).max(154),
        radius_km: z.number().min(1).max(500),
      })
      .optional(),
    min_rating: z.number().min(1).max(5).optional(),
    max_rating: z.number().min(1).max(5).optional(),
    min_reviews: z.number().int().min(0).max(1_000_000).optional(),
    max_reviews: z.number().int().min(0).max(1_000_000).optional(),
  })
  .superRefine((c, ctx) => {
    const segments = new Set(c.states).size * new Set(c.industry_keys).size;
    if (segments > MAX_SEGMENTS) {
      ctx.addIssue({
        code: "custom",
        path: ["industry_keys"],
        message: `A campaign can cover at most ${MAX_SEGMENTS} state and industry segments (this one has ${segments}).`,
      });
    }
    if ((c.city || c.suburb) && c.states.length > 1) {
      ctx.addIssue({ code: "custom", path: ["states"], message: "Choose a single state when targeting a city or suburb." });
    }
    if (c.min_rating !== undefined && c.max_rating !== undefined && c.min_rating > c.max_rating) {
      ctx.addIssue({ code: "custom", path: ["min_rating"], message: "The minimum rating cannot be above the maximum." });
    }
    if (c.min_reviews !== undefined && c.max_reviews !== undefined && c.min_reviews > c.max_reviews) {
      ctx.addIssue({
        code: "custom",
        path: ["min_reviews"],
        message: "The minimum review count cannot be above the maximum.",
      });
    }
  });

export type DiscoveryCriteria = z.infer<typeof discoveryCriteriaSchema>;

export function segmentCount(criteria: Pick<DiscoveryCriteria, "states" | "industry_keys">): number {
  return new Set(criteria.states).size * new Set(criteria.industry_keys).size;
}

/** Plain-language summary for lists: "NSW, VIC · Plumbing +2 · rating ≤ 3.5". */
export function describeCriteria(c: DiscoveryCriteria, industryLabel: (key: string) => string): string {
  const parts: string[] = [c.states.join(", ")];
  const [first, ...rest] = c.industry_keys;
  if (first) parts.push(rest.length > 0 ? `${industryLabel(first)} +${rest.length}` : industryLabel(first));
  if (c.suburb) parts.push(c.suburb);
  else if (c.city) parts.push(c.city);
  if (c.postcodes?.length) parts.push(`${c.postcodes.length} postcode${c.postcodes.length === 1 ? "" : "s"}`);
  if (c.keyword) parts.push(`“${c.keyword}”`);
  if (c.min_rating !== undefined) parts.push(`rating ≥ ${c.min_rating}`);
  if (c.max_rating !== undefined) parts.push(`rating ≤ ${c.max_rating}`);
  if (c.min_reviews !== undefined) parts.push(`≥ ${c.min_reviews} reviews`);
  if (c.max_reviews !== undefined) parts.push(`≤ ${c.max_reviews} reviews`);
  if (c.geo) parts.push(`${c.geo.radius_km} km radius`);
  return parts.join(" · ");
}
