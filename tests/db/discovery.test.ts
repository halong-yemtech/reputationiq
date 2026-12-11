/**
 * Discovery engine, end to end on PGlite with the real job handlers and the
 * mock provider: campaigns, paged runs, deduplication, costs and budgets,
 * rate limits, circuit breaking and failover, freshness, checkpoints,
 * scheduling, merging, refresh, retention and the provider security rules.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDiscoveryFetchPageHandler } from "@/lib/jobs/handlers/discovery-fetch-page";
import type { JobHandler } from "@/lib/jobs/types";
import { resolveBusinessDataProvider } from "@/lib/providers/registry";
import {
  createCampaign,
  createHttpProvider,
  drainJobs,
  getRun,
  providerId,
  setMockSettings,
  startRun,
  userQuery,
  workOnce,
} from "./discovery-helpers";
import {
  addMember,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  expectSqlState,
  resumeAllControls,
  type Db,
} from "./harness";
import { testRegistry } from "./test-handlers";

let db: Db;
let ownerId: string;
let orgId: string;
let q: ReturnType<typeof userQuery>;

beforeEach(async () => {
  db = await createTestDatabase();
  ({ userId: ownerId, orgId } = await createOrgWithOwner(db));
  await resumeAllControls(db, orgId);
  q = userQuery(db, ownerId);
});

afterEach(async () => {
  await db.close();
});

const count = async (sql: string, params: unknown[] = []) =>
  Number((await db.query<{ n: string | number }>(sql, params)).rows[0]!.n);

describe("discovery runs", () => {
  it("runs a campaign end to end: paged fetches, deduplication, costs, coverage and events", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId);
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db);

    const run = await getRun(db, runId);
    expect(run.status).toBe("completed");
    expect(run.pages_fetched).toBe(4);
    expect(run.businesses_seen).toBe(run.businesses_new + run.businesses_matched + run.businesses_filtered);
    expect(run.businesses_matched).toBeGreaterThan(0); // duplicate listings and page overlap
    expect(run.candidates_created).toBeGreaterThan(0); // near duplicates queued for people
    expect(run.cost_micros).toBe(4 * 32_000);

    // One business per new listing, all flagged synthetic.
    expect(await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId])).toBe(
      run.businesses_new,
    );
    expect(await count("select count(*) as n from public.businesses where not is_synthetic")).toBe(0);

    // Every duplicate listing either resolved to its base listing's business,
    // or is waiting for a person to decide against it.
    const dups = await db.query<{ value: string; business_id: string; base_business: string; queued: boolean }>(`
      select d.value, d.business_id, b.business_id as base_business,
             exists (select 1 from public.business_match_candidates c
                     where c.status = 'pending'
                       and least(c.business_id, c.candidate_business_id) = least(d.business_id, b.business_id)
                       and greatest(c.business_id, c.candidate_business_id) = greatest(d.business_id, b.business_id)) as queued
      from public.business_identifiers d
      join public.business_identifiers b on b.kind = 'provider_id' and b.value = left(d.value, -2)
      where d.kind = 'provider_id' and d.value like '%:d'`);
    expect(dups.rows.length).toBeGreaterThan(0);
    for (const d of dups.rows) expect(d.business_id === d.base_business || d.queued, d.value).toBe(true);

    // Costs and usage are tracked per request and in the cost ledger.
    expect(await count("select count(*) as n from public.provider_requests where status = 'ok' and discovery_run_id = $1", [runId])).toBe(4);
    expect(
      await count(
        "select sum(amount_micros) as n from public.cost_events where organisation_id = $1 and category_key = 'discovery_api' and is_synthetic",
        [orgId],
      ),
    ).toBe(128_000);
    expect(await count("select sum(request_count) as n from public.provider_usage_daily where organisation_id = $1", [orgId])).toBe(4);

    // Coverage and events.
    const coverage = await q<{ cells: { state: string; industry_key: string; synthetic_businesses: number; sweeps: number }[] }>(
      "select public.get_discovery_coverage($1) as cells",
      [orgId],
    );
    const cell = (coverage[0]!.cells as unknown as { cells: { state: string; industry_key: string; synthetic_businesses: number; sweeps: number }[] }).cells.find(
      (c) => c.state === "NSW" && c.industry_key === "plumbing",
    );
    expect(cell).toMatchObject({ synthetic_businesses: run.businesses_new, sweeps: 1 });
    const events = await db.query<{ event_type: string; n: string }>(
      "select event_type, count(*) as n from public.domain_events where organisation_id = $1 group by 1",
      [orgId],
    );
    const byType = Object.fromEntries(events.rows.map((e) => [e.event_type, Number(e.n)]));
    expect(byType["discovery.run_started"]).toBe(1);
    expect(byType["discovery.run_finished"]).toBe(1);
    expect(byType["business.discovered"]).toBe(run.businesses_new);
    expect(byType["business.match_suggested"]).toBe(run.candidates_created);
  });

  it("does not pay twice for a fresh sweep, and a forced re-run creates no duplicates", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId);
    await startRun(db, ownerId, campaignId);
    await drainJobs(db);
    const before = await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId]);

    const err = await expectSqlState(q("select public.start_discovery_run($1, false)", [campaignId]), "23514");
    expect(err.message).toMatch(/still fresh/);

    const second = await startRun(db, ownerId, campaignId, true);
    await drainJobs(db);
    const run = await getRun(db, second);
    expect(run.status).toBe("completed");
    expect(run.businesses_new).toBe(0);
    expect(run.businesses_matched).toBe(run.businesses_seen);
    expect(await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId])).toBe(before);
  });

  it("filters results by rating criteria and never keeps unknown values", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId, {
      criteria: { states: ["NSW"], industry_keys: ["plumbing"], max_rating: 3.5 },
    });
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db);
    const run = await getRun(db, runId);
    expect(run.businesses_filtered).toBeGreaterThan(0);
    expect(
      await count(
        `select count(*) as n from public.external_business_snapshots s
         where s.organisation_id = $1 and (s.rating is null or s.rating > 3.5)`,
        [orgId],
      ),
    ).toBe(0);
  });

  it("pauses when the run budget is used up and resumes from its checkpoint with extra budget", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId, { run_budget_micros: 50_000 });
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db);
    let run = await getRun(db, runId);
    expect(run.status).toBe("paused");
    expect(run.pages_fetched).toBe(1);
    expect(run.cost_micros).toBe(32_000);
    expect(await count("select count(*) as n from public.exception_records where category = 'discovery.budget_exhausted'")).toBe(1);

    await q("select public.control_discovery_run($1, 'resume', 'Approved more budget', 200000)", [runId]);
    await drainJobs(db);
    run = await getRun(db, runId);
    expect(run.status).toBe("completed");
    expect(run.pages_fetched).toBe(4);
    expect(run.resume_count).toBe(1);
    expect(run.cost_micros).toBe(128_000);
  });

  it("defers on provider rate limits without spending, then continues", async () => {
    await setMockSettings(db, orgId, { rate_limit_rate: 1 });
    const campaignId = await createCampaign(db, ownerId, orgId);
    const runId = await startRun(db, ownerId, campaignId);
    await workOnce(db);
    const job = await db.query<{ status: string; waiting_reason: string }>(
      "select status, waiting_reason from public.background_jobs where handler_key = 'discovery.fetch_page'",
    );
    expect(job.rows[0]).toMatchObject({ status: "deferred", waiting_reason: "rate_limited:provider:mock" });
    const req = await db.query<{ status: string; cost_micros: number }>("select status, cost_micros::int from public.provider_requests");
    expect(req.rows).toEqual([{ status: "rate_limited", cost_micros: 0 }]);
    expect((await getRun(db, runId)).waiting_reason).toMatch(/rate limited/);

    await setMockSettings(db, orgId, { rate_limit_rate: 0 });
    await drainJobs(db);
    expect((await getRun(db, runId)).status).toBe("completed");
  });

  it("defers at the provider's daily and monthly spending limits, with one exception per window", async () => {
    const limits = (daily: number, monthly: number) =>
      // Test shortcut for an administrator changing the limits.
      db.query(
        "update public.provider_configs set daily_limit_micros = $2, monthly_limit_micros = $3 where organisation_id = $1 and key = 'mock'",
        [orgId, daily, monthly],
      );
    const budgetExceptions = () =>
      count("select count(*) as n from public.exception_records where category = 'provider.budget_exhausted'");
    const pageJob = async () =>
      (
        await db.query<{ status: string; waiting_reason: string }>(
          "select status, waiting_reason from public.background_jobs where handler_key = 'discovery.fetch_page' order by created_at desc limit 1",
        )
      ).rows[0];

    // A mock search page costs 32,000 micros, so two pages fit under 70,000.
    await limits(70_000, 10_000_000);
    const campaignId = await createCampaign(db, ownerId, orgId);
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db, { maxRounds: 6 });
    let run = await getRun(db, runId);
    expect(run).toMatchObject({ status: "running", pages_fetched: 2, cost_micros: 64_000 });
    expect(run.waiting_reason).toMatch(/daily spending limit/);
    expect(await pageJob()).toMatchObject({ status: "deferred", waiting_reason: "budget_daily:provider:mock" });
    // Retrying in the same window opens no request, spends nothing and raises no second exception.
    expect(await count("select count(*) as n from public.provider_requests")).toBe(2);
    expect(await budgetExceptions()).toBe(1);
    const usage = await db.query<{ request_count: number; cost_micros: number }>(
      "select request_count, cost_micros::int from public.provider_usage_daily",
    );
    expect(usage.rows).toEqual([{ request_count: 2, cost_micros: 64_000 }]);

    // The monthly limit is a separate window with its own exception. The monthly
    // limit can never be below the daily one, so move today's spend to another
    // day of the same month: today is then clear, the month is not.
    await db.query(
      `update public.provider_usage_daily
       set usage_date = case when usage_date = date_trunc('month', usage_date)::date then usage_date + 1 else usage_date - 1 end`,
    );
    await limits(70_000, 70_000);
    await drainJobs(db, { maxRounds: 3 });
    run = await getRun(db, runId);
    expect(run.pages_fetched).toBe(2);
    expect(run.waiting_reason).toMatch(/monthly spending limit/);
    expect(await pageJob()).toMatchObject({ status: "deferred", waiting_reason: "budget_monthly:provider:mock" });
    expect(await budgetExceptions()).toBe(2);

    // Nothing raises a limit automatically; once an administrator does, the run finishes.
    await limits(10_000_000, 10_000_000);
    await drainJobs(db);
    run = await getRun(db, runId);
    expect(run).toMatchObject({ status: "completed", pages_fetched: 4, cost_micros: 128_000 });
  });

  it("fails over to the fallback provider when the primary's circuit opens, deduplicating across providers", async () => {
    // A first sweep through the primary provider.
    const first = await createCampaign(db, ownerId, orgId, { name: "First sweep" });
    await startRun(db, ownerId, first);
    await drainJobs(db);
    const businessesBefore = await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId]);

    const acme = await createHttpProvider(db, ownerId, orgId);
    await db.query(
      `insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold) values ($1, 'provider:mock', 2)
       on conflict (organisation_id, dependency_key) do update set failure_threshold = 2`,
      [orgId],
    );
    await setMockSettings(db, orgId, { downtime: true });
    const campaignId = await createCampaign(db, ownerId, orgId, { name: "With fallback", fallback_provider_config_id: acme });
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db);

    const run = await getRun(db, runId);
    expect(run.status).toBe("completed");
    expect(run.failover_count).toBe(1);
    expect(run.provider_config_id).toBe(acme);
    expect(await count("select count(*) as n from public.circuit_breakers where dependency_key = 'provider:mock' and status = 'open'")).toBe(1);
    expect(await count("select count(*) as n from public.domain_events where event_type = 'discovery.provider_failover'")).toBe(1);
    // The fallback reports the same businesses under its own listing ids: most are linked, not duplicated.
    expect(run.businesses_matched).toBeGreaterThan(run.businesses_new * 5);
    expect(await count("select count(*) as n from public.business_identifiers where namespace = 'acme'")).toBeGreaterThan(50);
    expect(await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId])).toBe(
      businessesBefore + run.businesses_new,
    );
    // Failed calls to the primary were recorded and not charged.
    expect(
      await count("select count(*) as n from public.provider_requests where status = 'error' and cost_micros = 0 and discovery_run_id = $1", [runId]),
    ).toBe(2);
  });

  it("never calls out live: with live mode on and no live adapter the run fails closed", async () => {
    const acme = await createHttpProvider(db, ownerId, orgId);
    await db.query("update public.organisations set execution_mode = 'live' where id = $1", [orgId]);
    const liveRegistry = new Map(testRegistry);
    liveRegistry.set(
      "discovery.fetch_page",
      createDiscoveryFetchPageHandler({ resolveProvider: resolveBusinessDataProvider, deploymentLive: () => true }) as JobHandler<unknown>,
    );
    const campaignId = await createCampaign(db, ownerId, orgId, { provider_config_id: acme });
    const runId = await startRun(db, ownerId, campaignId);
    await drainJobs(db, { registry: liveRegistry });

    const run = await getRun(db, runId);
    expect(run.status).toBe("failed");
    expect(run.failure_reason).toMatch(/No live adapter/);
    const req = await db.query<{ status: string; cost_micros: number }>("select status, cost_micros::int from public.provider_requests");
    expect(req.rows).toEqual([{ status: "not_sent", cost_micros: 0 }]);
    expect(await count("select count(*) as n from public.businesses")).toBe(0);
  });

  it("continues incremental campaigns from the page checkpoint of the previous run", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId, { max_pages_per_segment: 2 });
    const first = await startRun(db, ownerId, campaignId);
    await drainJobs(db);
    const seg1 = await db.query<{ stop_reason: string; page_token: string | null }>(
      "select stop_reason, page_token from public.discovery_run_segments where run_id = $1",
      [first],
    );
    expect(seg1.rows[0]).toMatchObject({ stop_reason: "max_pages" });
    expect(seg1.rows[0]!.page_token).not.toBeNull();

    // A capped sweep is never "fresh", so no force is needed.
    const second = await startRun(db, ownerId, campaignId);
    await drainJobs(db);
    const seg2 = await db.query<{ resumed_from_checkpoint: boolean }>(
      "select resumed_from_checkpoint from public.discovery_run_segments where run_id = $1",
      [second],
    );
    expect(seg2.rows[0]!.resumed_from_checkpoint).toBe(true);
    const run2 = await getRun(db, second);
    expect(run2.businesses_new).toBeGreaterThan(0); // new ground, not the first pages again
    expect(run2.status).toBe("completed");
  });
});

describe("run controls, scheduling and permissions", () => {
  it("lets staff pause, resume and cancel runs, with reasons", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId);
    const runId = await startRun(db, ownerId, campaignId);
    await q("select public.control_discovery_run($1, 'pause', 'Checking results first', 0)", [runId]);
    await workOnce(db);
    expect((await getRun(db, runId)).status).toBe("paused");
    expect(await count("select count(*) as n from public.provider_requests")).toBe(0);

    await q("select public.control_discovery_run($1, 'resume', null, 0)", [runId]);
    expect((await getRun(db, runId)).status).toBe("running");
    await expectSqlState(q("select public.control_discovery_run($1, 'cancel', null, 0)", [runId]), "22023");
    await q("select public.control_discovery_run($1, 'cancel', 'Wrong segment chosen', 0)", [runId]);
    await drainJobs(db);
    expect((await getRun(db, runId)).status).toBe("cancelled");
    expect(await count("select count(*) as n from public.provider_requests")).toBe(0);
    await expectSqlState(q("select public.control_discovery_run($1, 'resume', null, 0)", [runId]), "23514");
    const audit = await db.query<{ action: string }>(
      "select action from public.audit_logs where entity_type = 'discovery_run' order by id",
    );
    expect(audit.rows.map((a) => a.action)).toEqual([
      "discovery_run.started",
      "discovery_run.pause",
      "discovery_run.resume",
      "discovery_run.cancel",
    ]);
  });

  it("enforces permissions and tenant visibility", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId);
    const viewerId = await createUser(db, "viewer@example.com");
    const analystId = await createUser(db, "analyst@example.com");
    await addMember(db, orgId, viewerId, "viewer");
    await addMember(db, orgId, analystId, "analyst");
    const viewer = userQuery(db, viewerId);
    const analyst = userQuery(db, analystId);

    await expectSqlState(viewer("select public.start_discovery_run($1, false)", [campaignId]), "42501");
    await expectSqlState(analyst("select public.start_discovery_run($1, false)", [campaignId]), "42501");
    await expectSqlState(viewer("select public.get_discovery_coverage($1)", [orgId]), "42501");
    expect(await analyst("select public.get_discovery_coverage($1)", [orgId])).toHaveLength(1);
    expect(await viewer("select * from public.discovery_campaigns")).toHaveLength(0);
    expect(await analyst("select * from public.discovery_campaigns")).toHaveLength(1);

    // Another organisation sees nothing of this one.
    const other = await createOrgWithOwner(db, "other@example.com", "Other Org");
    const outsider = userQuery(db, other.userId);
    expect(await outsider("select * from public.discovery_campaigns where organisation_id = $1", [orgId])).toHaveLength(0);
    await expectSqlState(outsider("select public.start_discovery_run($1, false)", [campaignId]), "42501");
  });

  it("validates criteria and campaign settings with messages staff can act on", async () => {
    const provider = await providerId(db, orgId);
    const upsert = (body: Record<string, unknown>) =>
      q("select public.upsert_discovery_campaign($1, null, $2::jsonb)", [
        orgId,
        JSON.stringify({ name: "Bad", provider_config_id: provider, run_budget_micros: 1000, ...body }),
      ]);
    expect((await expectSqlState(upsert({ criteria: { states: ["XX"], industry_keys: ["plumbing"] } }), "22023")).message).toMatch(
      /Unknown state/,
    );
    const many = { states: ["NSW", "VIC", "QLD", "WA"], industry_keys: ["automotive", "cafes", "plumbing", "dental", "legal", "retail", "beauty", "fitness", "medical", "building", "cleaning", "electrical", "accounting", "landscaping", "veterinary", "removalists"] };
    expect((await expectSqlState(upsert({ criteria: many }), "22023")).message).toMatch(/at most 60/);
    expect(
      (await expectSqlState(upsert({ criteria: { states: ["NSW", "VIC"], industry_keys: ["cafes"], city: "Sydney" } }), "22023"))
        .message,
    ).toMatch(/single state/);
    expect(
      (await expectSqlState(upsert({ criteria: { states: ["NSW"], industry_keys: ["cafes"], min_rating: 4, max_rating: 3 } }), "22023"))
        .message,
    ).toMatch(/minimum rating/);

    // Activation requires an approved provider.
    await db.query("update public.provider_configs set status = 'suspended' where id = $1", [provider]);
    const draft = await createCampaign(db, ownerId, orgId, { activate: false });
    await expectSqlState(q("select public.set_discovery_campaign_status($1, 'active', null)", [draft]), "23514");
  });

  it("schedules due runs, respects freshness and postpones while a run is active", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId, { schedule_mode: "scheduled", schedule_interval_minutes: 60 });
    const started = await db.query<{ n: number }>("select private.schedule_due_discovery_runs() as n");
    expect(started.rows[0]!.n).toBe(1);
    const again = await db.query<{ n: number }>("select private.schedule_due_discovery_runs() as n");
    expect(again.rows[0]!.n).toBe(0);
    await drainJobs(db);

    const c = await db.query<{ next_run_at: Date; last_run_at: Date }>(
      "select next_run_at, last_run_at from public.discovery_campaigns where id = $1",
      [campaignId],
    );
    const gapMinutes = (c.rows[0]!.next_run_at.getTime() - Date.now()) / 60_000;
    expect(gapMinutes).toBeGreaterThan(55);
    const runs = await db.query<{ trigger: string; status: string }>("select trigger, status from public.discovery_runs");
    expect(runs.rows).toEqual([{ trigger: "scheduled", status: "completed" }]);

    // Due again, but the last full sweep is still fresh (6 hours for search): no run, no spend.
    await db.query("update public.discovery_campaigns set next_run_at = now() - interval '1 minute' where id = $1", [campaignId]);
    expect((await db.query<{ n: number }>("select private.schedule_due_discovery_runs() as n")).rows[0]!.n).toBe(0);
    expect(await count("select count(*) as n from public.discovery_runs")).toBe(1);
  });

  it("marks a run failed when its page job dead-letters outside the handler", async () => {
    const campaignId = await createCampaign(db, ownerId, orgId);
    const runId = await startRun(db, ownerId, campaignId);
    await db.query(
      `update public.background_jobs set status = 'dead_lettered', last_error = 'lease expired repeatedly'
       where id = (select current_job_id from public.discovery_runs where id = $1)`,
      [runId],
    );
    await db.query("select private.schedule_due_discovery_runs()");
    const run = await getRun(db, runId);
    expect(run.status).toBe("failed");
    expect(run.failure_reason).toMatch(/lease expired/);
    // A failed run can be resumed from its checkpoint.
    await q("select public.control_discovery_run($1, 'resume', null, 0)", [runId]);
    await drainJobs(db);
    expect((await getRun(db, runId)).status).toBe("completed");
  });
});

describe("businesses, duplicates and refresh", () => {
  async function discover() {
    const campaignId = await createCampaign(db, ownerId, orgId);
    await startRun(db, ownerId, campaignId);
    await drainJobs(db);
  }

  it("merges a suggested duplicate, moving identifiers and keeping history", async () => {
    await discover();
    const candidates = await q<{ id: string; business_id: string; candidate_business_id: string }>(
      "select id, business_id, candidate_business_id from public.business_match_candidates where status = 'pending' order by created_at",
    );
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const [first, second] = candidates as [(typeof candidates)[number], (typeof candidates)[number]];

    await expectSqlState(q("select public.merge_businesses($1, $2, 'no')", [first.candidate_business_id, first.business_id]), "22023");
    await q("select public.resolve_match_candidate($1, 'merge', 'Same plumber, stale listing')", [first.id]);
    const merged = await db.query<{ status: string; merged_into_id: string }>(
      "select status, merged_into_id from public.businesses where id = $1",
      [first.business_id],
    );
    expect(merged.rows[0]).toEqual({ status: "merged", merged_into_id: first.candidate_business_id });
    expect(await count("select count(*) as n from public.business_identifiers where business_id = $1", [first.business_id])).toBe(0);
    expect(await count("select count(*) as n from public.business_merge_history where kept_business_id = $1", [first.candidate_business_id])).toBe(1);
    // Merge history is append-only, even for the table owner.
    await expectSqlState(db.query("delete from public.business_merge_history"), "42501");
    await expectSqlState(db.query("update public.business_merge_history set reason = 'edited'"), "42501");

    // "Different businesses" needs a reason, enforced by the database, not only the form.
    await expectSqlState(q("select public.resolve_match_candidate($1, 'distinct', '  ')", [second.id]), "22023");
    await q("select public.resolve_match_candidate($1, 'distinct', 'Different owners')", [second.id]);
    const statuses = await db.query<{ status: string }>("select status from public.business_match_candidates where id = $1", [second.id]);
    expect(statuses.rows[0]!.status).toBe("distinct");

    // The merged record no longer appears in the default list.
    const list = await q<{ r: { rows: { id: string }[] } }>("select public.list_businesses($1, '{}'::jsonb, 200) as r", [orgId]);
    expect(list[0]!.r.rows.some((b) => b.id === first.business_id)).toBe(false);
  });

  it("refreshes a business from its provider, and skips the call while the data is fresh", async () => {
    await discover();
    const b = await db.query<{ id: string }>("select id from public.businesses where organisation_id = $1 order by created_at limit 1", [orgId]);
    const businessId = b.rows[0]!.id;
    await q("select public.request_business_refresh($1, null)", [businessId]);
    await drainJobs(db);
    const refreshed = await db.query<{ metadata: { outcome: string } }>(
      "select metadata from public.domain_events where event_type = 'business.refreshed' order by seq",
    );
    expect(refreshed.rows.map((e) => e.metadata.outcome)).toEqual(["refreshed"]);
    expect(
      await count("select count(*) as n from public.provider_requests where capability = 'get_business_details' and status = 'ok'"),
    ).toBe(1);
    expect(
      await count(
        "select count(*) as n from public.external_business_snapshots where business_id = $1 and capability = 'get_business_details'",
        [businessId],
      ),
    ).toBe(1);

    // A second request while fresh: no provider call.
    await db.query(
      `select private.publish_event($1, 'business.refresh_requested', 'business', $2, '{"provider_key":"mock"}'::jsonb,
                                    'second-request', 'user', $3, 'businesses', null, null, null, null, true)`,
      [orgId, businessId, ownerId],
    );
    await drainJobs(db);
    const outcomes = await db.query<{ metadata: { outcome: string } }>(
      "select metadata from public.domain_events where event_type = 'business.refreshed' order by seq",
    );
    expect(outcomes.rows.map((e) => e.metadata.outcome)).toEqual(["refreshed", "fresh"]);
    expect(await count("select count(*) as n from public.provider_requests where capability = 'get_business_details'")).toBe(1);
  });

  it("deletes provider data at the end of its retention period but keeps the CRM record", async () => {
    await discover();
    const total = await count("select count(*) as n from public.external_business_snapshots where organisation_id = $1", [orgId]);
    await db.query(
      `update public.external_business_snapshots set retain_until = now() - interval '1 day'
       where id in (select id from public.external_business_snapshots order by fetched_at limit 5)`,
    );
    const result = await db.query<{ r: { snapshots_expired: number } }>("select private.run_maintenance() as r");
    expect(result.rows[0]!.r.snapshots_expired).toBe(5);
    expect(await count("select count(*) as n from public.external_business_snapshots where organisation_id = $1", [orgId])).toBe(total - 5);
    expect(await count("select count(*) as n from public.businesses where organisation_id = $1", [orgId])).toBeGreaterThanOrEqual(total);
  });
});

describe("provider configuration security", () => {
  it("keeps destinations owner-only and credentials write-only", async () => {
    const adminId = await createUser(db, "admin@example.com");
    await addMember(db, orgId, adminId, "admin");
    const admin = userQuery(db, adminId);
    await expectSqlState(admin("select public.set_provider_allowed_host($1, 'api.example-data.com.au', true, null)", [orgId]), "42501");
    for (const host of ["internal.localhost", "169.254.169.254", "https://api.example-data.com.au", "api.example-data.com.au:8443"]) {
      await expectSqlState(q("select public.set_provider_allowed_host($1, $2, true, null)", [orgId, host]), "22023");
    }

    await q("select public.set_provider_allowed_host($1, 'api.example-data.com.au', true, 'Vendor sandbox')", [orgId]);
    const rows = await admin<{ id: string }>("select public.upsert_provider_config($1, null, $2::jsonb) as id", [
      orgId,
      JSON.stringify({
        key: "vendor",
        kind: "http",
        name: "Vendor",
        base_url: "https://api.example-data.com.au/v2",
        auth_type: "api_key_header",
        auth_param_name: "X-Api-Key",
        daily_limit_micros: 1_000_000,
        monthly_limit_micros: 10_000_000,
        capabilities: [{ capability: "search_businesses", is_enabled: true, permitted_uses: ["discovery"], endpoint_path: "/search" }],
      }),
    ]);
    const vendor = rows[0]!.id;
    // Approval needs the credential first.
    await expectSqlState(admin("select public.set_provider_status($1, 'approved', null)", [vendor]), "23514");
    await admin("select public.set_provider_credential($1, 'sk-test-secret-value-123')", [vendor]);
    await admin("select public.set_provider_status($1, 'approved', null)", [vendor]);

    await expectSqlState(admin("select credential_secret_id from public.provider_configs where id = $1", [vendor]), "42501");
    const visible = await admin<{ credential_set_at: string | null }>("select credential_set_at from public.provider_configs where id = $1", [
      vendor,
    ]);
    expect(visible[0]!.credential_set_at).not.toBeNull();
    expect(await count("select count(*) as n from public.audit_logs where coalesce(before_state::text, '') || coalesce(after_state::text, '') like '%sk-test-secret%'")).toBe(0);
    expect(await count("select count(*) as n from public.domain_events where metadata::text like '%sk-test-secret%'")).toBe(0);

    // Credentials, tokens and secrets never go in request parameters.
    const err = await expectSqlState(
      admin("select public.upsert_provider_config($1, $2, $3::jsonb)", [
        orgId,
        vendor,
        JSON.stringify({
          name: "Vendor",
          base_url: "https://api.example-data.com.au/v2",
          auth_type: "api_key_header",
          daily_limit_micros: 1_000_000,
          monthly_limit_micros: 10_000_000,
          capabilities: [{ capability: "search_businesses", is_enabled: true, request_params: { api_token: "abc" } }],
        }),
      ]),
      "22023",
    );
    expect(err.message).toMatch(/Credentials belong/);

    // Removing the destination suspends providers that use it.
    await q("select public.set_provider_allowed_host($1, 'api.example-data.com.au', false, null)", [orgId]);
    const status = await db.query<{ status: string }>("select status from public.provider_configs where id = $1", [vendor]);
    expect(status.rows[0]!.status).toBe("suspended");
  });
});
