/**
 * Review intelligence, end to end on PGlite with the real job handlers and
 * the mock provider: licensed retrieval, sample vs complete datasets,
 * observations, the versioned assessor, indicators, human verification,
 * immutability, merges, retention and the automatic sweep.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classificationLabel, eligibilityFor } from "@/lib/intelligence/classification";
import { createReviewFetchPageHandler } from "@/lib/jobs/handlers/review-fetch-page";
import type { JobHandler } from "@/lib/jobs/types";
import { ALL_TEMPLATES, syntheticReviewText } from "@/lib/providers/mock/reviews";
import { resolveBusinessDataProvider } from "@/lib/providers/registry";
import { drainJobs, setMockSettings, userQuery } from "./discovery-helpers";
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
import { analyseBulk, count, requestAnalysis, seedBusinesses, type SeededBusiness } from "./intelligence-helpers";
import { testRegistry } from "./test-handlers";

let db: Db;
let ownerId: string;
let orgId: string;
let businesses: SeededBusiness[];
let q: ReturnType<typeof userQuery>;

beforeEach(async () => {
  db = await createTestDatabase();
  ({ userId: ownerId, orgId } = await createOrgWithOwner(db));
  await resumeAllControls(db, orgId);
  q = userQuery(db, ownerId);
  businesses = await seedBusinesses(db, ownerId, orgId);
});

afterEach(async () => {
  await db.close();
});

const SCENARIO_BY_TEXT = new Map(ALL_TEMPLATES.map((t) => [syntheticReviewText(t), t.scenario]));

const pickBusiness = (predicate: (b: SeededBusiness) => boolean) => {
  const b = businesses.find(predicate);
  if (!b) throw new Error("No seeded business matches the test's needs.");
  return b;
};

async function retrieval(id: string) {
  const r = await db.query<{
    status: string;
    completeness: string | null;
    pages_fetched: number;
    reviews_returned: number;
    reviews_new: number;
    reviews_changed: number;
    reported_review_count: number | null;
    cost_micros: string;
    error: string | null;
  }>("select * from public.review_retrievals where id = $1", [id]);
  return r.rows[0]!;
}

describe("review retrieval and assessment", () => {
  it("retrieves, stores, assesses and summarises a complete listing", async () => {
    const b = pickBusiness((x) => x.review_count >= 11 && x.review_count <= 40);
    const requested = await requestAnalysis(db, ownerId, b.id);
    expect(requested.outcome).toBe("queued");
    await drainJobs(db);

    const r = await retrieval(requested.retrieval_id!);
    expect(r).toMatchObject({ status: "completed", completeness: "complete", reviews_returned: b.review_count });
    expect(r.pages_fetched).toBe(Math.ceil(b.review_count / 10));
    expect(Number(r.cost_micros)).toBe(r.pages_fetched * 25_000);

    const reviews = await db.query<{
      review_text: string | null;
      rating: number;
      is_synthetic: boolean;
      days: number;
      classification: string;
      eligibility: string;
      potential_violation: boolean;
      assessor_key: string;
      assessor_version: string;
      input_sha256: string;
      content_sha256: string;
    }>(
      `select c.review_text, c.rating, c.is_synthetic, extract(day from c.retain_until - now())::int as days, c.content_sha256,
              a.classification, a.eligibility, a.potential_violation, a.assessor_key, a.assessor_version, a.input_sha256
       from public.review_cache c join public.review_assessments a on a.id = c.current_assessment_id
       where c.business_id = $1`,
      [b.id],
    );
    expect(reviews.rows).toHaveLength(b.review_count);
    for (const row of reviews.rows) {
      expect(row.is_synthetic).toBe(true);
      expect(row.days).toBeGreaterThanOrEqual(29); // the licence's 30-day retention
      expect(row).toMatchObject({ assessor_key: "rules", assessor_version: "1.1.0", input_sha256: row.content_sha256 });
      // The assessor reproduces the scenario each synthetic text was written for,
      // except that a 4 or 5 star review is never a case.
      const scenario = SCENARIO_BY_TEXT.get(row.review_text)!;
      const expected = row.rating >= 4 && eligibilityFor(scenario) !== "not_eligible" ? "no_identifiable_violation" : scenario;
      expect(row.classification, `${row.rating} stars: ${row.review_text ?? "rating only"}`).toBe(expected);
      expect(row.potential_violation).toBe(row.eligibility === "potentially_eligible");
    }

    const ind = (
      await db.query<{
        retrieved_count: number;
        reported_review_count: number;
        dataset: string;
        stars: number;
        negative_count: number;
        negative_share: string | null;
        assessed_count: number;
        flagged_count: number;
        confirmed_count: number;
      }>(
        `select *, star_1 + star_2 + star_3 + star_4 + star_5 as stars
         from public.business_review_indicators where business_id = $1`,
        [b.id],
      )
    ).rows[0]!;
    expect(ind).toMatchObject({
      retrieved_count: b.review_count,
      reported_review_count: b.review_count,
      dataset: "complete",
      stars: b.review_count,
      assessed_count: b.review_count,
      confirmed_count: 0,
    });
    expect(ind.flagged_count).toBe(reviews.rows.filter((x) => x.eligibility === "potentially_eligible").length);
    expect(Number(ind.negative_share)).toBeCloseTo(ind.negative_count / b.review_count, 4);

    const events = await db.query<{ event_type: string }>(
      "select event_type from public.domain_events where event_type like 'review.%' order by seq",
    );
    expect(events.rows.map((e) => e.event_type)).toEqual([
      "review.analysis_requested",
      "review.retrieval_finished",
      "review.assessment_completed",
    ]);
    expect(await count(db, "select count(*) as n from public.audit_logs where action = 'review.analysis_requested'")).toBe(1);

    // Fresh data is not paid for twice; a forced re-run adds nothing new and keeps assessments.
    expect((await requestAnalysis(db, ownerId, b.id)).outcome).toBe("fresh");
    const again = await requestAnalysis(db, ownerId, b.id, true);
    expect(again.outcome).toBe("queued");
    await drainJobs(db);
    expect(await retrieval(again.retrieval_id!)).toMatchObject({ status: "completed", reviews_new: 0, reviews_changed: 0 });
    expect(await count(db, "select count(*) as n from public.review_assessments where business_id = $1", [b.id])).toBe(
      b.review_count,
    );
  });

  it("labels a provider sample as a sample and never extrapolates it", async () => {
    const big = pickBusiness((x) => x.review_count > 40);
    const requested = await requestAnalysis(db, ownerId, big.id);
    await drainJobs(db);
    expect(await retrieval(requested.retrieval_id!)).toMatchObject({
      status: "completed",
      completeness: "sample",
      reviews_returned: 40,
      reported_review_count: big.review_count,
    });
    const ind = (await db.query("select * from public.business_review_indicators where business_id = $1", [big.id]))
      .rows[0] as Record<string, unknown>;
    expect(ind).toMatchObject({ dataset: "sample", retrieved_count: 40, reported_review_count: big.review_count });
    // Nothing is inferred about reviews a sample did not include.
    expect(await count(db, "select count(*) as n from public.review_observations where observation = 'not_returned'")).toBe(0);

    // A page limit below the listing's size also yields a sample.
    await db.query(
      "insert into public.system_settings (organisation_id, key, value) values ($1, 'review_analysis.max_pages', '1')",
      [orgId],
    );
    const small = pickBusiness((x) => x.review_count > 10 && x.review_count <= 40);
    const r2 = await requestAnalysis(db, ownerId, small.id);
    await drainJobs(db);
    expect(await retrieval(r2.retrieval_id!)).toMatchObject({ completeness: "sample", reviews_returned: 10, pages_fetched: 1 });
  });

  it("records reviews a complete listing did not return as not returned, never as removed", async () => {
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 40);
    await requestAnalysis(db, ownerId, b.id);
    await drainJobs(db);
    await setMockSettings(db, orgId, { missing_review_rate: 1 });
    const second = await requestAnalysis(db, ownerId, b.id, true);
    await drainJobs(db);
    expect(await retrieval(second.retrieval_id!)).toMatchObject({ status: "completed", completeness: "complete", reviews_returned: 0 });

    const rows = await db.query<{ last_observation: string; current_assessment_id: string | null }>(
      "select last_observation, current_assessment_id from public.review_cache where business_id = $1",
      [b.id],
    );
    expect(rows.rows).toHaveLength(b.review_count); // still stored
    expect(rows.rows.every((x) => x.last_observation === "not_returned" && x.current_assessment_id !== null)).toBe(true);
    expect(
      await count(db, "select count(*) as n from public.review_observations where retrieval_id = $1 and observation = 'not_returned'", [
        second.retrieval_id,
      ]),
    ).toBe(b.review_count);
  });

  it("re-assesses a review whose text changed and keeps the earlier assessment as history", async () => {
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 10);
    await requestAnalysis(db, ownerId, b.id);
    await drainJobs(db);

    // A provider whose first review was edited since the last fetch.
    const editing = createReviewFetchPageHandler({
      deploymentLive: () => false,
      resolveProvider: (runtime, mode) => {
        const real = resolveBusinessDataProvider(runtime, mode);
        const getBusinessReviews: typeof real.getBusinessReviews = async (...args) => {
          const response = await real.getBusinessReviews(...args);
          if (response.kind !== "ok") return response;
          const items = response.data.items.map((item) =>
            item.provider_review_id.endsWith("#r0")
              ? { ...item, rating: 1, text: "[Synthetic review] Unless you pay me back I will post more one star reviews." }
              : item,
          );
          return { ...response, data: { ...response.data, items } };
        };
        return new Proxy(real, {
          get(target, prop) {
            if (prop === "getBusinessReviews") return getBusinessReviews;
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });
      },
    });
    const registry = new Map(testRegistry);
    registry.set(editing.key, editing as JobHandler<unknown>);
    const again = await requestAnalysis(db, ownerId, b.id, true);
    await drainJobs(db, { registry });

    expect(await retrieval(again.retrieval_id!)).toMatchObject({ status: "completed", reviews_changed: 1, reviews_new: 0 });
    const history = await db.query<{ classification: string; is_current: boolean }>(
      `select a.classification, c.current_assessment_id = a.id as is_current
       from public.review_cache c join public.review_assessments a on a.review_id = c.id
       where c.business_id = $1 and c.provider_review_id like '%#r0' order by a.assessed_at`,
      [b.id],
    );
    expect(history.rows).toHaveLength(2);
    expect(history.rows[1]).toEqual({ classification: "potential_extortion", is_current: true });
    expect(history.rows[0]!.is_current).toBe(false);
  });

  it("refuses retrieval the provider's licence does not permit, and stops if the licence changes", async () => {
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 40);
    const setCapability = (sql: string) =>
      db.query(
        `update public.provider_capabilities set ${sql}
         where capability = 'get_business_reviews'
           and provider_config_id = (select id from public.provider_configs where organisation_id = $1 and key = 'mock')`,
        [orgId],
      );

    await setCapability("permitted_uses = array['display']");
    const e1 = await expectSqlState(requestAnalysis(db, ownerId, b.id), "23514");
    expect(e1.message).toMatch(/does not permit analysing/);

    await setCapability("permitted_uses = array['display','analysis'], may_store = false");
    const e2 = await expectSqlState(requestAnalysis(db, ownerId, b.id), "23514");
    expect(e2.message).toMatch(/does not allow storing reviews/);

    // Permitted at request time, withdrawn before the fetch.
    await setCapability("may_store = true");
    const queued = await requestAnalysis(db, ownerId, b.id);
    await setCapability("permitted_uses = array['display']");
    await drainJobs(db);
    expect(await retrieval(queued.retrieval_id!)).toMatchObject({ status: "failed" });
    expect(await count(db, "select count(*) as n from public.review_cache")).toBe(0);
    expect(await count(db, "select count(*) as n from public.exception_records where category = 'review.retrieval_failed'")).toBe(1);
  });

  it("enforces permissions on analysis and reading", async () => {
    const viewer = await createUser(db, "viewer@example.com");
    await addMember(db, orgId, viewer, "viewer");
    const sales = await createUser(db, "sales@example.com");
    await addMember(db, orgId, sales, "sales");
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 40);
    await expectSqlState(requestAnalysis(db, sales, b.id), "42501");
    await expectSqlState(userQuery(db, viewer)("select public.get_business_review_intelligence($1)", [b.id]), "42501");
    await requestAnalysis(db, ownerId, b.id);
    await drainJobs(db);
    // Sales may read reviews; viewers see none (RLS).
    expect(await userQuery(db, sales)("select id from public.review_cache")).toHaveLength(b.review_count);
    expect(await userQuery(db, viewer)("select id from public.review_cache")).toEqual([]);
  });
});

describe("human verification", () => {
  async function flaggedAssessment(): Promise<{ id: string; business_id: string; classification: string }> {
    await analyseBulk(db, ownerId, orgId, 12);
    const r = await db.query<{ id: string; business_id: string; classification: string }>(
      `select a.id, a.business_id, a.classification from public.review_assessments a
       join public.review_cache c on c.current_assessment_id = a.id
       where a.eligibility = 'potentially_eligible' order by a.assessed_at, a.id limit 1`,
    );
    expect(r.rows.length).toBe(1);
    return r.rows[0]!;
  }

  it("lets a reviewer confirm or correct an assessment, with audit and events", async () => {
    const ops = await createUser(db, "ops@example.com");
    await addMember(db, orgId, ops, "operations");
    const sales = await createUser(db, "sales@example.com");
    await addMember(db, orgId, sales, "sales");
    const a = await flaggedAssessment();

    // The verification queue lists flags awaiting a person.
    const queue = await q<{ r: { rows: { id: string; verification_status: string; business: { id: string } }[] } }>(
      "select public.list_review_assessments($1, '{\"queue\":\"verification\"}'::jsonb, 200) as r",
      [orgId],
    );
    expect(queue[0]!.r.rows.some((x) => x.id === a.id)).toBe(true);
    expect(queue[0]!.r.rows.every((x) => x.verification_status === "unverified")).toBe(true);

    await expectSqlState(userQuery(db, sales)("select public.verify_review_assessment($1, 'confirm')", [a.id]), "42501");
    await userQuery(db, ops)("select public.verify_review_assessment($1, 'confirm', null, 'Checked against the text.')", [a.id]);
    let row = (await db.query("select * from public.review_assessments where id = $1", [a.id])).rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ verification_status: "confirmed", verified_classification: a.classification, verified_by: ops });
    expect(await count(db, "select confirmed_count as n from public.business_review_indicators where business_id = $1", [a.business_id])).toBe(1);

    await expectSqlState(userQuery(db, ops)("select public.verify_review_assessment($1, 'confirm')", [a.id]), "23514");
    await expectSqlState(
      userQuery(db, ops)("select public.verify_review_assessment($1, 'correct', 'genuine_customer_complaint', 'short')", [a.id]),
      "22023",
    );
    await expectSqlState(
      userQuery(db, ops)("select public.verify_review_assessment($1, 'correct', 'not_a_class', 'Long enough note here')", [a.id]),
      "22023",
    );
    await userQuery(db, ops)(
      "select public.verify_review_assessment($1, 'correct', 'genuine_customer_complaint', 'A genuine experience, not a policy breach.')",
      [a.id],
    );
    row = (await db.query("select * from public.review_assessments where id = $1", [a.id])).rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({
      verification_status: "corrected",
      verified_classification: "genuine_customer_complaint",
      verified_eligibility: "not_eligible",
      classification: a.classification, // the assessor's output is kept as it was
    });
    expect(await count(db, "select count(*) as n from public.audit_logs where action = 'review.assessment_verified'")).toBe(2);
    expect(await count(db, "select count(*) as n from public.domain_events where event_type = 'review.assessment_verified'")).toBe(2);
    expect(classificationLabel(String(row.verified_classification))).toBe("Genuine customer complaint");
  });

  it("keeps assessor output immutable and eligibility tied to the classification", async () => {
    const a = await flaggedAssessment();
    await expectSqlState(db.query(
        `update public.review_assessments
         set classification = case when classification = 'harassment' then 'threatening_content' else 'harassment' end
         where id = $1`,
        [a.id],
      ), "42501");
    await expectSqlState(db.query(
        "update public.review_assessments set confidence = case when confidence = 'high' then 'low' else 'high' end where id = $1",
        [a.id],
      ), "42501");
    // Even a privileged writer cannot make a genuine complaint eligible.
    await expectSqlState(
      db.query(
        `update public.review_assessments
         set verification_status = 'corrected', verified_classification = 'genuine_customer_complaint',
             verified_eligibility = 'potentially_eligible', verified_at = now()
         where id = $1`,
        [a.id],
      ),
      "23514",
    );
    // Nothing goes back to unverified.
    await db.query(
      `update public.review_assessments set verification_status = 'confirmed', verified_classification = classification,
         verified_eligibility = eligibility, verified_at = now() where id = $1`,
      [a.id],
    );
    await expectSqlState(
      db.query(
        `update public.review_assessments set verification_status = 'unverified', verified_classification = null,
           verified_eligibility = null, verified_at = null where id = $1`,
        [a.id],
      ),
      "RQ001",
    );
  });

  it("rejects malformed assessor output in the database as well", async () => {
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 40);
    await requestAnalysis(db, ownerId, b.id);
    await drainJobs(db);
    const review = (
      await db.query<{ id: string; content_sha256: string; organisation_id: string }>(
        "select id, content_sha256, organisation_id from public.review_cache where business_id = $1 limit 1",
        [b.id],
      )
    ).rows[0]!;
    await db.query("update public.review_cache set current_assessment_id = null where id = $1", [review.id]);
    // A leased job, as the worker would hold while recording.
    const jobId = (
      await db.query<{ id: string }>(
        "select private.create_job($1, 'review.assess', $2::jsonb, 'manual-test', gen_random_uuid()) as id",
        [orgId, JSON.stringify({ business_id: b.id })],
      )
    ).rows[0]!.id;
    const claimed = await asService(db, (tx) =>
      tx.query<{ job_id: string; lease_token: string }>("select job_id, lease_token from public.claim_jobs('jobs_default', 50, 'test')"),
    );
    const lease = claimed.rows.find((x) => x.job_id === jobId)!.lease_token;
    const call = (items: unknown[]) =>
      asService(db, (tx) =>
        tx.query<{ r: { recorded: number; skipped: number } }>(
          "select public.record_review_assessments($1, $2, $3, 'rules', '1.0.0', $4::jsonb) as r",
          [b.id, jobId, lease, JSON.stringify(items)],
        ),
      );
    const record = (assessment: Record<string, unknown>) => call([{ input_sha256: review.content_sha256, assessment }]);
    const valid = {
      review_id: review.id,
      classification: "genuine_customer_complaint",
      secondary_classifications: [],
      sentiment: "negative",
      complaint_category: "other",
      potential_violation: false,
      eligibility: "not_eligible",
      evidence_availability: "none",
      evidence: [],
      confidence: "low",
      required_verification: "none",
      review_age_days: 3,
      reasons: ["Test"],
    };
    await expectSqlState(record({ ...valid, eligibility: "potentially_eligible", potential_violation: true }), "22023");
    await expectSqlState(record({ ...valid, extra: true }), "22023");
    await expectSqlState(record({ ...valid, evidence: [{ rule: "x.y", label: "Out of range", start: 0, end: 100000 }] }), "22023");
    // A stale input hash (the text changed after the batch was read) is skipped, not recorded.
    const stale = await call([{ input_sha256: "0".repeat(64), assessment: valid }]);
    expect(stale.rows[0]!.r).toMatchObject({ recorded: 0, skipped: 1 });
    const ok = await record(valid);
    expect(ok.rows[0]!.r.recorded).toBe(1);
    // Without the lease, nothing is recorded.
    await expectSqlState(
      asService(db, (tx) =>
        tx.query("select public.record_review_assessments($1, $2, gen_random_uuid(), 'rules', '1.0.0', '[]'::jsonb)", [b.id, jobId]),
      ),
      "RQ004",
    );
  });
});

describe("lifecycle", () => {
  it("moves reviews to the kept record when businesses merge", async () => {
    const [keep, merge] = businesses.filter((x) => x.review_count >= 3 && x.review_count <= 40);
    await requestAnalysis(db, ownerId, keep!.id);
    await requestAnalysis(db, ownerId, merge!.id);
    await drainJobs(db);
    await q("select public.merge_businesses($1, $2, 'Same business listed twice')", [keep!.id, merge!.id]);
    expect(await count(db, "select count(*) as n from public.review_cache where business_id = $1", [keep!.id])).toBe(
      keep!.review_count + merge!.review_count,
    );
    expect(await count(db, "select count(*) as n from public.review_cache where business_id = $1", [merge!.id])).toBe(0);
    expect(await count(db, "select count(*) as n from public.review_assessments where business_id = $1", [merge!.id])).toBe(0);
    expect(await count(db, "select count(*) as n from public.business_review_indicators where business_id = $1", [merge!.id])).toBe(0);
    expect(await count(db, "select retrieved_count as n from public.business_review_indicators where business_id = $1", [keep!.id])).toBe(
      keep!.review_count + merge!.review_count,
    );
  });

  it("purges reviews and their assessments when the licence's retention ends", async () => {
    const b = pickBusiness((x) => x.review_count >= 3 && x.review_count <= 40);
    await requestAnalysis(db, ownerId, b.id);
    await drainJobs(db);
    await db.query("update public.review_cache set retain_until = now() - interval '1 minute' where business_id = $1", [b.id]);
    const result = await db.query<{ r: { reviews_expired: number } }>("select private.run_maintenance() as r");
    expect(result.rows[0]!.r.reviews_expired).toBe(b.review_count);
    expect(await count(db, "select count(*) as n from public.review_assessments where business_id = $1", [b.id])).toBe(0);
    expect(await count(db, "select count(*) as n from public.review_observations")).toBe(0);
    const ind = (await db.query("select retrieved_count, dataset from public.business_review_indicators where business_id = $1", [b.id]))
      .rows[0];
    expect(ind).toEqual({ retrieved_count: 0, dataset: "none" });
  });

  it("analyses automatically after discovery only when turned on, within limits and kill switches", async () => {
    expect((await db.query<{ n: number }>("select private.schedule_review_analysis() as n")).rows[0]!.n).toBe(0);
    await db.query(
      `insert into public.system_settings (organisation_id, key, value) values
         ($1, 'review_analysis.auto_on_discovery', 'true'), ($1, 'review_analysis.auto_daily_limit', '5')`,
      [orgId],
    );
    await db.query("update public.automation_controls set is_paused = true where organisation_id = $1 and control_key = 'provider_calls'", [
      orgId,
    ]);
    expect((await db.query<{ n: number }>("select private.schedule_review_analysis() as n")).rows[0]!.n).toBe(0);
    await resumeAllControls(db, orgId);
    expect((await db.query<{ n: number }>("select private.schedule_review_analysis() as n")).rows[0]!.n).toBe(5);
    expect((await db.query<{ n: number }>("select private.schedule_review_analysis() as n")).rows[0]!.n).toBe(0);
    expect(await count(db, "select count(*) as n from public.review_retrievals where trigger = 'discovery'")).toBe(5);
  });

  it("analyses in bulk and reports what it skipped", async () => {
    const first = await analyseBulk(db, ownerId, orgId, 3);
    expect(first).toMatchObject({ queued: 3, considered: 3 });
    const second = await analyseBulk(db, ownerId, orgId, 200, { only_unanalysed: false });
    expect(second.fresh).toBe(3);
    expect(second.queued).toBe(second.considered! - 3);
    await expectSqlState(
      q("select public.request_review_analysis_bulk($1, '{\"state\":\"XX\"}'::jsonb, 5)", [orgId]),
      "22023",
    );
    await expectSqlState(
      q("select public.request_review_analysis_bulk($1, '{\"min_reviews\":\"many\"}'::jsonb, 5)", [orgId]),
      "22023",
    );
  });
});
