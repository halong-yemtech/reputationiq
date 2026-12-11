import { describe, expect, it } from "vitest";
import { ProviderError } from "@/lib/providers/errors";
import { applyResponseMapping, mappingErrors, selectPath } from "@/lib/providers/mapping";
import { MockBusinessDataProvider, parseMockSettings } from "@/lib/providers/mock/provider";
import { resolveBusinessDataProvider } from "@/lib/providers/registry";
import {
  businessContactSchema,
  normalisedBusinessSchema,
  providerReviewSchema,
  reviewStatusSchema,
  searchPageSchema,
  type NormalisedBusiness,
  type ProviderRuntime,
  type SearchQuery,
} from "@/lib/providers/types";

const ctx = (attempt = 1) => ({ signal: new AbortController().signal, attempt });
const query = (over: Partial<SearchQuery> = {}): SearchQuery => ({
  state: "NSW",
  industry_key: "plumbing",
  criteria: {},
  page_size: 20,
  page_token: null,
  ...over,
});

async function sweep(provider: MockBusinessDataProvider, q: SearchQuery): Promise<NormalisedBusiness[]> {
  const all: NormalisedBusiness[] = [];
  let token: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const r = await provider.searchBusinesses({ ...q, page_token: token }, ctx());
    if (r.kind !== "ok") throw new Error("unexpected");
    searchPageSchema.parse(r.data);
    all.push(...r.data.items);
    token = r.data.next_page_token;
    if (!token) break;
  }
  return all;
}

describe("mock business data provider", () => {
  it("is deterministic for a seed and labels everything synthetic", async () => {
    const a = await sweep(new MockBusinessDataProvider("mock", {}), query());
    const b = await sweep(new MockBusinessDataProvider("mock", {}), query());
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(40);
    for (const item of a) {
      normalisedBusinessSchema.parse(item);
      expect(item.is_synthetic).toBe(true);
      if (item.website) expect(item.website).toMatch(/\.example(\/|$)/);
    }
    const other = await sweep(new MockBusinessDataProvider("mock", { seed: 7 }), query());
    expect(other.map((i) => i.name)).not.toEqual(a.map((i) => i.name));
  });

  it("pages with opaque tokens bound to the search, and may repeat a boundary result like real APIs", async () => {
    const p = new MockBusinessDataProvider("mock", {});
    const items = await sweep(p, query());
    const ids = items.map((i) => i.provider_business_id);
    expect(new Set(ids).size).toBeLessThanOrEqual(ids.length);
    const first = await p.searchBusinesses(query(), ctx());
    if (first.kind !== "ok") throw new Error("unexpected");
    const token = first.data.next_page_token!;
    await expect(p.searchBusinesses(query({ state: "VIC", page_token: token }), ctx())).rejects.toMatchObject({
      kind: "invalid_request",
    });
    await expect(p.searchBusinesses(query({ page_token: "garbage" }), ctx())).rejects.toBeInstanceOf(ProviderError);
    await expect(p.searchBusinesses(query({ state: "XX" }), ctx())).rejects.toMatchObject({ kind: "invalid_request" });
  });

  it("narrows by location criteria; rating and review filters are left to the database, as with real search APIs", async () => {
    const p = new MockBusinessDataProvider("mock", {});
    const all = await sweep(p, query());
    const postcode = all[0]!.postcode!;
    const narrowed = await sweep(p, query({ criteria: { postcodes: [postcode] } }));
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed.length).toBeLessThan(all.length);
    expect(narrowed.every((i) => i.postcode === postcode)).toBe(true);
    const rated = await sweep(p, query({ criteria: { max_rating: 3.5 } }));
    expect(rated.some((i) => (i.rating ?? 0) > 3.5)).toBe(true);
  });

  it("injects outages, rate limits and failures deterministically per attempt", async () => {
    await expect(
      new MockBusinessDataProvider("mock", { downtime: true }).searchBusinesses(query(), ctx()),
    ).rejects.toMatchObject({ kind: "unavailable" });
    await expect(
      new MockBusinessDataProvider("mock", { rate_limit_rate: 1 }).searchBusinesses(query(), ctx()),
    ).rejects.toMatchObject({ kind: "rate_limited", options: { retryAfterSeconds: 30, httpStatus: 429 } });
    const flaky = new MockBusinessDataProvider("mock", { failure_rate: 0.5 });
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        flaky.searchBusinesses(query(), ctx(i + 1)).then(
          () => "ok",
          (e: ProviderError) => e.kind,
        ),
      ),
    );
    expect(outcomes).toContain("ok");
    expect(outcomes).toContain("unavailable");
    const again = await flaky.searchBusinesses(query(), ctx(outcomes.indexOf("ok") + 1));
    expect(again.kind).toBe("ok");
  });

  it("honours an abort signal while simulating latency", async () => {
    const controller = new AbortController();
    const slow = new MockBusinessDataProvider("mock", { latency_ms: 5_000 });
    const pending = slow.searchBusinesses(query(), { signal: controller.signal, attempt: 1 });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "timeout" });
  });

  it("never presents contacts as consent and never reports a review as removed", async () => {
    const p = new MockBusinessDataProvider("mock", { missing_review_rate: 1 });
    const [item] = await sweep(p, query({ page_size: 5 }));
    const contacts = await p.getBusinessContacts(item!.provider_business_id, ctx());
    if (contacts.kind !== "ok") throw new Error("unexpected");
    expect(contacts.data.length).toBeGreaterThan(0);
    for (const c of contacts.data) expect(businessContactSchema.parse(c).consent).toBe("unknown");

    // Reviews missing this hour are left out of listings too.
    const missing = await p.getBusinessReviews(item!.provider_business_id, null, ctx());
    if (missing.kind !== "ok") throw new Error("unexpected");
    expect(missing.data.items).toEqual([]);

    const present = new MockBusinessDataProvider("mock", { missing_review_rate: 0 });
    const reviews = await present.getBusinessReviews(item!.provider_business_id, null, ctx());
    if (reviews.kind !== "ok") throw new Error("unexpected");
    expect(reviews.data.items.length).toBeGreaterThan(0);
    for (const r of reviews.data.items) {
      const parsed = providerReviewSchema.parse(r);
      expect(parsed.is_synthetic).toBe(true);
      if (parsed.text !== null) expect(parsed.text).toMatch(/^\[Synthetic review\]/);
    }
    const review = providerReviewSchema.parse(reviews.data.items[0]);
    const status = await p.getReviewStatus(item!.provider_business_id, review.provider_review_id, ctx());
    if (status.kind !== "ok") throw new Error("unexpected");
    expect(reviewStatusSchema.parse(status.data).observation).toBe("not_returned");
    expect((await p.getBusinessDetails("syn:mock:NSW:plumbing:99999", ctx())).kind).toBe("not_found");
  });

  it("falls back to default settings when stored settings are invalid", () => {
    expect(parseMockSettings({ failure_rate: 7 })).toEqual(parseMockSettings({}));
    expect(parseMockSettings(null).seed).toBe(20261211);
  });
});

describe("provider registry", () => {
  const runtime = (kind: "mock" | "http"): ProviderRuntime => ({
    id: "00000000-0000-4000-8000-000000000001",
    key: kind === "mock" ? "mock" : "acme",
    name: "Acme",
    kind,
    timeout_ms: 10_000,
    mock_settings: {},
    is_synthetic: kind === "mock",
    store_place_ids: false,
  });

  it("serves HTTP providers from the synthetic stand-in in simulation", () => {
    const p = resolveBusinessDataProvider(runtime("http"), "simulation");
    expect(p.isSynthetic).toBe(true);
    expect(p.key).toBe("acme");
    expect(resolveBusinessDataProvider(runtime("mock"), "live").isSynthetic).toBe(true);
  });

  it("fails closed in live mode because no live adapter is installed", () => {
    expect(() => resolveBusinessDataProvider(runtime("http"), "live")).toThrow(ProviderError);
    try {
      resolveBusinessDataProvider(runtime("http"), "live");
    } catch (error) {
      expect((error as ProviderError).kind).toBe("not_supported");
    }
  });
});

describe("response mapping", () => {
  const body = {
    meta: { next: "cursor-2", total: 3 },
    results: [
      { id: "a1", name: "Harbour Plumbing", addr: { suburb: "Mosman", state: "NSW", postcode: "2088" }, stars: 4.4, n: 31, tags: ["plumber"] },
      { id: "a2", name: "", addr: { suburb: "Manly" } },
      { id: "a3", name: "Bondi Drains", stars: 9 },
    ],
  };
  const mapping = {
    items: "$.results[*]",
    next_page: "$.meta.next",
    total: "$.meta.total",
    provider_business_id: "$.id",
    name: "$.name",
    suburb: "$.addr.suburb",
    state: "$.addr.state",
    postcode: "$.addr.postcode",
    rating: "$.stars",
    review_count: "$.n",
    categories: "$.tags[*]",
  };

  it("maps valid items and reports, rather than keeps, invalid ones", () => {
    const page = applyResponseMapping(body, mapping, false);
    expect(page.next_page).toBe("cursor-2");
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      provider_business_id: "a1",
      name: "Harbour Plumbing",
      postcode: "2088",
      rating: 4.4,
      review_count: 31,
      categories: ["plumber"],
      is_synthetic: false,
    });
    expect(page.rejected.map((r) => r.index).sort()).toEqual([1, 2]);
  });

  it("accepts only simple paths and known fields", () => {
    expect(mappingErrors(mapping)).toEqual([]);
    expect(mappingErrors({ items: "$..results" })).toHaveLength(1);
    expect(mappingErrors({ password: "$.x" })).toHaveLength(1);
    expect(mappingErrors({ name: "results[0].name" })).toHaveLength(1);
    expect(() => selectPath(body, "$.results[?(@.id)]")).toThrow();
    expect(selectPath(body, "$.results[0].addr.suburb")).toEqual(["Mosman"]);
    expect(selectPath({ a: 1 }, "$.constructor")).toEqual([]);
  });
});
