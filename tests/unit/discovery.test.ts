import { describe, expect, it } from "vitest";
import { coverageIndex, grandTotal, sweptShare, totalsBy, type CoverageCell } from "@/lib/discovery/coverage";
import { describeCriteria, discoveryCriteriaSchema, MAX_SEGMENTS, segmentCount } from "@/lib/discovery/criteria";
import { industryName, INDUSTRY_KEYS, stateName, STATE_CODES } from "@/lib/discovery/reference";
import { audToMicros, formatAudMicros, microsToAudInput } from "@/lib/money";
import {
  campaignCriteria,
  campaignFormSchema,
  controlDiscoveryRunSchema,
  isUuid,
  providerConfigPayload,
  providerFormSchema,
  setAllowedHostSchema,
  splitList,
} from "@/lib/validation/schemas";

const ORG = "00000000-0000-4000-8000-000000000001";
const PROVIDER = "00000000-0000-4000-8000-000000000002";

describe("discovery criteria", () => {
  it("accepts a valid campaign and rejects ones that are too broad or contradictory", () => {
    expect(discoveryCriteriaSchema.safeParse({ states: ["NSW"], industry_keys: ["plumbing"] }).success).toBe(true);
    const tooMany = discoveryCriteriaSchema.safeParse({ states: STATE_CODES, industry_keys: INDUSTRY_KEYS });
    expect(tooMany.success).toBe(false);
    expect(tooMany.error?.issues[0]?.message).toContain(`at most ${MAX_SEGMENTS}`);
    expect(discoveryCriteriaSchema.safeParse({ states: ["NSW", "VIC"], industry_keys: ["cafes"], city: "Sydney" }).success).toBe(false);
    expect(
      discoveryCriteriaSchema.safeParse({ states: ["NSW"], industry_keys: ["cafes"], min_rating: 4, max_rating: 3 }).success,
    ).toBe(false);
    expect(discoveryCriteriaSchema.safeParse({ states: ["NSW"], industry_keys: ["cafes"], postcodes: ["200"] }).success).toBe(false);
    expect(discoveryCriteriaSchema.safeParse({ states: ["NSW"], industry_keys: ["cafes"], extra: 1 }).success).toBe(false);
    expect(discoveryCriteriaSchema.safeParse({ states: ["XX"], industry_keys: ["cafes"] }).success).toBe(false);
  });

  it("counts segments and describes criteria in words", () => {
    expect(segmentCount({ states: ["NSW", "VIC", "NSW"], industry_keys: ["cafes", "dental"] })).toBe(4);
    const c = discoveryCriteriaSchema.parse({ states: ["NSW"], industry_keys: ["plumbing", "cafes"], suburb: "Mosman", max_rating: 3.5 });
    expect(describeCriteria(c, industryName)).toContain("Plumbing +1");
    expect(describeCriteria(c, industryName)).toContain("Mosman");
    expect(stateName("QLD")).toBe("Queensland");
    expect(industryName(null)).toBe("Unassigned");
  });
});

describe("campaign form", () => {
  const base = {
    organisationId: ORG,
    name: "NSW plumbers",
    description: "",
    providerConfigId: PROVIDER,
    fallbackProviderConfigId: "",
    states: ["NSW"],
    industryKeys: ["plumbing"],
    city: "",
    suburb: "",
    postcodes: "2000, 2010 2088",
    keyword: "",
    categories: "hot water,  emergency ",
    minRating: "",
    maxRating: "3.5",
    minReviews: "",
    maxReviews: "",
    scheduleMode: "on_demand" as const,
    scheduleIntervalMinutes: "",
    pageSize: "20",
    maxPagesPerSegment: "5",
    runBudgetAud: "12.50",
    incremental: true,
  };

  it("turns form text into the criteria object the database validates", () => {
    const v = campaignFormSchema.parse(base);
    expect(campaignCriteria(v)).toEqual({
      country: "AU",
      states: ["NSW"],
      industry_keys: ["plumbing"],
      postcodes: ["2000", "2010", "2088"],
      categories: ["hot water", "emergency"],
      max_rating: 3.5,
    });
    expect(splitList(" a, b  c,,")).toEqual(["a", "b", "c"]);
  });

  it("requires a sensible schedule interval, a distinct fallback and a budget", () => {
    const fail = (over: Record<string, unknown>) => campaignFormSchema.safeParse({ ...base, ...over }).error?.issues[0]?.path[0];
    expect(fail({ scheduleMode: "scheduled", scheduleIntervalMinutes: "30" })).toBe("scheduleIntervalMinutes");
    expect(campaignFormSchema.safeParse({ ...base, scheduleMode: "continuous", scheduleIntervalMinutes: "15" }).success).toBe(true);
    expect(fail({ fallbackProviderConfigId: PROVIDER })).toBe("fallbackProviderConfigId");
    expect(fail({ runBudgetAud: "0" })).toBe("runBudgetAud");
    expect(fail({ runBudgetAud: "ten" })).toBe("runBudgetAud");
    expect(fail({ maxRating: "6" })).toBe("maxRating");
  });

  it("requires a reason to cancel and a dollar amount to add budget", () => {
    const run = "00000000-0000-4000-8000-000000000003";
    expect(controlDiscoveryRunSchema.safeParse({ runId: run, action: "cancel" }).success).toBe(false);
    expect(controlDiscoveryRunSchema.safeParse({ runId: run, action: "cancel", reason: "Wrong region" }).success).toBe(true);
    expect(controlDiscoveryRunSchema.safeParse({ runId: run, action: "resume", additionalBudgetAud: "-2" }).success).toBe(false);
    expect(controlDiscoveryRunSchema.safeParse({ runId: run, action: "resume", additionalBudgetAud: "2.50" }).success).toBe(true);
  });
});

describe("provider form", () => {
  const capability = {
    capability: "search_businesses",
    isEnabled: true,
    endpointPath: "/v1/search",
    httpMethod: "GET" as const,
    pagination: "cursor" as const,
    costPerRequest: "0.032",
    permittedUses: ["discovery", "display"],
    mayStore: true,
    retentionDays: "30",
    freshnessHours: "24",
    responseMapping: '{"items": "$.results[*]", "provider_business_id": "$.id", "name": "$.name"}',
  };
  const base = {
    organisationId: ORG,
    key: "Acme_Data",
    kind: "http" as const,
    name: "Acme",
    priority: "10",
    baseUrl: "https://api.acme-data.com.au/v1",
    authType: "api_key_header" as const,
    authParamName: "X-Api-Key",
    timeoutMs: "10000",
    rateLimitPerMinute: "60",
    rateLimitPerDay: "5000",
    maxConcurrency: "2",
    currency: "usd",
    fxRateToAud: "1.52",
    dailyLimitAud: "20",
    monthlyLimitAud: "200",
    storePlaceIds: false,
    notes: "",
    mock: {
      seed: "1",
      businessesPerSegment: "60",
      failureRate: "",
      rateLimitRate: "",
      latencyMs: "0",
      duplicateRate: "0.15",
      missingReviewRate: "0.02",
      downtime: false,
    },
    capabilities: [capability],
  };

  it("converts dollars to integer micros and hours to seconds, never floats", () => {
    const payload = providerConfigPayload(providerFormSchema.parse(base));
    expect(payload).toMatchObject({
      key: "acme_data",
      currency: "USD",
      fx_rate_to_aud: 1.52,
      daily_limit_micros: 20_000_000,
      monthly_limit_micros: 200_000_000,
      auth_param_name: "X-Api-Key",
      mock_settings: undefined,
    });
    const [cap] = payload.capabilities as Record<string, unknown>[];
    expect(cap).toMatchObject({ cost_micros_per_request: 32_000, freshness_seconds: 86_400, retention_days: 30 });
    expect(cap!.response_mapping).toEqual({ items: "$.results[*]", provider_business_id: "$.id", name: "$.name" });
  });

  it("rejects insecure URLs, timeouts past the worker budget, inverted limits and storage without retention", () => {
    const issue = (over: Record<string, unknown>) =>
      providerFormSchema.safeParse({ ...base, ...over }).error?.issues.map((i) => i.path.join("."));
    expect(issue({ baseUrl: "http://api.acme-data.com.au" })).toContain("baseUrl");
    expect(issue({ timeoutMs: "30000" })).toContain("timeoutMs");
    expect(issue({ monthlyLimitAud: "10" })).toContain("monthlyLimitAud");
    expect(issue({ fxRateToAud: "" })).toContain("fxRateToAud");
    expect(issue({ capabilities: [{ ...capability, retentionDays: "" }] })).toContain("capabilities.0.retentionDays");
    expect(issue({ capabilities: [{ ...capability, responseMapping: "[1]" }] })).toContain("capabilities.0.responseMapping");
  });

  it("accepts only bare public hostnames as destinations", () => {
    const host = (h: string) => setAllowedHostSchema.safeParse({ organisationId: ORG, host: h, allowed: true }).success;
    expect(host("API.Acme-Data.com.au")).toBe(true);
    for (const bad of ["https://api.acme.com", "api.acme.com:8443", "api.acme.com/v1", "10.0.0.1", "*.acme.com", "localhost"]) {
      expect(host(bad), bad).toBe(false);
    }
    expect(isUuid(ORG)).toBe(true);
    expect(isUuid("../etc")).toBe(false);
  });
});

describe("money (AUD micros)", () => {
  it("parses dollar strings exactly and formats provider-sized amounts", () => {
    expect(audToMicros("12.5")).toBe(12_500_000);
    expect(audToMicros("$0.032")).toBe(32_000);
    expect(audToMicros("0.1234567")).toBeNull();
    expect(audToMicros("-1")).toBeNull();
    expect(audToMicros("1e3")).toBeNull();
    expect(formatAudMicros(32_000)).toBe("$0.032");
    expect(formatAudMicros(128_000)).toBe("$0.128");
    expect(formatAudMicros(1_234_567_890)).toBe("$1,234.57");
    expect(formatAudMicros(999_995)).toBe("$0.9999");
    expect(formatAudMicros(1_999_999)).toBe("$2.00");
    expect(formatAudMicros(null)).toBe("—");
    expect(microsToAudInput(12_500_000)).toBe("12.5");
    expect(microsToAudInput(32_000)).toBe("0.032");
    for (const v of ["0", "0.000001", "7", "19.99", "123456.789"]) expect(microsToAudInput(audToMicros(v)!)).toBe(v);
  });
});

describe("coverage aggregation", () => {
  const cell = (state: string, industry_key: string, n: number, syn: number, sweeps: number, at: string | null): CoverageCell => ({
    state,
    industry_key,
    businesses: n,
    synthetic_businesses: syn,
    sweeps,
    last_swept_at: at,
    last_stop_reason: null,
  });
  const cells = [
    cell("NSW", "plumbing", 0, 63, 2, "2026-12-10T00:00:00Z"),
    cell("NSW", "cafes", 5, 0, 0, null),
    cell("VIC", "plumbing", 0, 40, 1, "2026-12-11T00:00:00Z"),
    cell("ZZ", "plumbing", 1, 0, 1, null),
  ];

  it("totals by state and industry, counting synthetic records separately", () => {
    expect(totalsBy(cells, "state").get("NSW")).toEqual({
      businesses: 68,
      synthetic: 63,
      sweeps: 2,
      segmentsSwept: 1,
      lastSweptAt: "2026-12-10T00:00:00Z",
    });
    expect(totalsBy(cells, "industry_key").get("plumbing")?.lastSweptAt).toBe("2026-12-11T00:00:00Z");
    expect(grandTotal(cells).businesses).toBe(109);
    expect(coverageIndex(cells).get("VIC:plumbing")?.sweeps).toBe(1);
    expect(sweptShare(cells)).toEqual({ swept: 2, total: 160 });
  });
});
