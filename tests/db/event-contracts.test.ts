/**
 * Contract test: drives every code path that emits events, then
 * validates each stored event's metadata against the TypeScript catalogue
 * (strict schemas: unknown keys fail). This is what keeps SQL-emitted
 * metadata and consumer expectations from drifting apart.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_CATALOG, EVENT_TYPES, isEventType } from "@/lib/events/catalog";
import { DEFAULT_SCORING_CONFIG } from "@/lib/intelligence/scoring";
import { runWorker } from "@/lib/jobs/worker";
import {
  asService,
  asUser,
  createOrgWithOwner,
  createTestDatabase,
  createUser,
  makeEverythingDue,
  resumeAllControls,
  type Db,
} from "./harness";
import { createCampaign, createHttpProvider, drainJobs, setMockSettings, startRun } from "./discovery-helpers";
import { analyseBulk, seedBusinesses } from "./intelligence-helpers";
import { createPgliteJobStore, createPgliteRpc } from "./pglite-job-store";
import { echoBehaviour, registerTestHandlers, testRegistry } from "./test-handlers";

let db: Db;

beforeAll(async () => {
  db = await createTestDatabase();
  await registerTestHandlers(db);
  const { userId, orgId } = await createOrgWithOwner(db);
  const work = () =>
    runWorker({
      store: createPgliteJobStore(db),
      rpc: createPgliteRpc(db),
      registry: testRegistry,
      workerId: "contract",
      trigger: "dev",
      budgetMs: 30_000,
    });
  const as = <T,>(sql: string, params: unknown[]) => asUser(db, userId, (tx) => tx.query<T>(sql, params));

  // membership.created / membership.updated
  await createUser(db, "ops@example.com");
  const m = await as<{ id: string }>("select public.add_member_by_email($1, 'ops@example.com', 'operations') as id", [
    orgId,
  ]);
  await as("select public.update_membership($1, 'analyst', 'active')", [m.rows[0]!.id]);

  // automation.control_changed
  await as("select public.set_automation_control($1, 'payment_reminders', false, 'Reminder templates approved')", [
    orgId,
  ]);

  // system.self_test_requested / completed
  await as("select public.request_pipeline_self_test($1, 0)", [orgId]);
  await work();

  // job.dead_lettered, exception.raised, job.replayed
  await as("select public.request_pipeline_self_test($1, 3)", [orgId]);
  for (let i = 0; i < 3; i += 1) {
    await makeEverythingDue(db);
    await work();
  }
  const dl = await db.query<{ id: string }>("select id from public.dead_letter_jobs limit 1");
  await as("select public.retry_dead_letter($1, 'contract test')", [dl.rows[0]!.id]);

  // exception.status_changed
  const exc = await db.query<{ id: string }>(
    "select private.raise_exception_record($1, 'test.issue', 'info', 'Contract issue', null, '{}', null, null, null, null) as id",
    [orgId],
  );
  await as("select public.update_exception_status($1, 'acknowledged', null)", [exc.rows[0]!.id]);

  // circuit.opened / circuit.closed
  await resumeAllControls(db, orgId);
  await db.query(
    "insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold) values ($1, 'email:sandbox', 1)",
    [orgId],
  );
  await asService(db, (tx) =>
    tx.query("select public.enqueue_job($1, 'test.business_echo', '{\"mode\":\"dependency\"}'::jsonb, 'c1')", [orgId]),
  );
  await work();
  await as("select public.reset_circuit_breaker($1, 'email:sandbox', 'Recovered in contract test')", [orgId]);
  echoBehaviour.override = null;

  // Phase 2. provider.allowed_host_changed, provider.config_changed
  const acme = await createHttpProvider(db, userId, orgId);
  // discovery.campaign_changed, run_started, run_paused (budget), run_resumed, run_finished,
  // business.discovered, business.match_suggested
  const campaign = await createCampaign(db, userId, orgId, { run_budget_micros: 50_000, fallback_provider_config_id: acme });
  const run = await startRun(db, userId, campaign);
  await drainJobs(db);
  await as("select public.control_discovery_run($1, 'resume', 'More budget', 500000)", [run]);
  await drainJobs(db);
  // discovery.provider_failover
  await db.query(
    `insert into public.circuit_breakers (organisation_id, dependency_key, failure_threshold) values ($1, 'provider:mock', 1)
     on conflict (organisation_id, dependency_key) do update set failure_threshold = 1`,
    [orgId],
  );
  await setMockSettings(db, orgId, { downtime: true });
  await startRun(db, userId, campaign, true);
  await drainJobs(db);
  // business.merged, business.match_resolved
  const candidates = await db.query<{ id: string }>(
    "select id from public.business_match_candidates where status = 'pending' order by created_at limit 2",
  );
  await as("select public.resolve_match_candidate($1, 'merge', 'Contract test merge')", [candidates.rows[0]!.id]);
  await as("select public.resolve_match_candidate($1, 'distinct', 'Contract test distinct')", [candidates.rows[1]!.id]);
  // business.refresh_requested, business.refreshed
  const business = await db.query<{ id: string }>(
    `select b.id from public.businesses b
     join public.business_identifiers i on i.business_id = b.id and i.kind = 'provider_id' and i.namespace = 'acme'
     where b.status = 'active' and b.organisation_id = $1 limit 1`,
    [orgId],
  );
  await as("select public.request_business_refresh($1, 'acme')", [business.rows[0]!.id]);
  await drainJobs(db);

  // Phase 3, in a second organisation with a healthy mock provider.
  // review.analysis_requested, retrieval_finished, assessment_completed; opportunity.identified, scored
  const p3 = await createOrgWithOwner(db, "owner3@example.com", "Phase Three");
  await resumeAllControls(db, p3.orgId);
  const as3 = <T,>(sql: string, params: unknown[]) => asUser(db, p3.userId, (tx) => tx.query<T>(sql, params));
  await seedBusinesses(db, p3.userId, p3.orgId);
  await analyseBulk(db, p3.userId, p3.orgId, 200);
  // review.assessment_verified, opportunity.status_changed, opportunity.lead_updated
  const flagged = await db.query<{ id: string; opportunity_id: string }>(
    `select a.id, o.id as opportunity_id from public.review_assessments a
     join public.review_cache c on c.current_assessment_id = a.id
     join public.opportunities o on o.business_id = a.business_id
     where a.organisation_id = $1 and a.eligibility = 'potentially_eligible' limit 1`,
    [p3.orgId],
  );
  await as3("select public.verify_review_assessment($1, 'confirm', null, null)", [flagged.rows[0]!.id]);
  await as3("select public.qualify_opportunity($1, null)", [flagged.rows[0]!.opportunity_id]);
  await as3("select public.update_lead($1, '{\"next_action\":\"Call the owner\"}'::jsonb)", [flagged.rows[0]!.opportunity_id]);
  // statistics.refresh_requested, estimates_refreshed; scoring.model_changed
  await as3("select public.request_statistics_refresh($1)", [p3.orgId]);
  const model = await as3<{ id: string }>("select public.upsert_scoring_model($1, null, $2::jsonb) as id", [
    p3.orgId,
    JSON.stringify({ name: "Contract model", config: DEFAULT_SCORING_CONFIG }),
  ]);
  await as3("select public.activate_scoring_model($1, 'Contract test activation')", [model.rows[0]!.id]);
  await drainJobs(db);
});

afterAll(async () => {
  await db.close();
});

describe("event contracts", () => {
  it("emits only catalogued event types, each with valid metadata and entity type", async () => {
    const r = await db.query<{ event_type: string; entity_type: string; event_version: number; metadata: unknown }>(
      "select event_type, entity_type, event_version, metadata from public.domain_events order by seq",
    );
    expect(r.rows.length).toBeGreaterThan(10);
    for (const row of r.rows) {
      expect(isEventType(row.event_type), row.event_type).toBe(true);
      if (!isEventType(row.event_type)) continue;
      const def = EVENT_CATALOG[row.event_type];
      expect(row.entity_type, row.event_type).toBe(def.entityType);
      expect(row.event_version, row.event_type).toBe(def.version);
      const parsed = def.metadata.safeParse(row.metadata);
      expect(parsed.success, `${row.event_type}: ${JSON.stringify(row.metadata)}`).toBe(true);
    }
  });

  it("exercises every catalogued event type", async () => {
    const r = await db.query<{ event_type: string }>("select distinct event_type from public.domain_events order by 1");
    expect(r.rows.map((x) => x.event_type)).toEqual([...EVENT_TYPES].sort());
  });
});
