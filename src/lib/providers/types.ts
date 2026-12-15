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
  "find_place_ids",
  "check_place_match",
  "get_live_listing",
  "count_places",
  "sweep_place_ids",
  "find_rated_places",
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

/**
 * Google place IDs (and the equivalent IDs of a test provider). The one
 * Google value that may be stored indefinitely.
 */
export const placeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,300}$/);

/** What a business is looked up by: its own record, never provider data. */
export interface PlaceQuery {
  name: string;
  street: string | null;
  suburb: string | null;
  state: string | null;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** find_place_ids: candidates in the provider's relevance order (IDs only). */
export const placeCandidatesSchema = z.object({ place_ids: z.array(placeIdSchema).max(20) });
export type PlaceCandidates = z.infer<typeof placeCandidatesSchema>;

/**
 * check_place_match: a verdict on one candidate and our own yes/no checks.
 * Adapters compare the provider's address with the query in memory and
 * return only this, so the provider's address never reaches the database.
 */
export const placeMatchSchema = z.object({
  verdict: z.enum(["match", "mismatch", "unsure"]),
  same_postcode: z.boolean().nullable(),
  same_street_number: z.boolean().nullable(),
  same_street: z.boolean().nullable(),
  distance_band: z.enum(["under_100m", "under_500m", "over_500m"]).nullable(),
});
export type PlaceMatch = z.infer<typeof placeMatchSchema>;

/** One review as the listing shows it, with the author attribution the provider requires. */
export const liveReviewSchema = z.object({
  author_name: z.string().max(200),
  author_url: z.url().max(500).nullable(),
  rating: z.number().int().min(1).max(5),
  text: z.string().max(10000).nullable(),
  relative_time: z.string().max(80).nullable(),
  published_at: z.string().max(40).nullable(),
});
export type LiveReview = z.infer<typeof liveReviewSchema>;

/**
 * get_live_listing: shown to staff when they ask, with attribution, and
 * never stored (Google allows at most five reviews, by relevance).
 */
export const liveListingSchema = z.object({
  place_id: placeIdSchema,
  name: z.string().max(300).nullable(),
  rating: z.number().min(1).max(5).nullable(),
  review_count: z.number().int().min(0).nullable(),
  maps_url: z.url().max(500).nullable(),
  reviews: z.array(liveReviewSchema).max(5),
  /** Provider-required attribution lines, shown with the listing. */
  attributions: z.array(z.object({ text: z.string().max(200), url: z.url().max(500).nullable() })).max(10),
  is_synthetic: z.boolean(),
});
export type LiveListing = z.infer<typeof liveListingSchema>;

/** count_places: listings in an area of one industry and rating band. */
export interface AreaCountQuery {
  area: { key: string; latitude: number; longitude: number; radius_m: number; population_estimate: number | null };
  industry_key: string;
  /** Inclusive rating bounds of the band. */
  min_rating: number;
  max_rating: number;
  /** Live providers: the provider's place types for the industry (from the capability's request parameters). */
  included_types: string[];
}

export const placeCountSchema = z.object({ count: z.number().int().min(0).max(2_147_483_647) });
export type PlaceCount = z.infer<typeof placeCountSchema>;

/** A latitude/longitude box (south-west to north-east corner), as Google's rectangle restriction takes it. */
export interface GeoRect {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** The area a sweep belongs to (mock providers place their synthetic world in it). */
export type SweepArea = AreaCountQuery["area"];

/** One page of an ID-only search for an industry inside a box (the place-ID sweep). */
export interface PlaceSweepQuery {
  area: SweepArea;
  rect: GeoRect;
  industry_key: string;
  /** Search text for the industry, e.g. "dentist". */
  text_query: string;
  /** Live providers: one place type that results must have, or null. */
  included_type: string | null;
  /** Opaque token from the previous page; null for the first page. */
  page_token: string | null;
}

export const placeIdPageSchema = z.object({
  place_ids: z.array(placeIdSchema).max(20),
  next_page_token: z.string().min(1).max(4000).nullable(),
});
export type PlaceIdPage = z.infer<typeof placeIdPageSchema>;

/** Places of an industry inside a box whose rating is within bounds (the low-rated finder). */
export interface RatedRectQuery {
  area: SweepArea;
  rect: GeoRect;
  industry_key: string;
  min_rating: number;
  max_rating: number;
  /** Live providers: the provider's place types for the industry. */
  included_types: string[];
}

/** Google returns place IDs only when 100 or fewer places match. */
export const RATED_PLACES_LIST_MAX = 100;
export const ratedPlaceListSchema = z.object({ place_ids: z.array(placeIdSchema).max(RATED_PLACES_LIST_MAX) });
export type RatedPlaceList = z.infer<typeof ratedPlaceListSchema>;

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
  findPlaceIds(query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCandidates>>;
  checkPlaceMatch(placeId: string, query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceMatch>>;
  getLiveListing(placeId: string, ctx: CallContext): Promise<ProviderResponse<LiveListing>>;
  countPlaces(query: AreaCountQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>>;
  sweepPlaceIds(query: PlaceSweepQuery, ctx: CallContext): Promise<ProviderResponse<PlaceIdPage>>;
  countPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>>;
  listPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<RatedPlaceList>>;
}

/**
 * Provider configuration kinds. "file" records where imported data came from
 * (the Google Maps scrape): it is never called, so the runtime below does not
 * accept it and a call to one fails before any adapter is chosen.
 */
export const PROVIDER_KINDS = ["mock", "http", "file"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
export const PROVIDER_KIND_LABELS: Record<ProviderKind, string> = { mock: "Simulated", http: "HTTP", file: "File import" };

/** Runtime view of a provider configuration, as returned by provider_call_begin (no secrets). */
export const providerRuntimeSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(["mock", "http"]),
  timeout_ms: z.number().int().positive(),
  base_url: z.string().nullish(),
  auth_type: z.string().nullish(),
  auth_param_name: z.string().nullish(),
  mock_settings: z.record(z.string(), z.unknown()).default({}),
  is_synthetic: z.boolean(),
  store_place_ids: z.boolean(),
});
export type ProviderRuntime = z.infer<typeof providerRuntimeSchema>;
