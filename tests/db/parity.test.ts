/**
 * Parity tests: TypeScript mirrors vs. the database (the enforcement point).
 * If any of these fail, a migration and its TypeScript counterpart diverged.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_KEYS, ROLE_PERMISSIONS, ROLE_RANK } from "@/lib/auth/permissions";
import { EVENT_CATALOG } from "@/lib/events/catalog";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { isValidAbn } from "@/lib/identity/abn";
import {
  businessMatchRule,
  businessMatchScore,
  isValidAcn,
  normaliseBusinessName,
  normaliseDomain,
  normalisePhoneAu,
  normaliseStreet,
  tokenJaccard,
  type MatchSide,
} from "@/lib/identity/matching";
import { CAPABILITY_INFO } from "@/lib/providers/capabilities";
import { mockSettingsSchema } from "@/lib/providers/mock/provider";
import { syntheticAbn, syntheticAcn } from "@/lib/providers/mock/world";
import { rngFor } from "@/lib/providers/mock/prng";
import { CAPABILITIES } from "@/lib/providers/types";
import { JOB_HANDLERS } from "@/lib/jobs/registry";
import { AUTOMATION_CONTROL_KEYS } from "@/lib/jobs/types";
import { STATE_MACHINES, statesOf } from "@/lib/state-machines/definitions";
import { CLASSIFICATIONS, eligibilityFor } from "@/lib/intelligence/classification";
import { DEFAULT_SCORING_CONFIG, SCORE_COMPONENTS, scoringConfigSchema } from "@/lib/intelligence/scoring";
import { PROBABILITY_STAGE_KEYS } from "@/lib/intelligence/stages";
import { createTestDatabase, type Db } from "./harness";

let db: Db;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close();
});

describe("state machines", () => {
  it.each(STATE_MACHINES.map((m) => [m.key, m] as const))("%s matches the database", async (_key, machine) => {
    const states = await db.query<{ state: string; is_initial: boolean; is_terminal: boolean }>(
      "select state, is_initial, is_terminal from public.state_machine_states where machine_key = $1 order by state",
      [machine.key],
    );
    expect(states.rows.map((s) => s.state)).toEqual(statesOf(machine));
    expect(states.rows.filter((s) => s.is_initial).map((s) => s.state)).toEqual([...machine.initial].sort());
    expect(states.rows.filter((s) => s.is_terminal).map((s) => s.state)).toEqual([...machine.terminal].sort());

    const transitions = await db.query<{ from_state: string; to_state: string }>(
      "select from_state, to_state from public.state_machine_transitions where machine_key = $1 order by 1, 2",
      [machine.key],
    );
    const expected = machine.transitions
      .map(([from, to]) => ({ from_state: from, to_state: to }))
      .sort((a, b) => a.from_state.localeCompare(b.from_state) || a.to_state.localeCompare(b.to_state));
    expect(transitions.rows).toEqual(expected);
  });

  it("has no database machine without a TypeScript mirror", async () => {
    const r = await db.query<{ key: string }>("select key from public.state_machines order by key");
    expect(r.rows.map((x) => x.key)).toEqual(STATE_MACHINES.map((m) => m.key).sort());
  });
});

describe("RBAC", () => {
  it("permissions match", async () => {
    const r = await db.query<{ key: string }>("select key from public.permissions order by key");
    expect(r.rows.map((x) => x.key)).toEqual([...PERMISSIONS].sort());
  });

  it("roles, ranks and grants match", async () => {
    const roles = await db.query<{ key: string; rank: number }>("select key, rank from public.roles order by key");
    expect(roles.rows).toEqual([...ROLE_KEYS].sort().map((key) => ({ key, rank: ROLE_RANK[key] })));
    for (const role of ROLE_KEYS) {
      const grants = await db.query<{ permission_key: string }>(
        "select permission_key from public.role_permissions where role_key = $1 order by 1",
        [role],
      );
      expect(grants.rows.map((g) => g.permission_key), role).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
  });
});

describe("event catalogue", () => {
  it("event types, versions and entity types match", async () => {
    const r = await db.query<{ event_type: string; current_version: number; entity_type: string }>(
      "select event_type, current_version, entity_type from public.event_types order by event_type",
    );
    // Both sides sorted the same way: the database collation and localeCompare differ on "email." vs "email_campaign.".
    const byType = (a: { event_type: string }, b: { event_type: string }) => a.event_type.localeCompare(b.event_type);
    const expected = Object.entries(EVENT_CATALOG)
      .map(([event_type, def]) => ({ event_type, current_version: def.version, entity_type: def.entityType }))
      .sort(byType);
    expect([...r.rows].sort(byType)).toEqual(expected);
  });
});

describe("job handlers", () => {
  it("every TypeScript handler has an identical database definition and subscriptions", async () => {
    for (const handler of JOB_HANDLERS) {
      const r = await db.query<{
        category: string;
        queue_name: string;
        max_attempts: number;
        backoff_base_seconds: number;
        backoff_max_seconds: number;
        lease_seconds: number;
        control_keys: string[];
        dependency_key: string | null;
      }>(
        `select category, queue_name, max_attempts, backoff_base_seconds, backoff_max_seconds,
                lease_seconds, control_keys, dependency_key
         from public.job_handlers where key = $1`,
        [handler.key],
      );
      const c = handler.config;
      expect(r.rows[0], handler.key).toEqual({
        category: c.category,
        queue_name: c.queue,
        max_attempts: c.maxAttempts,
        backoff_base_seconds: c.backoffBaseSeconds,
        backoff_max_seconds: c.backoffMaxSeconds,
        lease_seconds: c.leaseSeconds,
        control_keys: [...c.controlKeys],
        dependency_key: c.dependencyKey,
      });
      const subs = await db.query<{ event_type: string }>(
        "select event_type from public.event_subscriptions where handler_key = $1 order by 1",
        [handler.key],
      );
      expect(subs.rows.map((s) => s.event_type)).toEqual([...c.subscribesTo].sort());
    }
  });

  it("has no database handler without a TypeScript implementation", async () => {
    const r = await db.query<{ key: string }>("select key from public.job_handlers order by key");
    expect(r.rows.map((x) => x.key)).toEqual(JOB_HANDLERS.map((h) => h.key).sort());
  });
});

describe("automation controls", () => {
  it("control keys match", async () => {
    const r = await db.query<{ key: string }>("select key from public.automation_control_types order by sort_order");
    expect(r.rows.map((x) => x.key)).toEqual([...AUTOMATION_CONTROL_KEYS]);
  });
});

describe("ABN validation", () => {
  const cases = [
    "51 824 753 556", // ATO's published example ABN
    "51824753556",
    "53 004 085 616",
    "51824753557", // checksum broken
    "1234567890", // too short
    "5182475355a",
    "",
    "00000000000",
  ];
  it.each(cases)("SQL and TypeScript agree on %j", async (value) => {
    const r = await db.query<{ ok: boolean }>("select private.is_valid_abn($1) as ok", [value]);
    expect(r.rows[0]!.ok).toBe(isValidAbn(value));
  });
});

describe("discovery reference data", () => {
  it("states and territories match", async () => {
    const r = await db.query<{ code: string; name: string; capital: string }>(
      "select code, name, capital from public.au_states order by sort_order",
    );
    expect(r.rows).toEqual(AU_STATES.map((s) => ({ code: s.code, name: s.name, capital: s.capital })));
  });

  it("industries match", async () => {
    const r = await db.query<{ key: string; name: string; description: string }>(
      "select key, name, description from public.industries order by sort_order",
    );
    expect(r.rows).toEqual(INDUSTRIES.map((i) => ({ key: i.key, name: i.name, description: i.description })));
  });
});

describe("provider capabilities", () => {
  it("capability names and cost categories match", async () => {
    for (const capability of CAPABILITIES) {
      const r = await db.query<{ category: string | null }>("select private.capability_cost_category($1) as category", [
        capability,
      ]);
      expect(r.rows[0]!.category, capability).toBe(CAPABILITY_INFO[capability].costCategory);
    }
    const defaults = await db.query<{ capability: string }>(
      "select capability from private.default_provider_capabilities('mock') order by 1",
    );
    expect(defaults.rows.map((d) => d.capability)).toEqual([...CAPABILITIES].sort());
  });

  it("mock settings defaults match", async () => {
    const r = await db.query<{ v: Record<string, unknown> }>("select private.validate_mock_settings('{}'::jsonb) as v");
    expect(r.rows[0]!.v).toEqual(mockSettingsSchema.parse({}));
  });
});

describe("identity normalisers", () => {
  const names = [
    "Smith & Sons Plumbing Pty Ltd",
    "SMITH AND SONS PLUMBING",
    "O'Brien’s Café",
    "The Co",
    "  Blue   Tap — Plumbing (Parramatta)  ",
    "The Company of the Inc",
    "",
    "123 Auto-Repairs",
  ];
  it.each(names)("business name %j", async (value) => {
    const r = await db.query<{ v: string }>("select private.normalise_business_name($1) as v", [value]);
    expect(r.rows[0]!.v).toBe(normaliseBusinessName(value));
  });

  const phones = [
    "(02) 5550 1234",
    "02 5550 1234",
    "+61 2 5550 1234",
    "+61 (0)2 5550 1234",
    "0061 3 7010 0001",
    "0412 345 678",
    "1300 123 456",
    "13 12 34",
    "+64 9 555 1234",
    "5550 1234",
    "",
    "phone",
  ];
  it.each(phones)("phone %j", async (value) => {
    const r = await db.query<{ v: string | null }>("select private.normalise_phone_au($1) as v", [value]);
    expect(r.rows[0]!.v).toBe(normalisePhoneAu(value));
  });

  const domains = [
    "https://www.bluetap.example/contact?x=1",
    "WWW2.Example-Plumbing.com.au.",
    "http://user@shop.com.au:8080/path",
    "smithplumbing.gmail.com",
    "gmail.com",
    "facebook.com/smithplumbing",
    "not a domain",
    "localhost",
    "",
    "a.b",
  ];
  it.each(domains)("domain %j", async (value) => {
    const r = await db.query<{ v: string | null }>("select private.normalise_domain($1) as v", [value]);
    expect(r.rows[0]!.v).toBe(normaliseDomain(value));
  });

  it.each(["  12 Main   St ", "\t12 MAIN st\n", "", "Shop 3/40 King Street"])("street %j", async (value) => {
    const r = await db.query<{ v: string | null }>("select private.normalise_street($1) as v", [value]);
    expect(r.rows[0]!.v).toBe(normaliseStreet(value));
  });

  const pairs: [string, string][] = [
    ["smith plumbing", "smith plumbing"],
    ["smith auto repairs", "smith auto repair"],
    ["blue tap plumbing gas", "blue tap plumbing"],
    ["glass", "glasses"],
    ["", ""],
    ["a b c", "d e f"],
    ["one two three four five six seven eight", "one"],
  ];
  it.each(pairs)("token jaccard %j vs %j", async (a, b) => {
    const r = await db.query<{ v: string }>("select private.token_jaccard($1, $2)::text as v", [a, b]);
    expect(Number(r.rows[0]!.v)).toBe(tokenJaccard(a, b));
  });

  const side = (o: Partial<MatchSide>): MatchSide => ({
    name: "smith plumbing",
    phone: "+61255501234",
    domain: "smithplumbing.example",
    postcode: "2150",
    street: "12 main street",
    abn: "51824753556",
    ...o,
  });
  const cases: [string, MatchSide, MatchSide][] = [
    ["identical", side({}), side({})],
    ["abn conflict", side({}), side({ abn: "53004085616" })],
    ["name and phone", side({ abn: null }), side({ abn: null, postcode: "2000", domain: null })],
    ["name, domain, postcode", side({ abn: null, phone: null }), side({ abn: null, phone: "+61255509999" })],
    ["name only", side({ abn: null, phone: null, domain: null }), side({ abn: null, phone: null, domain: null, postcode: "2000", street: null })],
    ["near duplicate", side({ phone: null, domain: null, abn: null }), side({ abn: null })],
    ["similar names", side({ name: "smith plumbing gas" }), side({ name: "smith plumbing", phone: null, abn: null })],
    ["null name", side({ name: null }), side({})],
    ["street spacing", side({ street: "12  MAIN street" }), side({ phone: null, domain: null, abn: null })],
  ];
  it.each(cases)("match rule and score: %s", async (_label, a, b) => {
    const r = await db.query<{ rule: string | null; score: string }>(
      `select private.business_match_rule($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as rule,
              private.business_match_score($1, $2, $3, $4, $5, $6, $7, $8, $11, $12, $9, $10)::text as score`,
      [a.name, b.name, a.phone, b.phone, a.domain, b.domain, a.postcode, b.postcode, a.abn, b.abn, a.street, b.street],
    );
    expect(r.rows[0]!.rule).toBe(businessMatchRule(a, b));
    expect(Number(r.rows[0]!.score)).toBe(businessMatchScore(a, b));
  });

  it("ACN validation and synthetic identifiers agree", async () => {
    const rng = rngFor("parity-acn");
    const values = ["000 000 019", "000000019", "004085616", "004085617", "12345678", "", "abcdefghi"];
    for (let i = 0; i < 20; i += 1) values.push(syntheticAcn(rng));
    for (const value of values) {
      const r = await db.query<{ ok: boolean }>("select private.is_valid_acn($1) as ok", [value]);
      expect(r.rows[0]!.ok, value).toBe(isValidAcn(value));
    }
    for (let i = 0; i < 20; i += 1) {
      const abn = syntheticAbn(syntheticAcn(rng));
      const r = await db.query<{ ok: boolean }>("select private.is_valid_abn($1) as ok", [abn]);
      expect(r.rows[0]!.ok, abn).toBe(true);
      expect(isValidAbn(abn)).toBe(true);
    }
  });
});

describe("review intelligence and scoring", () => {
  it("classifications and their eligibility match", async () => {
    const classes = await db.query<{ c: string[] }>("select private.review_classifications() as c");
    expect(classes.rows[0]!.c).toEqual([...CLASSIFICATIONS]);
    for (const classification of CLASSIFICATIONS) {
      const r = await db.query<{ e: string }>("select private.classification_eligibility($1) as e", [classification]);
      expect(r.rows[0]!.e, classification).toBe(eligibilityFor(classification));
    }
  });

  it("probability stages and score components match", async () => {
    const r = await db.query<{ stages: string[]; components: string[] }>(
      "select private.probability_stages() as stages, private.score_components() as components",
    );
    expect(r.rows[0]!.stages).toEqual([...PROBABILITY_STAGE_KEYS]);
    expect(r.rows[0]!.components).toEqual([...SCORE_COMPONENTS]);
  });

  it("default scoring config matches", async () => {
    const r = await db.query<{ c: unknown }>("select private.default_scoring_config() as c");
    expect(r.rows[0]!.c).toEqual(DEFAULT_SCORING_CONFIG);
    expect(scoringConfigSchema.safeParse(r.rows[0]!.c).success).toBe(true);
  });

  it("scoring config validation accepts and rejects alike", async () => {
    const d = DEFAULT_SCORING_CONFIG;
    const cases: [string, unknown][] = [
      ["defaults", d],
      ["all weights zero", { ...d, weights: Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, 0])) }],
      ["weight above 100", { ...d, weights: { ...d.weights, compliance_status: 101 } }],
      ["fractional weight", { ...d, weights: { ...d.weights, compliance_status: 5.5 } }],
      ["weight as text", { ...d, weights: { ...d.weights, compliance_status: "10" } }],
      ["unknown top-level key", { ...d, bonus: 1 }],
      ["missing stage prior", { ...d, priors: { ...d.priors, payment: undefined } }],
      ["zero prior", { ...d, priors: { ...d.priors, payment: { alpha: 0, beta: 1 } } }],
      ["fractional prior", { ...d, priors: { ...d.priors, payment: { alpha: 0.5, beta: 0.5 } } }],
      ["extra prior key", { ...d, priors: { ...d.priors, payment: { alpha: 1, beta: 1, gamma: 1 } } }],
      ["known industry", { ...d, industry_suitability: { default: 50, by_industry: { [INDUSTRIES[0]!.key]: 80 } } }],
      ["unknown industry", { ...d, industry_suitability: { default: 50, by_industry: { astronauts: 80 } } }],
      ["fractional price", { ...d, economics: { ...d.economics, price_per_case_cents: 250.5 } }],
      ["fractional messages", { ...d, economics: { ...d.economics, expected_messages: 2.5 } }],
      ["negative cost", { ...d, economics: { ...d.economics, email_cost_micros: -1 } }],
      ["cost above the cap", { ...d, economics: { ...d.economics, check_cost_micros: 1_000_000_000_001 } }],
      ["tiny full cases", { ...d, references: { ...d.references, full_cases: 0.05 } }],
      ["zero size reference", { ...d, references: { ...d.references, size_reviews: 0 } }],
      ["weak shrinkage", { ...d, shrinkage_strength: 0.5 }],
      ["strong shrinkage", { ...d, shrinkage_strength: 1000 }],
    ];
    for (const [label, config] of cases) {
      const json = JSON.stringify(config);
      const zod = scoringConfigSchema.safeParse(JSON.parse(json)).success;
      let sql = true;
      try {
        await db.query("select private.validate_scoring_config($1::jsonb)", [json]);
      } catch {
        sql = false;
      }
      expect(sql, label).toBe(zod);
    }
  });
});
