import "server-only";
import { z } from "zod";
import { comparePlace } from "@/lib/places/match";
import { ProviderError } from "@/lib/providers/errors";
import type { LiveAdapterContext } from "@/lib/providers/registry";
import {
  RATED_PLACES_LIST_MAX,
  type AreaCountQuery,
  type BusinessDataProvider,
  type CallContext,
  type GeoRect,
  type LiveListing,
  type PlaceCandidates,
  type PlaceCount,
  type PlaceIdPage,
  type PlaceMatch,
  type PlaceQuery,
  type PlaceSweepQuery,
  type ProviderResponse,
  type RatedPlaceList,
  type RatedRectQuery,
} from "@/lib/providers/types";
import { SafeFetchError, safeFetchJson } from "@/server/http/safe-fetch";

/**
 * Google Maps Platform adapters. Built and registered, but they only run when
 * an organisation is live, LIVE_SIDE_EFFECTS_ENABLED is true, and an owner
 * has approved the destination host and an HTTP provider configuration with
 * its key (docs/PROVIDER_INTERFACE.md §8). In simulation the mock answers.
 *
 *   places.googleapis.com       Places API (New): IDs-only text search (for a
 *                               business, or a paged sweep of a box), an
 *                               address check (Essentials fields) and the live
 *                               listing (rating, count, up to 5 reviews)
 *   areainsights.googleapis.com Places Aggregate API: INSIGHT_COUNT, and
 *                               INSIGHT_PLACES (place IDs, only when 100 or
 *                               fewer places match)
 *
 * Field masks are fixed here, so a call can never be billed at a higher SKU
 * than intended. Responses are untrusted: parsed with Zod; anything else is
 * invalid_response.
 */

const NOT_SUPPORTED = (what: string) => new ProviderError("not_supported", `This Google adapter does not support ${what}.`);

interface Call {
  method: "GET" | "POST";
  path: string;
  fieldMask?: string;
  body?: unknown;
}

async function googleCall(ctx: LiveAdapterContext, call: Call, callCtx: CallContext): Promise<{ status: number; body: unknown; latencyMs: number }> {
  const credential = await ctx.credential();
  if (credential.auth_type !== "api_key_header") {
    throw new ProviderError("unauthorised", "Google adapters authenticate with an API key header (X-Goog-Api-Key).");
  }
  const headers: Record<string, string> = { [credential.auth_param_name ?? "X-Goog-Api-Key"]: credential.secret };
  if (call.fieldMask) headers["X-Goog-FieldMask"] = call.fieldMask;
  try {
    const res = await safeFetchJson(`https://${ctx.host}${call.path}`, {
      allowedHosts: [ctx.host],
      method: call.method,
      headers,
      body: call.body,
      timeoutMs: ctx.runtime.timeout_ms,
      signal: callCtx.signal,
      maxBytes: 1024 * 1024,
    });
    if (res.status === 429) throw new ProviderError("rate_limited", "Google rate limit (HTTP 429).", { httpStatus: 429, latencyMs: res.latencyMs, retryAfterSeconds: 60 });
    if (res.status === 401 || res.status === 403) throw new ProviderError("unauthorised", `Google refused the key (HTTP ${res.status}).`, { httpStatus: res.status, latencyMs: res.latencyMs });
    if (res.status === 400) throw new ProviderError("invalid_request", "Google rejected the request (HTTP 400).", { httpStatus: 400, latencyMs: res.latencyMs });
    if (res.status >= 500) throw new ProviderError("unavailable", `Google is unavailable (HTTP ${res.status}).`, { httpStatus: res.status, latencyMs: res.latencyMs });
    return { status: res.status, body: res.body, latencyMs: res.latencyMs };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (error instanceof SafeFetchError) {
      throw new ProviderError(error.kind === "timeout" ? "timeout" : "unavailable", error.message);
    }
    throw error;
  }
}

function invalid(latencyMs: number, detail: string): never {
  throw new ProviderError("invalid_response", `Google's answer did not have the expected shape: ${detail}.`, { latencyMs });
}

const searchSchema = z.object({ places: z.array(z.object({ id: z.string() })).default([]) });

const addressSchema = z.object({
  addressComponents: z.array(z.object({ longText: z.string().optional(), shortText: z.string().optional(), types: z.array(z.string()) })).default([]),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
});

const listingSchema = z.object({
  id: z.string(),
  displayName: z.object({ text: z.string() }).optional(),
  rating: z.number().optional(),
  userRatingCount: z.number().int().optional(),
  googleMapsUri: z.string().optional(),
  reviews: z
    .array(
      z.object({
        rating: z.number().int().min(1).max(5),
        text: z.object({ text: z.string() }).optional(),
        relativePublishTimeDescription: z.string().optional(),
        publishTime: z.string().optional(),
        authorAttribution: z.object({ displayName: z.string().optional(), uri: z.string().optional() }).optional(),
      }),
    )
    .default([]),
});

const countSchema = z.object({ count: z.union([z.string().regex(/^\d{1,10}$/), z.number().int().min(0)]).optional() });

const sweepSchema = z.object({
  places: z.array(z.object({ id: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});

const placesInsightSchema = z.object({
  placeInsights: z.array(z.object({ place: z.string() })).default([]),
  count: z.union([z.string().regex(/^\d{1,10}$/), z.number().int().min(0)]).optional(),
});

/** Google's custom-area polygon for a box: counter-clockwise, closed (first point repeated). */
function rectPolygon(r: GeoRect) {
  return [
    { latitude: r.south, longitude: r.west },
    { latitude: r.south, longitude: r.east },
    { latitude: r.north, longitude: r.east },
    { latitude: r.north, longitude: r.west },
    { latitude: r.south, longitude: r.west },
  ];
}

function ratedFilter(query: RatedRectQuery) {
  if (query.included_types.length === 0) throw new ProviderError("invalid_request", `No place types are configured for ${query.industry_key}.`);
  return {
    locationFilter: { customArea: { polygon: { coordinates: rectPolygon(query.rect) } } },
    typeFilter: { includedTypes: query.included_types },
    operatingStatus: ["OPERATING_STATUS_OPERATIONAL"],
    ratingFilter: { minRating: query.min_rating, maxRating: query.max_rating },
  };
}

const httpsUrl = (value: string | undefined) => (value && /^https:\/\//.test(value) && value.length <= 500 ? value : null);

class GooglePlacesAdapter implements BusinessDataProvider {
  readonly isSynthetic = false;
  constructor(private readonly ctx: LiveAdapterContext) {}
  get key() {
    return this.ctx.runtime.key;
  }

  async findPlaceIds(query: PlaceQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceCandidates>> {
    const textQuery = [query.name, query.street, query.suburb, query.state, query.postcode].filter(Boolean).join(", ");
    const body: Record<string, unknown> = { textQuery, regionCode: "AU", pageSize: 5 };
    if (query.latitude !== null && query.longitude !== null) {
      body.locationBias = { circle: { center: { latitude: query.latitude, longitude: query.longitude }, radius: 2000 } };
    }
    // places.id only: the "Text Search Essentials (IDs Only)" SKU.
    const res = await googleCall(this.ctx, { method: "POST", path: "/v1/places:searchText", fieldMask: "places.id", body }, callCtx);
    const parsed = searchSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "search results");
    return { kind: "ok", latencyMs: res.latencyMs, data: { place_ids: parsed.data.places.map((p) => p.id).slice(0, 5) } };
  }

  async checkPlaceMatch(placeId: string, query: PlaceQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceMatch>> {
    // Essentials fields only; compared here and discarded.
    const res = await googleCall(
      this.ctx,
      { method: "GET", path: `/v1/places/${encodeURIComponent(placeId)}`, fieldMask: "addressComponents,location" },
      callCtx,
    );
    if (res.status === 404) return { kind: "not_found", latencyMs: res.latencyMs };
    const parsed = addressSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "place address");
    const part = (type: string) => parsed.data.addressComponents.find((c) => c.types.includes(type));
    const match = comparePlace(query, {
      postcode: part("postal_code")?.longText ?? null,
      street_number: part("street_number")?.longText ?? null,
      route: part("route")?.longText ?? null,
      latitude: parsed.data.location?.latitude ?? null,
      longitude: parsed.data.location?.longitude ?? null,
    });
    return { kind: "ok", latencyMs: res.latencyMs, data: match };
  }

  async getLiveListing(placeId: string, callCtx: CallContext): Promise<ProviderResponse<LiveListing>> {
    const res = await googleCall(
      this.ctx,
      {
        method: "GET",
        path: `/v1/places/${encodeURIComponent(placeId)}`,
        fieldMask: "id,displayName,rating,userRatingCount,googleMapsUri,reviews",
      },
      callCtx,
    );
    if (res.status === 404) return { kind: "not_found", latencyMs: res.latencyMs };
    const parsed = listingSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "listing");
    const p = parsed.data;
    return {
      kind: "ok",
      latencyMs: res.latencyMs,
      data: {
        place_id: placeId,
        name: p.displayName?.text.slice(0, 300) ?? null,
        rating: typeof p.rating === "number" && p.rating >= 1 && p.rating <= 5 ? p.rating : null,
        review_count: p.userRatingCount ?? null,
        maps_url: httpsUrl(p.googleMapsUri),
        reviews: p.reviews.slice(0, 5).map((r) => ({
          author_name: (r.authorAttribution?.displayName ?? "A Google user").slice(0, 200),
          author_url: httpsUrl(r.authorAttribution?.uri),
          rating: r.rating,
          text: r.text?.text.slice(0, 10000) ?? null,
          relative_time: r.relativePublishTimeDescription?.slice(0, 80) ?? null,
          published_at: r.publishTime?.slice(0, 40) ?? null,
        })),
        attributions: [{ text: "Google Maps", url: null }],
        is_synthetic: false,
      },
    };
  }

  /** One page (up to 20) of an ID-only search inside a box. Google caps a search at 60 results over 3 pages. */
  async sweepPlaceIds(query: PlaceSweepQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceIdPage>> {
    const r = query.rect;
    const body: Record<string, unknown> = {
      textQuery: query.text_query,
      regionCode: "AU",
      pageSize: 20,
      locationRestriction: { rectangle: { low: { latitude: r.south, longitude: r.west }, high: { latitude: r.north, longitude: r.east } } },
    };
    if (query.included_type) {
      body.includedType = query.included_type;
      body.strictTypeFiltering = true;
    }
    // Later pages repeat every parameter of the first request, plus the token.
    if (query.page_token) body.pageToken = query.page_token;
    const res = await googleCall(
      this.ctx,
      // nextPageToken is on Google's IDs-only list, so the call stays on the free SKU.
      { method: "POST", path: "/v1/places:searchText", fieldMask: "places.id,nextPageToken", body },
      callCtx,
    );
    const parsed = sweepSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "places.id");
    return {
      kind: "ok",
      latencyMs: res.latencyMs,
      data: { place_ids: parsed.data.places.slice(0, 20).map((p) => p.id), next_page_token: parsed.data.nextPageToken || null },
    };
  }

  // Parameters are declared so the aggregate adapter can override with the same signature.
  async countPlaces(query: AreaCountQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    void query;
    void callCtx;
    throw NOT_SUPPORTED("place counts (use the Places Aggregate API configuration)");
  }
  async countPlacesInRect(query: RatedRectQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    void query;
    void callCtx;
    throw NOT_SUPPORTED("rating filters (use the Places Aggregate API configuration)");
  }
  async listPlacesInRect(query: RatedRectQuery, callCtx: CallContext): Promise<ProviderResponse<RatedPlaceList>> {
    void query;
    void callCtx;
    throw NOT_SUPPORTED("rating filters (use the Places Aggregate API configuration)");
  }

  async searchBusinesses(): Promise<never> {
    throw NOT_SUPPORTED("business search (Google content may not be stored)");
  }
  async getBusinessDetails(): Promise<never> {
    throw NOT_SUPPORTED("stored business details");
  }
  async getBusinessLocations(): Promise<never> {
    throw NOT_SUPPORTED("locations");
  }
  async getBusinessContacts(): Promise<never> {
    throw NOT_SUPPORTED("contacts");
  }
  async getBusinessReviews(): Promise<never> {
    throw NOT_SUPPORTED("stored reviews (use the live listing)");
  }
  async getReviewStatus(): Promise<never> {
    throw NOT_SUPPORTED("review status");
  }
  async getBusinessRating(): Promise<never> {
    throw NOT_SUPPORTED("stored ratings");
  }
  async getReviewCount(): Promise<never> {
    throw NOT_SUPPORTED("stored review counts");
  }
  async refreshBusiness(): Promise<never> {
    throw NOT_SUPPORTED("refresh");
  }
  async getProviderUsage(): Promise<never> {
    throw NOT_SUPPORTED("usage");
  }
  async getProviderHealth(): Promise<never> {
    throw NOT_SUPPORTED("health checks");
  }
}

class GoogleAggregateAdapter extends GooglePlacesAdapter {
  constructor(private readonly agg: LiveAdapterContext) {
    super(agg);
  }

  override async countPlaces(query: AreaCountQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    if (query.included_types.length === 0) throw new ProviderError("invalid_request", `No place types are configured for ${query.industry_key}.`);
    const res = await googleCall(
      this.agg,
      {
        method: "POST",
        path: "/v1:computeInsights",
        body: {
          insights: ["INSIGHT_COUNT"],
          filter: {
            locationFilter: {
              circle: { latLng: { latitude: query.area.latitude, longitude: query.area.longitude }, radius: query.area.radius_m },
            },
            typeFilter: { includedTypes: query.included_types },
            operatingStatus: ["OPERATING_STATUS_OPERATIONAL"],
            ratingFilter: { minRating: query.min_rating, maxRating: query.max_rating },
          },
        },
      },
      callCtx,
    );
    const parsed = countSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "count");
    // An omitted count means zero (proto3 default).
    return { kind: "ok", latencyMs: res.latencyMs, data: { count: Number(parsed.data.count ?? 0) } };
  }

  override async countPlacesInRect(query: RatedRectQuery, callCtx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    const res = await googleCall(
      this.agg,
      { method: "POST", path: "/v1:computeInsights", body: { insights: ["INSIGHT_COUNT"], filter: ratedFilter(query) } },
      callCtx,
    );
    const parsed = countSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "count");
    return { kind: "ok", latencyMs: res.latencyMs, data: { count: Number(parsed.data.count ?? 0) } };
  }

  /** Place IDs, which Google returns only when 100 or fewer places match (count first). */
  override async listPlacesInRect(query: RatedRectQuery, callCtx: CallContext): Promise<ProviderResponse<RatedPlaceList>> {
    const res = await googleCall(
      this.agg,
      { method: "POST", path: "/v1:computeInsights", body: { insights: ["INSIGHT_PLACES"], filter: ratedFilter(query) } },
      callCtx,
    );
    const parsed = placesInsightSchema.safeParse(res.body ?? {});
    if (!parsed.success) invalid(res.latencyMs, "placeInsights");
    const ids = parsed.data.placeInsights.map((p) => p.place.replace(/^places\//, ""));
    if (ids.length > RATED_PLACES_LIST_MAX) invalid(res.latencyMs, `more than ${RATED_PLACES_LIST_MAX} place IDs`);
    if (ids.length === 0 && Number(parsed.data.count ?? 0) > RATED_PLACES_LIST_MAX) {
      throw new ProviderError("invalid_request", `More than ${RATED_PLACES_LIST_MAX} places match; split the area first.`, { latencyMs: res.latencyMs });
    }
    return { kind: "ok", latencyMs: res.latencyMs, data: { place_ids: ids } };
  }

  override async sweepPlaceIds(): Promise<never> {
    throw NOT_SUPPORTED("place sweeps (use the Places API configuration)");
  }
  override async findPlaceIds(): Promise<never> {
    throw NOT_SUPPORTED("place search (use the Places API configuration)");
  }
  override async checkPlaceMatch(): Promise<never> {
    throw NOT_SUPPORTED("place checks (use the Places API configuration)");
  }
  override async getLiveListing(): Promise<never> {
    throw NOT_SUPPORTED("live listings (use the Places API configuration)");
  }
}

export const createGooglePlacesAdapter = (ctx: LiveAdapterContext): BusinessDataProvider => new GooglePlacesAdapter(ctx);
export const createGoogleAggregateAdapter = (ctx: LiveAdapterContext): BusinessDataProvider => new GoogleAggregateAdapter(ctx);
