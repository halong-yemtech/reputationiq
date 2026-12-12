import { z } from "zod";
import { isIndustryKey, isStateCode, type IndustryKey, type StateCode } from "@/lib/discovery/reference";
import { ProviderError } from "../errors";
import type {
  AreaCountQuery,
  BusinessContact,
  BusinessDataProvider,
  BusinessDetails,
  BusinessLocation,
  CallContext,
  LiveListing,
  NormalisedBusiness,
  Page,
  PlaceCandidates,
  PlaceCount,
  PlaceMatch,
  PlaceQuery,
  ProviderHealth,
  ProviderResponse,
  ProviderReview,
  ProviderUsage,
  ReviewStatus,
  SearchQuery,
  PlaceIdPage,
  PlaceSweepQuery,
  RatedPlaceList,
  RatedRectQuery,
} from "../types";
import { haversineKm } from "./geography";
import { syntheticPlaceCount } from "./market";
import { syntheticLiveListing, syntheticPlaceCandidates, syntheticPlaceMatch } from "./places";
import { syntheticRatedCount, syntheticRatedList, syntheticSweepPage } from "./sweep";
import { hashString, rngFor } from "./prng";
import { chooseTemplate, syntheticReviewText } from "./reviews";
import { formatPhone, segmentBusinesses, type WorldBusiness } from "./world";

/** Mirrors private.validate_mock_settings() defaults and bounds. */
export const mockSettingsSchema = z.object({
  seed: z.number().int().min(0).max(2_147_483_647).default(20261211),
  businesses_per_segment: z.number().int().min(1).max(500).default(60),
  failure_rate: z.number().min(0).max(1).default(0),
  rate_limit_rate: z.number().min(0).max(1).default(0),
  latency_ms: z.number().int().min(0).max(10_000).default(0),
  duplicate_rate: z.number().min(0).max(1).default(0.15),
  missing_review_rate: z.number().min(0).max(1).default(0.02),
  downtime: z.boolean().default(false),
  /** Reviews the simulated platform has taken down (a simulated removal; never inferred from absence). */
  removed_review_ids: z.array(z.string().min(1).max(300)).max(500).default([]),
});
export type MockSettings = z.infer<typeof mockSettingsSchema>;

export function parseMockSettings(value: unknown): MockSettings {
  const parsed = mockSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : mockSettingsSchema.parse({});
}

type Variant = null | "format" | "near";
interface Listing {
  id: string;
  base: WorldBusiness;
  variant: Variant;
}

const LISTING_ID = /^syn:([a-z][a-z0-9_]{1,39}):(NSW|VIC|QLD|WA|SA|TAS|ACT|NT):([a-z_]+):(\d{1,4})(:d)?$/;
const REVIEW_PAGE_SIZE = 10;
/** The mock returns at most this many reviews per business, so larger listings are a sample. */
export const MOCK_REVIEW_CAP = 40;

function encodeToken(value: Record<string, unknown>): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeToken(token: string): Record<string, unknown> | null {
  try {
    const json = atob(token.replace(/-/g, "+").replace(/_/g, "/"));
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ProviderError("timeout", "The provider did not answer in time."));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new ProviderError("timeout", "The provider did not answer in time."));
      },
      { once: true },
    );
  });
}

const lower = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");

/**
 * MockBusinessDataProvider: a deterministic, seeded, fully synthetic
 * provider. It reproduces what real providers do that the CRM must cope
 * with: duplicate listings of one business, results that shift between
 * pages, rate limiting, outages, slow answers and reviews that are
 * temporarily not returned. Everything it returns is flagged synthetic.
 */
export class MockBusinessDataProvider implements BusinessDataProvider {
  readonly isSynthetic = true;
  private readonly settings: MockSettings;
  private readonly now: () => Date;

  constructor(
    readonly key: string,
    settings: unknown,
    options: { now?: () => Date } = {},
  ) {
    this.settings = parseMockSettings(settings);
    this.now = options.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------- faults
  private async simulate(operation: string, subject: string, ctx: CallContext): Promise<number> {
    const s = this.settings;
    const jitter = s.latency_ms > 0 ? Math.floor(rngFor("latency", s.seed, operation, subject)() * 50) : 0;
    const latency = s.latency_ms + jitter;
    if (latency > 0) await sleep(latency, ctx.signal);
    if (ctx.signal.aborted) throw new ProviderError("timeout", "The provider did not answer in time.");
    if (s.downtime) {
      throw new ProviderError("unavailable", "Simulated outage: the mock provider is down.", { httpStatus: 503, latencyMs: latency });
    }
    const r = rngFor("fault", s.seed, this.key, operation, subject, ctx.attempt)();
    if (r < s.rate_limit_rate) {
      throw new ProviderError("rate_limited", "Simulated rate limit (HTTP 429).", {
        retryAfterSeconds: 30,
        httpStatus: 429,
        latencyMs: latency,
      });
    }
    if (r < s.rate_limit_rate + s.failure_rate) {
      throw new ProviderError("unavailable", "Simulated provider failure (HTTP 503).", { httpStatus: 503, latencyMs: latency });
    }
    return latency;
  }

  // -------------------------------------------------------------- listings
  private listings(state: StateCode, industry: IndustryKey): Listing[] {
    const s = this.settings;
    const world = segmentBusinesses(s.seed, state, industry, s.businesses_per_segment);
    const keyed: [number, Listing][] = [];
    for (const b of world) {
      const id = `syn:${this.key}:${state}:${industry}:${b.index}`;
      keyed.push([b.index * 100, { id, base: b, variant: null }]);
      const rng = rngFor("duplicate", s.seed, this.key, state, industry, b.index);
      if (rng() < s.duplicate_rate) {
        const variant: Variant = rng() < 0.6 ? "format" : "near";
        keyed.push([(b.index + 1 + Math.floor(rng() * 12)) * 100 + 50, { id: `${id}:d`, base: b, variant }]);
      }
    }
    return keyed.sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  }

  private findListing(providerBusinessId: string): Listing | null {
    const m = LISTING_ID.exec(providerBusinessId);
    if (!m || m[1] !== this.key || !isStateCode(m[2]!) || !isIndustryKey(m[3]!)) return null;
    return this.listings(m[2], m[3]).find((l) => l.id === providerBusinessId) ?? null;
  }

  private matchesCriteria(b: WorldBusiness, c: Record<string, unknown>): boolean {
    if (c.city && lower(c.city) !== b.suburb.city.toLowerCase()) return false;
    if (c.suburb && lower(c.suburb) !== b.suburb.suburb.toLowerCase()) return false;
    if (Array.isArray(c.postcodes) && c.postcodes.length > 0 && !c.postcodes.includes(b.suburb.postcode)) return false;
    if (c.keyword) {
      const k = lower(c.keyword);
      if (!b.name.toLowerCase().includes(k) && !b.categories.some((x) => x.toLowerCase().includes(k))) return false;
    }
    if (Array.isArray(c.categories) && c.categories.length > 0) {
      const wanted = new Set(c.categories.map(lower));
      if (!b.categories.some((x) => wanted.has(x.toLowerCase()))) return false;
    }
    const geo = c.geo as { latitude?: number; longitude?: number; radius_km?: number } | undefined;
    if (geo && typeof geo.latitude === "number" && typeof geo.longitude === "number" && typeof geo.radius_km === "number") {
      if (haversineKm(geo.latitude, geo.longitude, b.latitude, b.longitude) > geo.radius_km) return false;
    }
    return true;
  }

  private toItem(listing: Listing): NormalisedBusiness {
    const b = listing.base;
    const style = hashString(listing.id);
    let name = b.name;
    let phone = b.phone_digits ? formatPhone(b.phone_digits, style) : null;
    let website = b.domain ? (style % 2 === 0 ? `https://${b.domain}` : `www.${b.domain}`) : null;
    let abn = b.abn ? (style % 3 === 0 ? `${b.abn.slice(0, 2)} ${b.abn.slice(2, 5)} ${b.abn.slice(5, 8)} ${b.abn.slice(8)}` : b.abn) : null;
    let placeId: string | null = b.place_id;
    let rating = b.rating;
    let reviewCount = b.review_count;
    if (listing.variant === "format") {
      // The same business listed twice with different formatting.
      name = [`${b.name} Pty Ltd`, b.name.replace(/&/g, "and"), b.name.toUpperCase()][style % 3]!;
      phone = b.phone_digits ? formatPhone(b.phone_digits, style + 1) : null;
      website = b.domain ? `https://www.${b.domain}/contact` : null;
      placeId = null;
    } else if (listing.variant === "near") {
      // A stale or partial listing: same name and address, no contact points.
      phone = null;
      website = null;
      abn = null;
      placeId = null;
      rating = b.rating === null ? null : Math.max(1, Math.round((b.rating - 0.3) * 10) / 10);
      reviewCount = Math.floor(b.review_count / 2);
    }
    return {
      provider_business_id: listing.id,
      name,
      street: b.street,
      suburb: b.suburb.suburb,
      state: b.state,
      postcode: b.suburb.postcode,
      phone,
      website,
      categories: b.categories,
      abn,
      acn: listing.variant === "near" ? null : b.acn,
      place_id: placeId,
      rating,
      review_count: reviewCount,
      latitude: b.latitude,
      longitude: b.longitude,
      is_synthetic: true,
      completeness: phone && website ? "complete" : "partial",
    };
  }

  private details(listing: Listing): BusinessDetails {
    const b = listing.base;
    const item = this.toItem(listing);
    // Review counts drift a little day to day, so refreshes observe change.
    const day = Math.floor(this.now().getTime() / 86_400_000);
    const drift = item.rating === null ? 0 : (day + b.index) % 4;
    const locations: BusinessLocation[] = [
      {
        provider_location_id: `${listing.id}#1`,
        street: b.street,
        suburb: b.suburb.suburb,
        state: b.state,
        postcode: b.suburb.postcode,
        latitude: b.latitude,
        longitude: b.longitude,
      },
    ];
    if (b.second_location) {
      locations.push({
        provider_location_id: `${listing.id}#2`,
        street: b.second_location.street,
        suburb: b.second_location.suburb.suburb,
        state: b.state,
        postcode: b.second_location.suburb.postcode,
        latitude: b.second_location.suburb.latitude,
        longitude: b.second_location.suburb.longitude,
      });
    }
    return {
      ...item,
      review_count: (item.review_count ?? 0) + drift,
      legal_name: b.legal_name,
      locations,
    };
  }

  // -------------------------------------------------------- capabilities
  async searchBusinesses(query: SearchQuery, ctx: CallContext): Promise<ProviderResponse<Page<NormalisedBusiness>>> {
    if (!isStateCode(query.state) || !isIndustryKey(query.industry_key)) {
      throw new ProviderError("invalid_request", `Unknown segment ${query.state} / ${query.industry_key}.`);
    }
    const pageSize = Math.min(50, Math.max(1, Math.trunc(query.page_size)));
    const segmentKey = String(hashString(`${this.key}|${query.state}|${query.industry_key}|${JSON.stringify(query.criteria)}`));
    let offset = 0;
    if (query.page_token) {
      const t = decodeToken(query.page_token);
      if (!t || t.v !== 1 || t.s !== segmentKey || typeof t.o !== "number" || t.o < 0) {
        throw new ProviderError("invalid_request", "The page token is not valid for this search.");
      }
      offset = t.o;
    }
    const latencyMs = await this.simulate("search", `${segmentKey}:${offset}`, ctx);
    const all = this.listings(query.state, query.industry_key).filter((l) => this.matchesCriteria(l.base, query.criteria));
    const page = all.slice(offset, offset + pageSize);
    // Results shift between pages on real APIs: sometimes the last result of
    // the previous page is returned again.
    if (offset > 0 && hashString(`${segmentKey}|${offset}`) % 3 === 0) page.unshift(all[offset - 1]!);
    const next = offset + pageSize < all.length ? encodeToken({ v: 1, s: segmentKey, o: offset + pageSize }) : null;
    return {
      kind: "ok",
      latencyMs,
      data: { items: page.map((l) => this.toItem(l)), next_page_token: next, completeness: "complete" },
    };
  }

  async getBusinessDetails(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>> {
    const latencyMs = await this.simulate("details", providerBusinessId, ctx);
    const listing = this.findListing(providerBusinessId);
    return listing ? { kind: "ok", latencyMs, data: this.details(listing) } : { kind: "not_found", latencyMs };
  }

  async refreshBusiness(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessDetails>> {
    return this.getBusinessDetails(providerBusinessId, ctx);
  }

  async getBusinessLocations(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessLocation[]>> {
    const r = await this.getBusinessDetails(providerBusinessId, ctx);
    return r.kind === "ok" ? { ...r, data: r.data.locations } : r;
  }

  async getBusinessRating(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<{ rating: number | null }>> {
    const r = await this.getBusinessDetails(providerBusinessId, ctx);
    return r.kind === "ok" ? { ...r, data: { rating: r.data.rating ?? null } } : r;
  }

  async getReviewCount(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<{ review_count: number }>> {
    const r = await this.getBusinessDetails(providerBusinessId, ctx);
    return r.kind === "ok" ? { ...r, data: { review_count: r.data.review_count ?? 0 } } : r;
  }

  async getBusinessContacts(providerBusinessId: string, ctx: CallContext): Promise<ProviderResponse<BusinessContact[]>> {
    const latencyMs = await this.simulate("contacts", providerBusinessId, ctx);
    const listing = this.findListing(providerBusinessId);
    if (!listing) return { kind: "not_found", latencyMs };
    const item = this.toItem(listing);
    const contacts: BusinessContact[] = [];
    const add = (kind: BusinessContact["kind"], value: string | null | undefined) => {
      if (value) contacts.push({ kind, value, source: "published_listing", consent: "unknown" });
    };
    add("phone", item.phone);
    add("website", item.website);
    add("email", listing.base.domain ? `info@${listing.base.domain}` : null);
    return { kind: "ok", latencyMs, data: contacts };
  }

  async getBusinessReviews(
    providerBusinessId: string,
    pageToken: string | null,
    ctx: CallContext,
  ): Promise<ProviderResponse<Page<ProviderReview>>> {
    const latencyMs = await this.simulate("reviews", `${providerBusinessId}:${pageToken ?? ""}`, ctx);
    const listing = this.findListing(providerBusinessId);
    if (!listing) return { kind: "not_found", latencyMs };
    const total = Math.min(MOCK_REVIEW_CAP, listing.base.review_count);
    const offset = pageToken ? Number(decodeToken(pageToken)?.o ?? Number.NaN) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new ProviderError("invalid_request", "The page token is not valid.");
    const items: ProviderReview[] = [];
    for (let i = offset; i < Math.min(total, offset + REVIEW_PAGE_SIZE); i += 1) {
      const id = `${providerBusinessId}#r${i}`;
      // Temporarily missing reviews (spec §39): absent this hour, back later.
      if (this.isMissing(id) || this.removed.has(id)) continue;
      items.push(this.review(providerBusinessId, listing, i));
    }
    const next = offset + REVIEW_PAGE_SIZE < total ? encodeToken({ o: offset + REVIEW_PAGE_SIZE }) : null;
    // A provider that caps reviews returns a sample, and says so.
    const completeness = listing.base.review_count > MOCK_REVIEW_CAP ? "partial" : "complete";
    return { kind: "ok", latencyMs, data: { items, next_page_token: next, completeness } };
  }

  private get removed(): ReadonlySet<string> {
    return new Set(this.settings.removed_review_ids);
  }

  private isMissing(providerReviewId: string): boolean {
    const hour = Math.floor(this.now().getTime() / 3_600_000);
    return rngFor("missing", this.settings.seed, providerReviewId, hour)() < this.settings.missing_review_rate;
  }

  private review(providerBusinessId: string, listing: Listing, i: number): ProviderReview {
    const rng = rngFor("review", this.settings.seed, providerBusinessId, i);
    const centre = listing.base.rating ?? 3;
    const stars = Math.min(5, Math.max(1, Math.round(centre + (rng() - 0.5) * 3)));
    const template = chooseTemplate(stars, rng(), rng());
    return {
      provider_review_id: `${providerBusinessId}#r${i}`,
      rating: stars,
      text: syntheticReviewText(template),
      published_at: new Date(Date.UTC(2026, 10, 30) - i * 3 * 86_400_000).toISOString(),
      author_label: `Synthetic reviewer ${i + 1}`,
      is_synthetic: true,
    };
  }

  async getReviewStatus(
    providerBusinessId: string,
    providerReviewId: string,
    ctx: CallContext,
  ): Promise<ProviderResponse<ReviewStatus>> {
    const latencyMs = await this.simulate("review_status", providerReviewId, ctx);
    const listing = this.findListing(providerBusinessId);
    const m = /#r(\d{1,3})$/.exec(providerReviewId);
    if (!listing || !m || !providerReviewId.startsWith(`${providerBusinessId}#`)) return { kind: "not_found", latencyMs };
    if (Number(m[1]) >= Math.min(MOCK_REVIEW_CAP, listing.base.review_count)) return { kind: "not_found", latencyMs };
    const now = this.now();
    // Temporarily missing reviews: the same review may be absent this hour
    // and back the next. "not_returned" is never treated as removed.
    const missing = this.isMissing(providerReviewId);
    return {
      kind: "ok",
      latencyMs,
      data: { provider_review_id: providerReviewId, observation: missing ? "not_returned" : "returned", observed_at: now.toISOString() },
    };
  }

  // ------------------------------------------------- places and market map
  async findPlaceIds(query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCandidates>> {
    const latencyMs = await this.simulate("find_places", `${query.name}|${query.postcode ?? ""}`, ctx);
    return { kind: "ok", latencyMs, data: syntheticPlaceCandidates(this.settings.seed, query) };
  }

  async checkPlaceMatch(placeId: string, query: PlaceQuery, ctx: CallContext): Promise<ProviderResponse<PlaceMatch>> {
    const latencyMs = await this.simulate("check_place", placeId, ctx);
    const match = syntheticPlaceMatch(this.settings.seed, placeId, query);
    return match ? { kind: "ok", latencyMs, data: match } : { kind: "not_found", latencyMs };
  }

  async getLiveListing(placeId: string, ctx: CallContext): Promise<ProviderResponse<LiveListing>> {
    const latencyMs = await this.simulate("live_listing", placeId, ctx);
    const listing = syntheticLiveListing(this.settings.seed, placeId, this.now());
    return listing ? { kind: "ok", latencyMs, data: listing } : { kind: "not_found", latencyMs };
  }

  async countPlaces(query: AreaCountQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    const latencyMs = await this.simulate("count_places", `${query.area.key}|${query.industry_key}|${query.min_rating}`, ctx);
    return { kind: "ok", latencyMs, data: { count: syntheticPlaceCount(this.settings.seed, query) } };
  }

  async sweepPlaceIds(query: PlaceSweepQuery, ctx: CallContext): Promise<ProviderResponse<PlaceIdPage>> {
    const r = query.rect;
    const latencyMs = await this.simulate("sweep_places", `${query.industry_key}|${r.south}|${r.west}|${query.page_token ?? ""}`, ctx);
    return { kind: "ok", latencyMs, data: syntheticSweepPage(this.settings.seed, query) };
  }

  async countPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<PlaceCount>> {
    const r = query.rect;
    const latencyMs = await this.simulate("count_rated", `${query.industry_key}|${r.south}|${r.west}|${query.max_rating}`, ctx);
    return { kind: "ok", latencyMs, data: { count: syntheticRatedCount(this.settings.seed, query) } };
  }

  async listPlacesInRect(query: RatedRectQuery, ctx: CallContext): Promise<ProviderResponse<RatedPlaceList>> {
    const r = query.rect;
    const latencyMs = await this.simulate("list_rated", `${query.industry_key}|${r.south}|${r.west}|${query.max_rating}`, ctx);
    return { kind: "ok", latencyMs, data: { place_ids: syntheticRatedList(this.settings.seed, query) } };
  }

  async getProviderUsage(ctx: CallContext): Promise<ProviderResponse<ProviderUsage>> {
    const latencyMs = await this.simulate("usage", "", ctx);
    return { kind: "ok", latencyMs, data: { quota_remaining: null, quota_resets_at: null } };
  }

  async getProviderHealth(ctx: CallContext): Promise<ProviderResponse<ProviderHealth>> {
    if (this.settings.downtime) {
      return { kind: "ok", latencyMs: 0, data: { status: "down", latency_ms: null, detail: "Simulated outage." } };
    }
    const latencyMs = await this.simulate("health", "", ctx);
    return { kind: "ok", latencyMs, data: { status: "up", latency_ms: latencyMs, detail: null } };
  }
}
