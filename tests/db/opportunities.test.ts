/**
 * Opportunity intelligence end to end on PGlite: scoring after assessment,
 * compliance kept apart from commercial scoring (spec §8), human-confirmed
 * eligibility before qualification, lead management, Beta-Binomial
 * estimates (spec §26) and versioned scoring models.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SCORING_CONFIG, SCORE_COMPONENTS } from "@/lib/intelligence/scoring";
import { drainJobs, userQuery } from "./discovery-helpers";
import {
  addMember,
  asService,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  expectSqlState,
  resumeAllControls,
  type Db,
} from "./harness";
import { analyseBulk, count, leasedJob, seedBusinesses } from "./intelligence-helpers";

let db: Db;
let ownerId: string;
let orgId: string;
let q: ReturnType<typeof userQuery>;

beforeEach(async () => {
  db = await createTestDatabase();
  ({ userId: ownerId, orgId } = await createOrgWithOwner(db));
  await resumeAllControls(db, orgId);
  q = userQuery(db, ownerId);
  await seedBusinesses(db, ownerId, orgId);
});

afterEach(async () => {
  await db.close();
});

interface OppRow {
  id: string;
  business_id: string;
  status: string;
  compliance_status: string;
  score: number | null;
  score_flags: string[];
  owner_id: string | null;
  model_version_id: string | null;
}

const opportunities = async () =>
  (await db.query<OppRow>("select * from public.opportunities where organisation_id = $1 order by score desc nulls last, id desc", [orgId])).rows;

const opportunity = async (id: string) =>
  (await db.query<OppRow>("select * from public.opportunities where id = $1", [id])).rows[0]!;

const activeModelId = async () =>
  (
    await db.query<{ id: string }>(
      "select id from public.scoring_model_versions where organisation_id = $1 and status = 'active'",
      [orgId],
    )
  ).rows[0]!.id;

/** The business's current assessments a person has not verified yet that the assessor flagged. */
const flaggedAssessments = async (businessId: string) =>
  (
    await db.query<{ id: string; classification: string }>(
      `select a.id, a.classification from public.review_assessments a
       join public.review_cache c on c.current_assessment_id = a.id
       where a.business_id = $1 and a.eligibility = 'potentially_eligible' and a.verification_status = 'unverified'
       order by a.id`,
      [businessId],
    )
  ).rows;

const confirm = (userId: string, assessmentId: string) =>
  userQuery(db, userId)("select public.verify_review_assessment($1, 'confirm', null, null)", [assessmentId]);

const correct = (userId: string, assessmentId: string) =>
  userQuery(db, userId)(
    "select public.verify_review_assessment($1, 'correct', 'genuine_customer_complaint', 'A genuine experience, not a breach.')",
    [assessmentId],
  );

/** Analyses every seeded business and returns the opportunities that scoring created. */
async function analyseAll(): Promise<OppRow[]> {
  await analyseBulk(db, ownerId, orgId, 200);
  const opps = await opportunities();
  expect(opps.length).toBeGreaterThan(1);
  return opps;
}

describe("scoring", () => {
  it("scores businesses with potential cases after assessment, and only those", async () => {
    const opps = await analyseAll();
    const modelId = await activeModelId();
    const ind = await db.query<{ business_id: string; potential: number; dataset: string; flagged_count: number }>(
      `select business_id, flagged_count + confirmed_count + needs_review_count as potential, dataset, flagged_count
       from public.business_review_indicators where organisation_id = $1`,
      [orgId],
    );
    const byBusiness = new Map(opps.map((o) => [o.business_id, o]));
    expect(ind.rows.some((r) => r.potential === 0)).toBe(true);
    for (const r of ind.rows) {
      const o = byBusiness.get(r.business_id);
      if (r.potential === 0) {
        expect(o, "no opportunity without a potential case").toBeUndefined();
        continue;
      }
      expect(o).toBeDefined();
      expect(o!).toMatchObject({ status: "assessed", compliance_status: "needs_review", model_version_id: modelId });
      expect(o!.score).toBeGreaterThanOrEqual(0);
      expect(o!.score).toBeLessThanOrEqual(100);
      expect(o!.score_flags).toContain("prior_only");
      if (r.flagged_count > 0) expect(o!.score_flags).toContain("unverified_cases");
      expect(o!.score_flags.includes("sample_only")).toBe(r.dataset === "sample");
    }

    const scores = await db.query<{
      components: Record<string, number>;
      expected_costs: Record<string, number>;
      expected_revenue_micros: string;
      expected_contribution_micros: string;
      scorer_version: string;
      compliance_status: string;
    }>("select * from public.opportunity_scores where organisation_id = $1", [orgId]);
    expect(scores.rows).toHaveLength(opps.length);
    for (const s of scores.rows) {
      expect(Object.keys(s.components).sort()).toEqual([...SCORE_COMPONENTS].sort());
      const costs = Object.values(s.expected_costs).reduce((a, b) => a + b, 0);
      expect(Number(s.expected_contribution_micros)).toBe(Number(s.expected_revenue_micros) - costs);
      expect(s).toMatchObject({ scorer_version: "1.0.0", compliance_status: "needs_review" });
    }
    expect(await count(db, "select count(*) as n from public.domain_events where event_type = 'opportunity.identified'")).toBe(
      opps.length,
    );
  });

  it("checks the worker's arithmetic before recording a score", async () => {
    const [o] = await analyseAll();
    const { jobId, lease } = await leasedJob(db, orgId, "opportunity.score", { business_id: o!.business_id });
    const result = {
      score: 50,
      components: Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, 50])),
      probabilities: {},
      expected_cases: 1,
      expected_revenue_micros: 1_000_000,
      expected_costs_micros: { acquisition: 100, negotiation: 100, delivery: 100, monitoring: 100, collection: 100 },
      expected_contribution_micros: 999_500,
      flags: [],
    };
    const record = (r: Record<string, unknown>) =>
      asService(db, (tx) =>
        tx.query("select public.record_opportunity_score($1, $2, $3, $4, '1.0.0', $5::jsonb, '{}'::jsonb)", [
          o!.id,
          jobId,
          lease,
          o!.model_version_id,
          JSON.stringify(r),
        ]),
      );
    await expectSqlState(record({ ...result, expected_contribution_micros: 999_999 }), "22023");
    await expectSqlState(record({ ...result, score: 101 }), "22023");
    await expectSqlState(record({ ...result, flags: ["very_promising"] }), "22023");
    await expectSqlState(record({ ...result, expected_revenue_micros: 1.5 }), "22023");
    await record(result);
    expect((await opportunity(o!.id)).score).toBe(50);
    // At-least-once delivery: the same job records once.
    await record({ ...result, score: 10, components: Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, 10])) });
    expect((await opportunity(o!.id)).score).toBe(50);
  });
});

describe("compliance and qualification", () => {
  it("qualifies only after a person confirms a case, whatever the score", async () => {
    const opps = await analyseAll();
    const o = opps[0]!; // the highest score
    const e = await expectSqlState(q("select public.qualify_opportunity($1, null)", [o.id]), "23514");
    expect(e.message).toMatch(/not compliance-eligible/);
    // The table refuses it too.
    await expectSqlState(db.query("update public.opportunities set status = 'qualified' where id = $1", [o.id]), "23514");

    const [flag] = await flaggedAssessments(o.business_id);
    await confirm(ownerId, flag!.id);
    expect((await opportunity(o.id)).compliance_status).toBe("eligible");
    await q("select public.qualify_opportunity($1, 'Confirmed threat in the review text.')", [o.id]);
    expect(await opportunity(o.id)).toMatchObject({ status: "qualified", owner_id: ownerId });
    expect(await count(db, "select count(*) as n from public.audit_logs where action = 'opportunity.qualified'")).toBe(1);
    await expectSqlState(q("select public.qualify_opportunity($1, null)", [o.id]), "23514");

    // A later correction takes the lead back to assessed, with an exception for staff.
    await correct(ownerId, flag!.id);
    const after = await opportunity(o.id);
    expect(after.status).toBe("assessed");
    expect(after.compliance_status).not.toBe("eligible");
    expect(
      await count(db, "select count(*) as n from public.exception_records where category = 'opportunity.compliance_lost'"),
    ).toBe(1);
    const statuses = await db.query<{ m: { from: string; to: string; reason_code: string | null } }>(
      "select metadata as m from public.domain_events where event_type = 'opportunity.status_changed' order by seq",
    );
    expect(statuses.rows.map((r) => [r.m.from, r.m.to, r.m.reason_code])).toEqual([
      ["assessed", "qualified", null],
      ["qualified", "assessed", "compliance_changed"],
    ]);
  });

  it("treats a business whose only flags were corrected as ineligible", async () => {
    const [o] = await analyseAll();
    for (const a of await flaggedAssessments(o!.business_id)) await correct(ownerId, a.id);
    const after = await opportunity(o!.id);
    // Legal-issue reviews still need a person; otherwise nothing is eligible.
    expect(["ineligible", "needs_review"]).toContain(after.compliance_status);
    expect(after.compliance_status).not.toBe("eligible");
  });

  it("disqualifies merged and re-checks archived businesses", async () => {
    const [a, b] = await analyseAll();
    const [flag] = await flaggedAssessments(a!.business_id);
    await confirm(ownerId, flag!.id);
    await q("select public.qualify_opportunity($1, null)", [a!.id]);
    await q("select public.merge_businesses($1, $2, 'Same business listed twice')", [b!.business_id, a!.business_id]);
    expect(await opportunity(a!.id)).toMatchObject({ status: "disqualified", compliance_status: "ineligible" });
    const merged = (await db.query("select disqualification_code from public.opportunities where id = $1", [a!.id])).rows[0];
    expect(merged).toEqual({ disqualification_code: "duplicate" });
    // The kept business now holds the confirmed review, so it can be qualified.
    expect((await opportunity(b!.id)).compliance_status).toBe("eligible");
    await q("select public.qualify_opportunity($1, null)", [b!.id]);

    await db.query("update public.businesses set status = 'archived' where id = $1", [b!.business_id]);
    expect(await opportunity(b!.id)).toMatchObject({ status: "assessed", compliance_status: "ineligible" });
    await expectSqlState(q("select public.qualify_opportunity($1, null)", [b!.id]), "23514");
  });
});

describe("lead management", () => {
  it("manages owners, next actions, notes, disqualification and reopening", async () => {
    const sales = await createUser(db, "sales@example.com");
    await addMember(db, orgId, sales, "sales");
    const analyst = await createUser(db, "analyst@example.com");
    await addMember(db, orgId, analyst, "analyst");
    const viewer = await createUser(db, "viewer@example.com");
    await addMember(db, orgId, viewer, "viewer");
    const outsider = await createUser(db, "outsider@example.com");

    const [o, other] = await analyseAll();
    await expectSqlState(q("select public.update_lead($1, '{\"next_action\":\"Call\"}'::jsonb)", [o!.id]), "23514");
    const [flag] = await flaggedAssessments(o!.business_id);
    await confirm(ownerId, flag!.id);
    await expectSqlState(userQuery(db, analyst)("select public.qualify_opportunity($1, null)", [o!.id]), "42501");
    await userQuery(db, sales)("select public.qualify_opportunity($1, null)", [o!.id]);
    expect((await opportunity(o!.id)).owner_id).toBe(sales);

    const lead = (changes: Record<string, unknown>, as = ownerId) =>
      userQuery(db, as)("select public.update_lead($1, $2::jsonb)", [o!.id, JSON.stringify(changes)]);
    await expectSqlState(lead({ owner_id: outsider }), "22023");
    await expectSqlState(lead({ score: 100 }), "22023");
    await expectSqlState(lead({ next_action_due_at: "next tuesday" }), "22023");
    await lead({ owner_id: ownerId, next_action: "Call to explain the dispute process", next_action_due_at: "2026-12-14T09:00:00+11:00" });
    expect(
      (await db.query("select owner_id, next_action from public.opportunities where id = $1", [o!.id])).rows[0],
    ).toEqual({ owner_id: ownerId, next_action: "Call to explain the dispute process" });
    await lead({ next_action: "Call to explain the dispute process" }); // no change, no event
    expect(await count(db, "select count(*) as n from public.domain_events where event_type = 'opportunity.lead_updated'")).toBe(1);

    const leads = await q<{ r: { rows: { id: string }[] } }>(
      "select public.list_opportunities($1, '{\"view\":\"leads\",\"owner\":\"me\",\"sort\":\"due\"}'::jsonb, 50) as r",
      [orgId],
    );
    expect(leads[0]!.r.rows.map((r) => r.id)).toEqual([o!.id]);
    await expectSqlState(userQuery(db, viewer)("select public.list_opportunities($1, '{}'::jsonb, 50)", [orgId]), "42501");
    await expectSqlState(q("select public.list_opportunities($1, '{\"sort\":\"profit\"}'::jsonb, 50)", [orgId]), "22023");
    expect(await userQuery(db, viewer)("select id from public.opportunities")).toEqual([]);

    const noteId = (await q<{ id: string }>("select public.add_opportunity_note($1, 'Left a voicemail.') as id", [o!.id]))[0]!.id;
    await expectSqlState(q("select public.add_opportunity_note($1, '   ')", [o!.id]), "22023");
    await expectSqlState(db.query("update public.opportunity_notes set body = 'Edited' where id = $1", [noteId]), "42501");
    await expectSqlState(db.query("update public.opportunity_scores set score = 100 where opportunity_id = $1", [o!.id]), "42501");

    await expectSqlState(q("select public.disqualify_opportunity($1, 'cheap', 'Not a good fit for us')", [other!.id]), "22023");
    await expectSqlState(q("select public.disqualify_opportunity($1, 'not_a_fit', 'short')", [other!.id]), "22023");
    await q("select public.disqualify_opportunity($1, 'not_a_fit', 'Owner said they handle reviews themselves.')", [other!.id]);
    await expectSqlState(q("select public.disqualify_opportunity($1, 'other', 'Second time around here')", [other!.id]), "23514");
    const open = await q<{ r: { rows: { id: string }[] } }>("select public.list_opportunities($1, '{}'::jsonb, 200) as r", [orgId]);
    expect(open[0]!.r.rows.map((r) => r.id)).not.toContain(other!.id);
    await q("select public.reopen_opportunity($1, 'They asked us to call back after all.')", [other!.id]);
    expect((await opportunity(other!.id)).status).toBe("assessed");

    const detail = (await q<{ d: { opportunity: { id: string }; scores: unknown[]; notes: { body: string }[]; cases: unknown[] } }>(
      "select public.get_opportunity_detail($1) as d",
      [o!.id],
    ))[0]!.d;
    expect(detail.opportunity.id).toBe(o!.id);
    expect(detail.scores.length).toBeGreaterThanOrEqual(1);
    expect(detail.notes.map((n) => n.body)).toEqual(["Left a voicemail."]);
    expect(detail.cases.length).toBeGreaterThanOrEqual(1);
  });

  it("pages through opportunities with a keyset cursor", async () => {
    const opps = await analyseAll();
    const seen: string[] = [];
    let cursor: unknown = null;
    for (let i = 0; i < 50; i += 1) {
      const filters = cursor ? { cursor } : {};
      const page: { r: { rows: { id: string; score: number }[]; next_cursor: unknown } }[] = await q(
        "select public.list_opportunities($1, $2::jsonb, 2) as r",
        [orgId, JSON.stringify(filters)],
      );
      seen.push(...page[0]!.r.rows.map((r) => r.id));
      cursor = page[0]!.r.next_cursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(opps.map((o) => o.id)); // score desc, id desc
  });
});

describe("scoring models", () => {
  it("validates drafts, activates a new version and keeps active versions immutable", async () => {
    const ops = await createUser(db, "ops@example.com");
    await addMember(db, orgId, ops, "operations");
    const first = await activeModelId();
    const model = (config: unknown) => JSON.stringify({ name: "Higher planning price", description: null, config });

    await expectSqlState(userQuery(db, ops)("select public.upsert_scoring_model($1, null, $2::jsonb)", [orgId, model(DEFAULT_SCORING_CONFIG)]), "42501");
    const zeroWeights = { ...DEFAULT_SCORING_CONFIG, weights: Object.fromEntries(SCORE_COMPONENTS.map((c) => [c, 0])) };
    await expectSqlState(q("select public.upsert_scoring_model($1, null, $2::jsonb)", [orgId, model(zeroWeights)]), "22023");
    await expectSqlState(
      q("select public.upsert_scoring_model($1, null, $2::jsonb)", [orgId, model({ ...DEFAULT_SCORING_CONFIG, extra: 1 })]),
      "22023",
    );
    const badPrior = { ...DEFAULT_SCORING_CONFIG, priors: { ...DEFAULT_SCORING_CONFIG.priors, payment: { alpha: 0, beta: 1 } } };
    await expectSqlState(q("select public.upsert_scoring_model($1, null, $2::jsonb)", [orgId, model(badPrior)]), "22023");
    const fractionalPrice = {
      ...DEFAULT_SCORING_CONFIG,
      economics: { ...DEFAULT_SCORING_CONFIG.economics, price_per_case_cents: 250.5 },
    };
    await expectSqlState(q("select public.upsert_scoring_model($1, null, $2::jsonb)", [orgId, model(fractionalPrice)]), "22023");

    const config = { ...DEFAULT_SCORING_CONFIG, economics: { ...DEFAULT_SCORING_CONFIG.economics, price_per_case_cents: 30000 } };
    const draft = (await q<{ id: string }>("select public.upsert_scoring_model($1, null, $2::jsonb) as id", [orgId, model(config)]))[0]!.id;
    const v = (await db.query<{ version: number; status: string }>("select version, status from public.scoring_model_versions where id = $1", [draft]))
      .rows[0];
    expect(v).toEqual({ version: 2, status: "draft" });

    await expectSqlState(q("select public.activate_scoring_model($1, 'short')", [draft]), "22023");
    await expectSqlState(userQuery(db, ops)("select public.activate_scoring_model($1, 'Raising the planning price')", [draft]), "42501");
    await q("select public.activate_scoring_model($1, 'Raising the planning price after review.')", [draft]);
    expect(await activeModelId()).toBe(draft);
    expect((await db.query("select status from public.scoring_model_versions where id = $1", [first])).rows[0]).toEqual({ status: "retired" });

    await expectSqlState(q("select public.upsert_scoring_model($1, $2, $3::jsonb)", [orgId, draft, model(config)]), "23514");
    await expectSqlState(db.query("update public.scoring_model_versions set config = '{}'::jsonb where id = $1", [draft]), "23514");
    await expectSqlState(db.query("update public.scoring_model_versions set status = 'active' where id = $1", [first]), "RQ001");
    await expectSqlState(q("select public.activate_scoring_model($1, 'Going back to the old one.')", [first]), "23514");

    expect(await count(db, "select count(*) as n from public.audit_logs where action like 'scoring.model_%'")).toBe(2);
  });

  it("matches the TypeScript defaults exactly", async () => {
    const r = await db.query<{ c: unknown }>("select private.default_scoring_config() as c");
    expect(r.rows[0]!.c).toEqual(DEFAULT_SCORING_CONFIG);
    const seeded = await db.query<{ config: unknown; version: number }>(
      "select config, version from public.scoring_model_versions where organisation_id = $1",
      [orgId],
    );
    expect(seeded.rows).toEqual([{ config: DEFAULT_SCORING_CONFIG, version: 1 }]);
  });
});

describe("hourly sweep", () => {
  it("scores businesses with no opportunity yet, once an hour", async () => {
    await analyseAll();
    const total = await count(db, "select count(*) as n from public.opportunities");
    await db.query("delete from public.opportunities");
    expect((await db.query<{ n: number }>("select private.hourly_intelligence_sweep() as n")).rows[0]!.n).toBe(1);
    expect((await db.query<{ n: number }>("select private.hourly_intelligence_sweep() as n")).rows[0]!.n).toBe(1);
    expect(await count(db, "select count(*) as n from public.domain_events where event_type like 'statistics.%'")).toBe(0);
    await drainJobs(db);
    expect(await count(db, "select count(*) as n from public.opportunities")).toBe(total);
  });
});
