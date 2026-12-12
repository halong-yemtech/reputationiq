/**
 * Read-model contract for the Phase 2 pages (providers, discovery,
 * businesses): runs the exact column lists and RPCs from
 * src/lib/data/queries.ts as the signed-in owner, after a real simulated
 * discovery run, and parses them with the UI's schemas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  businessPageSchema,
  LOW_RATING,
  ALLOWED_HOST_COLUMNS,
  allowedHostRowSchema,
  BUSINESS_PAGE_SIZE,
  businessDetailSchema,
  businessListSchema,
  CAMPAIGN_COLUMNS,
  campaignRowSchema,
  CAPABILITY_COLUMNS,
  capabilityRowSchema,
  coverageSchema,
  decodeBusinessCursor,
  encodeBusinessCursor,
  matchCandidateRowSchema,
  PROVIDER_CONFIG_COLUMNS,
  PROVIDER_REQUEST_COLUMNS,
  providerConfigRowSchema,
  providerOverviewRowSchema,
  providerRequestRowSchema,
  RUN_COLUMNS,
  runRowSchema,
  SEGMENT_COLUMNS,
  segmentRowSchema,
} from "@/lib/data/queries";
import { CAPABILITIES } from "@/lib/providers/types";
import { campaignCriteria, campaignFormSchema } from "@/lib/validation/schemas";
import { createCampaign, createHttpProvider, drainJobs, providerId, startRun } from "./discovery-helpers";
import { asUser, createOrgWithOwner, createTestDatabase, resumeAllControls, type Db } from "./harness";
import { registerTestHandlers } from "./test-handlers";

let db: Db;
let owner: { userId: string; orgId: string };
let runId: string;

const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

async function selectAsOwner(columns: string, table: string, where = "organisation_id = $1", params?: unknown[]) {
  return asUser(db, owner.userId, async (tx) => {
    const r = await tx.query<{ rows: unknown[] | null }>(
      `select jsonb_agg(to_jsonb(x)) as rows from (select ${columns} from public.${table} where ${where}) x`,
      params ?? [owner.orgId],
    );
    return (wire(r.rows[0]?.rows) as unknown[] | null) ?? [];
  });
}

async function rpcAsOwner(sql: string, params: unknown[]): Promise<unknown> {
  return asUser(db, owner.userId, async (tx) => wire((await tx.query<{ value: unknown }>(sql, params)).rows[0]?.value));
}

beforeAll(async () => {
  db = await createTestDatabase();
  await registerTestHandlers(db);
  owner = await createOrgWithOwner(db);
  await resumeAllControls(db, owner.orgId);
  const fallback = await createHttpProvider(db, owner.userId, owner.orgId);
  const campaignId = await createCampaign(db, owner.userId, owner.orgId, {
    criteria: { states: ["NSW", "VIC"], industry_keys: ["plumbing"] },
    fallback_provider_config_id: fallback,
    max_pages_per_segment: 4,
  });
  runId = await startRun(db, owner.userId, campaignId);
  await drainJobs(db);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("Phase 2 read models parse real database output", () => {
  it("provider configs (column grants), capabilities, hosts, overview and requests", async () => {
    const configs = z.array(providerConfigRowSchema).parse(await selectAsOwner(PROVIDER_CONFIG_COLUMNS, "provider_configs"));
    expect(configs.map((c) => c.key).sort()).toEqual(["acme", "mock"]);
    const mock = configs.find((c) => c.key === "mock")!;
    expect(mock.kind).toBe("mock");

    const caps = z
      .array(capabilityRowSchema)
      .parse(await selectAsOwner(CAPABILITY_COLUMNS, "provider_capabilities", "provider_config_id = $1", [mock.id]));
    expect(caps.length).toBe(CAPABILITIES.length);
    expect(caps.find((c) => c.capability === "search_businesses")?.is_enabled).toBe(true);

    const hosts = z.array(allowedHostRowSchema).parse(await selectAsOwner(ALLOWED_HOST_COLUMNS, "provider_allowed_hosts"));
    expect(hosts.map((h) => h.host)).toEqual(["api.acme-data.com.au"]);

    const overview = z
      .array(providerOverviewRowSchema)
      .parse(await rpcAsOwner("select public.get_provider_overview($1) as value", [owner.orgId]));
    const mockOverview = overview.find((o) => o.key === "mock")!;
    expect(mockOverview.requests_today).toBeGreaterThan(0);
    expect(mockOverview.spend_today_micros).toBeGreaterThan(0);
    expect(mockOverview.circuit_status).toBe("closed");

    const requests = z.array(providerRequestRowSchema).parse(await selectAsOwner(PROVIDER_REQUEST_COLUMNS, "provider_requests"));
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.is_synthetic && r.discovery_run_id === runId)).toBe(true);
  });

  it("campaigns, runs and segments", async () => {
    const campaigns = z.array(campaignRowSchema).parse(await selectAsOwner(CAMPAIGN_COLUMNS, "discovery_campaigns"));
    expect(campaigns).toHaveLength(1);
    expect(campaigns[0]!.criteria.states).toEqual(["NSW", "VIC"]);

    const runs = z.array(runRowSchema).parse(await selectAsOwner(RUN_COLUMNS, "discovery_runs"));
    expect(runs[0]).toMatchObject({ id: runId, status: "completed", segments_total: 2, segments_completed: 2 });
    expect(runs[0]!.cost_micros).toBeGreaterThan(0);

    const segments = z.array(segmentRowSchema).parse(await selectAsOwner(SEGMENT_COLUMNS, "discovery_run_segments", "run_id = $1", [runId]));
    expect(segments.map((s) => s.state).sort()).toEqual(["NSW", "VIC"]);
  });

  it("a campaign saved through the form schema round-trips into the row schema", async () => {
    const form = campaignFormSchema.parse({
      organisationId: owner.orgId,
      name: "QLD cafes",
      description: "",
      providerConfigId: await providerId(db, owner.orgId),
      fallbackProviderConfigId: "",
      states: ["QLD"],
      industryKeys: ["cafes"],
      city: "Brisbane",
      suburb: "",
      postcodes: "4000, 4005",
      keyword: "",
      categories: "",
      minRating: "",
      maxRating: "3.5",
      minReviews: "10",
      maxReviews: "",
      scheduleMode: "on_demand",
      scheduleIntervalMinutes: "",
      pageSize: "20",
      maxPagesPerSegment: "2",
      runBudgetAud: "1.50",
      incremental: true,
    });
    const id = await rpcAsOwner("select public.upsert_discovery_campaign($1, null, $2::jsonb) as value", [
      owner.orgId,
      JSON.stringify({
        name: form.name,
        provider_config_id: form.providerConfigId,
        criteria: campaignCriteria(form),
        schedule_mode: form.scheduleMode,
        page_size: 20,
        max_pages_per_segment: 2,
        run_budget_micros: 1_500_000,
        incremental: true,
      }),
    ]);
    const rows = z
      .array(campaignRowSchema)
      .parse(await selectAsOwner(CAMPAIGN_COLUMNS, "discovery_campaigns", "id = $1", [id]));
    expect(rows[0]!.criteria).toEqual({
      country: "AU",
      states: ["QLD"],
      industry_keys: ["cafes"],
      city: "Brisbane",
      postcodes: ["4000", "4005"],
      max_rating: 3.5,
      min_reviews: 10,
    });
    expect(rows[0]!.status).toBe("draft");
  });

  it("coverage", async () => {
    const coverage = coverageSchema.parse(await rpcAsOwner("select public.get_discovery_coverage($1) as value", [owner.orgId]));
    const nsw = coverage.cells.find((c) => c.state === "NSW" && c.industry_key === "plumbing")!;
    expect(nsw.sweeps).toBe(1);
    expect(nsw.synthetic_businesses).toBeGreaterThan(0);
    expect(nsw.businesses).toBe(0);
  });

  it("business list pages with a URL cursor and no overlap", async () => {
    const list = (filters: Record<string, unknown>) =>
      rpcAsOwner("select public.list_businesses($1, $2::jsonb, $3) as value", [
        owner.orgId,
        JSON.stringify(filters),
        BUSINESS_PAGE_SIZE,
      ]).then((v) => businessListSchema.parse(v));
    const first = await list({});
    expect(first.rows).toHaveLength(BUSINESS_PAGE_SIZE);
    expect(first.next_cursor).not.toBeNull();
    const cursor = decodeBusinessCursor(encodeBusinessCursor(first.next_cursor!));
    expect(cursor).toEqual(first.next_cursor);
    const second = await list({ cursor });
    const firstIds = new Set(first.rows.map((r) => r.id));
    expect(second.rows.length).toBeGreaterThan(0);
    expect(second.rows.some((r) => firstIds.has(r.id))).toBe(false);
    expect((await list({ state: "VIC", synthetic: "real" })).rows).toHaveLength(0);
    expect(decodeBusinessCursor("not-a-cursor")).toBeUndefined();
    expect(decodeBusinessCursor(`2026-01-01T00:00:00Z|${"x".repeat(36)}`)).toBeUndefined();
  });

  it("business list numbered pages carry every column and a stage", async () => {
    const page = (n: number, size: number) =>
      rpcAsOwner("select public.list_businesses_page($1, '{}'::jsonb, $2, $3) as value", [owner.orgId, n, size]).then((v) =>
        businessPageSchema.parse(v),
      );
    const one = await page(1, 25);
    const two = await page(2, 25);
    expect(one.page).toBe(1);
    expect(one.page_size).toBe(25);
    expect(one.rows.length).toBeGreaterThan(0);
    expect(one.rows.every((r) => r.stage === "none")).toBe(true);
    const ids = new Set(one.rows.map((r) => r.id));
    expect(two.rows.some((r) => ids.has(r.id))).toBe(false);
    // Page sizes outside 10-200 are clamped, not rejected.
    expect((await page(1, 5000)).page_size).toBe(200);
  });

  it("business list sorts by rating and filters by rating and website", async () => {
    const page = (filters: Record<string, unknown>) =>
      rpcAsOwner("select public.list_businesses_page($1, $2::jsonb, 1, 200) as value", [owner.orgId, JSON.stringify(filters)]).then((v) =>
        businessPageSchema.parse(v),
      );
    const all = await page({});
    expect(all.version).toBe(2);
    const byRating = await page({ sort: "rating" });
    const ratings = byRating.rows.map((r) => r.rating);
    const rated = ratings.filter((r): r is number => r !== null);
    expect(rated).toEqual([...rated].sort((a, b) => a - b));
    // Businesses without a rating come last in either direction.
    expect(ratings.slice(rated.length).every((r) => r === null)).toBe(true);
    const low = await page({ rating: "low" });
    expect(low.rows.every((r) => r.rating !== null && r.rating < LOW_RATING)).toBe(true);
    const withSite = await page({ website: "yes" });
    expect(withSite.rows.every((r) => r.website_domain)).toBe(true);
    expect((await page({ website: "yes" })).total! + (await page({ website: "no" })).total!).toBe(all.total);
    await expect(page({ rating: "terrible" })).rejects.toThrow(/Unknown business filter/);
  });

  it("websites get a check: simulated for synthetic records, and the site filter reads it", async () => {
    const all = await rpcAsOwner("select public.list_businesses_page($1, '{}'::jsonb, 1, 200) as value", [owner.orgId]).then((v) =>
      businessPageSchema.parse(v),
    );
    const withSite = all.rows.filter((r) => r.website_domain);
    expect(withSite.length).toBeGreaterThan(0);
    for (const r of withSite) {
      expect(r.website_check).not.toBeNull();
      expect(r.website_check!.simulated).toBe(r.is_synthetic);
    }
    expect(all.rows.filter((r) => !r.website_domain).every((r) => r.website_check === null)).toBe(true);
    const active = await rpcAsOwner("select public.list_businesses_page($1, $2::jsonb, 1, 200) as value", [
      owner.orgId,
      JSON.stringify({ site: "active" }),
    ]).then((v) => businessPageSchema.parse(v));
    expect(active.rows.every((r) => r.website_check?.site_status === "active")).toBe(true);
    const stage = await rpcAsOwner("select public.list_businesses_page($1, $2::jsonb, 1, 200) as value", [
      owner.orgId,
      JSON.stringify({ stage: "none" }),
    ]).then((v) => businessPageSchema.parse(v));
    expect(stage.total).toBe(all.total);
  });

  it("business detail and the duplicate queue", async () => {
    const candidates = z
      .array(matchCandidateRowSchema)
      .parse(await rpcAsOwner("select public.list_match_candidates($1, 'pending', 100) as value", [owner.orgId]));
    expect(candidates.length).toBeGreaterThan(0);
    const pair = candidates[0]!;

    const newer = businessDetailSchema.parse(await rpcAsOwner("select public.get_business_detail($1) as value", [pair.business.id]));
    expect(newer.business.is_synthetic).toBe(true);
    expect(newer.identifiers.some((i) => i.kind === "provider_id")).toBe(true);
    // The queue keeps the existing record on merge; the detail page says the same from either side.
    expect(newer.candidates.find((c) => c.id === pair.id)?.keeps_other).toBe(true);
    const existing = businessDetailSchema.parse(
      await rpcAsOwner("select public.get_business_detail($1) as value", [pair.candidate.id]),
    );
    expect(existing.candidates.find((c) => c.id === pair.id)?.keeps_other).toBe(false);
  });
});
