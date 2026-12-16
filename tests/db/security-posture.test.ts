import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asAnon, createOrgWithOwner, createTestDatabase, expectSqlState, type Db } from "./harness";

/**
 * The only public functions the anonymous role may execute: the website's
 * order page reads a business's 1 to 3 star reviews and takes an order
 * (owner decision of 2026-12-16). Each validates everything itself.
 */
const ANON_RPC_ALLOWLIST = ["get_order_page", "submit_review_order"].sort();

/** Every public function an authenticated user may execute. Adding one is a reviewed decision. */
const AUTHENTICATED_RPC_ALLOWLIST = [
  "activate_scoring_model",
  // Perth data POC: open-data imports, place links, live listings, market map
  "start_business_import",
  "import_business_batch",
  "finish_business_import",
  // Google Maps scrape import (owner decision of 2026-12-15)
  "import_scraped_listings",
  "import_scraped_reviews",
  "request_place_links",
  "request_place_link",
  "resolve_place_link",
  "live_listing_begin",
  "live_listing_finish",
  "start_market_map_run",
  "cancel_market_map_run",
  "start_place_sweep",
  "cancel_place_sweep",
  "place_live_begin",
  "get_place_sweep_summary",
  // Phase 4: contacts and consent
  "add_business_contact",
  "add_suppression_entry",
  "get_outreach_policy",
  "list_business_contacts",
  "list_suppression_entries",
  "record_marketing_consent",
  "remove_suppression_entry",
  "request_contact_fetch",
  "set_outreach_policy",
  // Website email lookups (owner decision of 2026-12-15)
  "request_email_lookup",
  "request_email_lookups",
  "set_website_lookup_policy",
  "update_business_contact",
  "verify_marketing_consent",
  "withdraw_marketing_consent",
  // Phase 5: pricing, negotiation, agreements
  "activate_pricing_version",
  "approve_ai_decision",
  "create_agreement",
  "create_staff_quote",
  "get_agreement",
  "get_negotiation",
  "get_sales_pipeline",
  "list_ai_decisions",
  "list_negotiations",
  "reject_ai_decision",
  "request_ai_draft",
  "retire_service_fact",
  "save_service_fact",
  "save_terms_version",
  "send_agreement",
  "set_ai_settings",
  "set_terms_version_status",
  "start_negotiation_for_conversation",
  "terminate_agreement",
  "update_negotiation",
  "upsert_pricing_version",
  "verify_agreement_authority",
  // Phase 6: review cases
  "add_case_evidence",
  "advance_review_case",
  "confirm_case_submission",
  "get_review_case",
  "list_review_cases",
  "record_case_decision",
  "review_case_evidence",
  "save_case_justification",
  "verify_case_removal",
  // Phase 7: finance
  "create_invoice_for_agreement",
  "decide_banking_details",
  "get_banking_settings",
  "get_expenses",
  "get_invoice",
  "get_receivables",
  "import_bank_statement",
  "propose_banking_details",
  "record_manual_payment",
  "resolve_bank_transaction",
  "update_invoice",
  // Deal journey: first email to paid invoice
  "get_deal_journey",
  "get_deal_journeys",
  // Phase 8: analytics
  "create_experiment",
  "get_cohorts",
  "get_durations",
  "get_dashboard_trends",
  "get_executive_summary",
  "get_list_statistics",
  "get_experiment_results",
  "get_forecast_inputs",
  "get_funnel",
  "get_profitability",
  "get_unit_economics",
  "request_forecast",
  "update_experiment_status",
  // Phase 9: readiness
  "get_readiness_checks",
  // Phase 4: email
  "get_conversation",
  "get_email_delivery_stats",
  "get_email_message_preview",
  "get_email_preview_context",
  "list_conversations",
  "list_email_messages",
  "list_unmatched_inbound",
  "preview_campaign_audience",
  "resolve_email_message",
  "save_email_template_version",
  "send_conversation_reply",
  "send_test_email",
  "set_email_campaign_status",
  "set_email_template_version_status",
  "set_sending_identity_status",
  "update_conversation",
  "upsert_email_campaign",
  "upsert_email_template",
  "upsert_sending_identity",
  // Email deliverability: warm-up, pacing, DNS checks
  "get_deliverability",
  "request_identity_dns_check",
  "set_identity_deliverability",
  // Outreach phase 1: test inbox, tracking, public holidays (owner decision of 2026-12-16)
  "set_test_inbox",
  "set_identity_tracking",
  "add_public_holiday",
  "remove_public_holiday",
  // Website orders (owner decision of 2026-12-16)
  "set_order_page",
  "decide_order_item",
  "close_review_order",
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
  "list_businesses_page",
  "list_match_candidates",
  "list_opportunities",
  "list_review_assessments",
  "search_records",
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
  "accept_agreement",
  "provider_live_credential",
  "place_link_begin",
  "place_link_record",
  "place_link_fail",
  "market_map_begin",
  "market_map_record",
  "market_map_fail_cell",
  "place_sweep_begin",
  "place_sweep_record",
  "place_sweep_fail_cell",
  "billing_send_reminder",
  "experiment_guardrail_counts",
  "experiment_guardrail_stop",
  "forecast_run_begin",
  "forecast_run_finish",
  "invoices_create_for_case",
  "payments_reconcile_batch",
  "case_check_begin",
  "case_check_finish",
  "case_check_page",
  "case_check_page_record",
  "cases_open_for_agreement",
  "ai_classify_begin",
  "ai_classify_record",
  "get_agreement_by_token",
  "negotiation_respond_begin",
  "negotiation_respond_record",
  "acquire_job_lock",
  "business_refresh_begin",
  "business_refresh_record",
  "claim_jobs",
  "complete_job",
  "complete_self_test",
  "contacts_fetch_begin",
  "contacts_fetch_record",
  "email_lookup_begin",
  "email_lookup_record",
  "email_dns_begin",
  "email_dns_record",
  "email_send_begin",
  "email_send_block",
  "email_send_record",
  "email_send_release",
  "email_simulation_context",
  "get_unsubscribe_target",
  "inbound_process_begin",
  "inbound_process_record",
  "ingest_email_event",
  "ingest_provider_unsubscribe",
  "process_unsubscribe",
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

  it("grants anon no table and only the order page RPCs in the public schema", async () => {
    const tables = await db.query<{ table_name: string }>(`
      select table_name from information_schema.role_table_grants
      where grantee = 'anon' and table_schema = 'public'`);
    expect(tables.rows).toEqual([]);

    const fns = await db.query<{ proname: string }>(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
      order by 1`);
    expect(fns.rows.map((x) => x.proname)).toEqual(ANON_RPC_ALLOWLIST);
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
      { jobname: "riq-analytics-hourly", schedule: "47 * * * *" },
      { jobname: "riq-billing-hourly", schedule: "29 * * * *" },
      { jobname: "riq-case-monitoring", schedule: "*/10 * * * *" },
      { jobname: "riq-commercial-hourly", schedule: "41 * * * *" },
      { jobname: "riq-discovery-scheduler", schedule: "* * * * *" },
      { jobname: "riq-dispatch-outbox", schedule: "5 seconds" },
      { jobname: "riq-email-scheduler", schedule: "* * * * *" },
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
