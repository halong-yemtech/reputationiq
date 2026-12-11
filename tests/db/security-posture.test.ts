import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asAnon, createOrgWithOwner, createTestDatabase, expectSqlState, type Db } from "./harness";

/** Every public function an authenticated user may execute. Adding one is a reviewed decision. */
const AUTHENTICATED_RPC_ALLOWLIST = [
  "activate_scoring_model",
  "add_member_by_email",
  "add_opportunity_note",
  "control_discovery_run",
  "create_organisation",
  "discard_dead_letter",
  "disqualify_opportunity",
  "get_business_detail",
  "get_business_review_intelligence",
  "get_control_centre_snapshot",
  "get_discovery_coverage",
  "get_my_context",
  "get_opportunity_detail",
  "get_provider_overview",
  "get_system_health",
  "list_businesses",
  "list_match_candidates",
  "list_opportunities",
  "list_review_assessments",
  "merge_businesses",
  "qualify_opportunity",
  "reopen_opportunity",
  "request_business_refresh",
  "request_opportunity_rescore",
  "request_pipeline_self_test",
  "request_review_analysis",
  "request_review_analysis_bulk",
  "request_statistics_refresh",
  "reset_circuit_breaker",
  "resolve_match_candidate",
  "retry_dead_letter",
  "set_automation_control",
  "set_discovery_campaign_status",
  "set_provider_allowed_host",
  "set_provider_credential",
  "set_provider_status",
  "set_workflow_execution_paused",
  "start_discovery_run",
  "update_exception_status",
  "update_lead",
  "update_membership",
  "update_system_setting",
  "upsert_discovery_campaign",
  "upsert_provider_config",
  "upsert_scoring_model",
  "verify_review_assessment",
].sort();

const SERVICE_ONLY_RPCS = [
  "acquire_job_lock",
  "business_refresh_begin",
  "business_refresh_record",
  "claim_jobs",
  "complete_job",
  "complete_self_test",
  "defer_job",
  "discovery_begin_page",
  "discovery_fail_run",
  "discovery_record_page",
  "dispatch_outbox",
  "enqueue_job",
  "fail_job",
  "finish_provider_request",
  "finish_worker_run",
  "opportunity_rescore_sweep",
  "opportunity_score_begin",
  "publish_event",
  "record_cost_event",
  "record_opportunity_score",
  "record_probability_estimates",
  "record_review_assessments",
  "release_job_lock",
  "review_assessment_batch",
  "review_fetch_begin",
  "review_fetch_fail",
  "review_fetch_record",
  "start_worker_run",
  "statistics_outcome_counts",
];

describe("database security posture", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDatabase();
  });
  afterEach(async () => {
    await db.close();
  });

  it("enables row level security on every public table", async () => {
    const r = await db.query<{ relname: string }>(`
      select c.relname from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
      order by 1`);
    expect(r.rows.map((x) => x.relname)).toEqual([]);
  });

  it("grants anon nothing in the public schema", async () => {
    const tables = await db.query<{ table_name: string }>(`
      select table_name from information_schema.role_table_grants
      where grantee = 'anon' and table_schema = 'public'`);
    expect(tables.rows).toEqual([]);

    const fns = await db.query<{ proname: string }>(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`);
    expect(fns.rows).toEqual([]);
  });

  it("exposes only the reviewed RPC allowlist to authenticated users", async () => {
    const r = await db.query<{ proname: string }>(`
      select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
      order by 1`);
    expect(r.rows.map((x) => x.proname)).toEqual(AUTHENTICATED_RPC_ALLOWLIST);
  });

  it("keeps worker RPCs executable by service_role only", async () => {
    for (const name of SERVICE_ONLY_RPCS) {
      const r = await db.query<{ authenticated: boolean; service: boolean }>(
        `select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) as authenticated,
                bool_or(has_function_privilege('service_role', p.oid, 'execute')) as service
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = $1`,
        [name],
      );
      expect(r.rows[0], name).toEqual({ authenticated: false, service: true });
    }
  });

  it("pins search_path on every SECURITY DEFINER function", async () => {
    const r = await db.query<{ fn: string }>(`
      select n.nspname || '.' || p.proname as fn
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosecdef
        and not exists (
          select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%'
        )`);
    expect(r.rows).toEqual([]);
  });

  it("does not grant authenticated users any write privilege on public tables", async () => {
    const r = await db.query<{ table_name: string; privilege_type: string }>(`
      select table_name, privilege_type from information_schema.role_table_grants
      where grantee = 'authenticated' and table_schema = 'public' and privilege_type <> 'SELECT'
      order by 1, 2`);
    // Only profiles.full_name is user-editable (column-level grant).
    expect(r.rows).toEqual([]);
    const cols = await db.query<{ column_name: string }>(`
      select column_name from information_schema.column_privileges
      where grantee = 'authenticated' and table_schema = 'public' and privilege_type = 'UPDATE'`);
    expect(cols.rows.map((c) => c.column_name)).toEqual(["full_name"]);
  });

  it("never lets staff read the provider credential reference", async () => {
    const r = await db.query<{ ok: boolean }>(
      "select has_column_privilege('authenticated', 'public.provider_configs', 'credential_secret_id', 'select') as ok",
    );
    expect(r.rows[0]?.ok).toBe(false);
    const name = await db.query<{ ok: boolean }>(
      "select has_column_privilege('authenticated', 'public.provider_configs', 'name', 'select') as ok",
    );
    expect(name.rows[0]?.ok).toBe(true);
  });

  it("blocks anonymous callers from reading tenant data", async () => {
    await createOrgWithOwner(db);
    await expectSqlState(asAnon(db, (tx) => tx.query("select * from public.organisations")), "42501");
  });

  it("schedules the engine's cron jobs with schedules pg_cron accepts", async () => {
    const r = await db.query<{ jobname: string; schedule: string }>("select jobname, schedule from cron.job order by 1");
    expect(r.rows).toEqual([
      { jobname: "riq-discovery-scheduler", schedule: "* * * * *" },
      { jobname: "riq-dispatch-outbox", schedule: "5 seconds" },
      { jobname: "riq-intelligence-hourly", schedule: "23 * * * *" },
      { jobname: "riq-maintenance", schedule: "17 3 * * *" },
      { jobname: "riq-reap-job-leases", schedule: "* * * * *" },
      { jobname: "riq-review-scheduler", schedule: "* * * * *" },
      { jobname: "riq-trigger-worker", schedule: "10 seconds" },
    ]);
    // The shim enforces pg_cron's grammar, so a schedule real Supabase would
    // reject (as it rejected "1 minute") fails here first.
    await expectSqlState(db.query("select cron.schedule('riq-invalid', '1 minute', 'select 1')"), "22023");
    await expectSqlState(db.query("select cron.schedule('riq-invalid', '60 seconds', 'select 1')"), "22023");
  });

  it("creates the three job queues", async () => {
    const r = await db.query<{ queue_name: string }>("select queue_name from pgmq.meta order by 1");
    expect(r.rows.map((x) => x.queue_name)).toEqual(["jobs_bulk", "jobs_critical", "jobs_default"]);
  });
});
