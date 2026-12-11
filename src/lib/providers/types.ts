import { z } from "zod";

/**
 * Provider-agnostic business data interface (spec §4).
 *
 * Every adapter, mock or real, implements BusinessDataProvider and returns
 * these normalised shapes. Wire shapes use snake_case because they are
 * passed unchanged to the database (private.ingest_business and
 * public.business_refresh_record), which re-validates them.
 *
 * Provider responses are untrusted input: handlers parse them with these
 * schemas before anything is stored, and text in them is data, never
 * instructions.
 */

export const CAPABILITIES = [
  "search_businesses",
  "get_business_details",
  "get_business_locations",
  "get_business_contacts",
  "get_business_reviews",
  "get_review_status",
  "get_business_rating",
  "get_review_count",
  "refresh_business",
  "get_provider_usage",
  "get_provider_health",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const DATA_USES = ["discovery", "display", "analysis", "monitoring", "outreach", "ml_training"] as const;
export type DataUse = (typeof DATA_USES)[number];

export const COMPLETENESS = ["complete", "partial"] as const;
export type Completeness = (typeof COMPLETENESS)[number];

const text = (max: number) => z.string().max(max);
const nullableText = (max: number) => text(max).nullish();

export const normalisedBusinessSchema = z.object({
  provider_business_id: z.string().min(1).max(300),
  name: z.string().min(1).max(200),
  street: nullableText(200),
  suburb: nullableText(120),
  state: nullableText(3),
  postcode: nullableText(4),
  phone: nullableText(40),
  website: nullableText(300),
  categories: z.array(text(80)).max(20).default([]),
  abn: nullableText(14),
  acn: nullableText(11),
  place_id: nullableText(300),
  rating: z.number().min(0).max(5).nullish(),
  review_count: z.number().int().min(0).nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  is_synthetic: z.boolean().default(false),
  completeness: z.enum(COMPLETENESS).default("complete"),
});
export type NormalisedBusiness = z.infer<typeof normalisedBusinessSchema>;

export const businessLocationSchema = z.object({
  provider_location_id: nullableText(200),
  street: nullableText(200),
  suburb: nullableText(120),
  state: nullableText(3),
  postcode: nullableText(4),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
});
export type BusinessLocation = z.infer<typeof businessLocationSchema>;

export const businessDetailsSchema = normalisedBusinessSchema.extend({
  legal_name: nullableText(300),
  locations: z.array(businessLocationSchema).max(50).default([]),
});
export type BusinessDetails = z.infer<typeof businessDetailsSchema>;

/**
 * Published business contact points. `consent` is always "unknown": a
 * publicly listed contact is not consent to be contacted (spec §15).
 */
export const businessContactSchema = z.object({
  kind: z.enum(["phone", "email", "website", "contact_form"]),
  value: z.string().min(1).max(300),
  source: z.literal("published_listing"),
  consent: z.literal("unknown"),
});
export type BusinessContact = z.infer<typeof businessContactSchema>;

export const providerReviewSchema = z.object({
  provider_review_id: z.string().min(1).max(300),
  rating: z.number().int().min(1).max(5),
  text: z.string().max(5000).nullable(),
  published_at: z.string(),
  author_label: z.string().max(120),
  is_synthetic: z.boolean(),
});
export type ProviderReview = z.infer<typeof providerReviewSchema>;

/**
 * What the provider reported about one review. Deliberately has no
 * "removed": a review the provider did not return may be hidden, filtered
 * or temporarily missing (spec §11). Removal is decided elsewhere, over
 * repeated observations, never from one response.
 */
export const REVIEW_OBSERVATIONS = ["returned", "not_returned", "unknown"] as const;
export const reviewStatusSchema = z.object({
  provider_review_id: z.string().min(1).max(300),
  observation: z.enum(REVIEW_OBSERVATIONS),
  observed_at: z.string(),
});
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

export const providerHealthSchema = z.object({
  status: z.enum(["up", "degraded", "down"]),
  latency_ms: z.number().int().nonnegative().nullable(),
  detail: z.string().max(300).nullable(),
});
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

export const providerUsageSchema = z.object({
  quota_remaining: z.number().int().nonnegative().nullable(),
  quota_resets_at: z.string().nullable(),
});
export type ProviderUsage = z.infer<typeof providerUsageSchema>;

export interface Page<T> {
  items: T[];
  /** Opaque checkpoint for the next page, or null when exhausted. */
  next_page_token: string | null;
  completeness: Completeness;
}

export const searchPageSchema = z.object({
  items: z.array(normalisedBusinessSchema).max(100),
  next_page_token: z.string().min(1).max(2000).nullable(),
  completeness: z.enum(COMPLETENESS),
});

/** A page of reviews. "partial" means the provider returns a sample, not every review. */
export const reviewPageSchema = z.object({
  items: z.array(providerReviewSchema).max(100),
  next_page_token: z.string().min(1).max(2000).nullable(),
  completeness: z.enum(COMPLETENESS),
});

/** A provider answer: data, a definite "no such record", or (async APIs) not ready yet. */
export type ProviderResponse<T> =
  | { kind: "ok"; data: T; latencyMs: number }
  | { kind: "not_found"; latencyMs: number }
  | { kind: "pending"; latencyMs: number; retryAfterSeconds: number };

export interface CallContext {
  signal: AbortSignal;
  /** Job attempt number (mock failure injection is deterministic per attempt). */
  attempt: number;
}

export interface SearchQuery {
  state: string;
  industry_key: string;
  criteria: Record<string, unknown>;
  page_size: number;
  page_token: string | null;
}

export interface BusinessDataProvider {
  readonly key: string;
  readonly isSynthetic: boolean;
  searchBusinesses(query: SearchQuery, ctx: CallContext): Promise<ProviderResponse<Page<NormalisedBusiness>>>;
  getBusinessDetails(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>>;
  getBusinessLocations(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessLocation[]>>;
  getBusinessContacts(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessContact[]>>;
  getBusinessReviews(
    providerBusinessId: string,
    pageToken: string | null,
    ctx: CallContext,
  ): Promise<ProviderResponse<Page<ProviderReview>>>;
  getReviewStatus(
    providerBusinessId: string,
    providerReviewId: string,
    ctx: CallContext,
  ): Promise<ProviderResponse<ReviewStatus>>;
  getBusinessRating(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<{ rating: number | null }>>;
  getReviewCount(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<{ review_count: number }>>;
  refreshBusiness(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>>;
  getProviderUsage(ctx: CallContext): Promise<ProviderResponse<ProviderUsage>>;
  getProviderHealth(ctx: CallContext): Promise<ProviderResponse<ProviderHealth>>;
}

/** Runtime view of a provider configuration, as returned by provider_call_begin (no secrets). */
export const providerRuntimeSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(["mock", "http"]),
  timeout_ms: z.number().int().positive(),
  mock_settings: z.record(z.string(), z.unknown()).default({}),
  is_synthetic: z.boolean(),
  store_place_ids: z.boolean(),
});
export type ProviderRuntime = z.infer<typeof providerRuntimeSchema>;
