-- =============================================================================
-- Simplify the CRM to the demo flow (owner request of 2026-12-16; docs/ORDER_FLOW.md).
--
-- The business runs one flow: lead -> personal offer link -> website order ->
-- staff approve the reviews -> report to Google -> Google's decision -> invoice
-- for removed reviews only -> payment. This migration removes the modules that
-- flow does not use. None of them holds data on the hosted project (checked
-- 2026-12-16: no negotiations, AI decisions, quotations, agreements, clients,
-- review cases, experiments, forecasts, market-map runs or place sweeps).
--
-- Removed: AI negotiation and inbound classification, quotations, terms
-- versions, agreements and clients, the agreement-based review cases (evidence,
-- submissions, status checks, outcomes), A/B experiments, Monte Carlo
-- forecasts, the funnel, cohort, unit-economics, profitability and receivables
-- analytics, the dashboard trends, the deal tracker, the go-live readiness
-- checks, the market map, place sweeps and the statistics refresh.
--
-- Kept: businesses and identity, open-data imports, discovery, place links,
-- review retrieval and assessment, opportunities (leads) and their scoring
-- (now on the model's priors), contacts and consent, email campaigns,
-- templates and inbound mail, website orders, pricing, banking, invoices, bank
-- statements and reminders, and the event and job engine.
--
-- 20261216001200 adds the order flow that replaces agreements and cases, and
-- rewrites the functions that still referred to the removed tables.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Schedules of removed modules
-- -----------------------------------------------------------------------------
select cron.unschedule(j.jobname)
from cron.job j
where j.jobname in ('riq-commercial-hourly', 'riq-case-monitoring', 'riq-analytics-hourly');

-- -----------------------------------------------------------------------------
-- 2. Job handlers of removed modules: their subscriptions, jobs (bookkeeping
--    only; queued messages of a deleted job are archived by the worker as
--    orphans) and the handlers themselves.
-- -----------------------------------------------------------------------------
create temporary table removed_handlers (key text primary key) on commit drop;
insert into removed_handlers values
  ('ai.classify_inbound'), ('negotiation.respond'), ('case.check_status'), ('cases.open_for_agreement'),
  ('invoice.create_for_outcomes'), ('experiments.check_guardrails'), ('forecast.run'), ('market.count_cell'),
  ('place.sweep_cell'), ('statistics.refresh_estimates');

delete from public.event_subscriptions s using removed_handlers r where s.handler_key = r.key;
delete from public.background_jobs j using removed_handlers r where j.handler_key = r.key;
delete from public.job_handlers h using removed_handlers r where h.key = r.key;

-- -----------------------------------------------------------------------------
-- 3. Functions (with the triggers that call them)
-- -----------------------------------------------------------------------------
drop function if exists public.accept_agreement cascade;
drop function if exists public.add_case_evidence cascade;
drop function if exists public.advance_review_case cascade;
drop function if exists public.ai_classify_begin cascade;
drop function if exists public.ai_classify_record cascade;
drop function if exists public.approve_ai_decision cascade;
drop function if exists public.cancel_market_map_run cascade;
drop function if exists public.cancel_place_sweep cascade;
drop function if exists public.case_check_begin cascade;
drop function if exists public.case_check_finish cascade;
drop function if exists public.case_check_page cascade;
drop function if exists public.case_check_page_record cascade;
drop function if exists public.cases_open_for_agreement cascade;
drop function if exists public.confirm_case_submission cascade;
drop function if exists public.create_agreement cascade;
drop function if exists public.create_experiment cascade;
drop function if exists public.create_invoice_for_agreement cascade;
drop function if exists public.create_staff_quote cascade;
drop function if exists public.experiment_guardrail_counts cascade;
drop function if exists public.experiment_guardrail_stop cascade;
drop function if exists public.forecast_run_begin cascade;
drop function if exists public.forecast_run_finish cascade;
drop function if exists public.get_agreement cascade;
drop function if exists public.get_agreement_by_token cascade;
drop function if exists public.get_cohorts cascade;
drop function if exists public.get_dashboard_trends cascade;
drop function if exists public.get_deal_journey cascade;
drop function if exists public.get_deal_journeys cascade;
drop function if exists public.get_durations cascade;
drop function if exists public.get_executive_summary cascade;
drop function if exists public.get_expenses cascade;
drop function if exists public.get_experiment_results cascade;
drop function if exists public.get_forecast_inputs cascade;
drop function if exists public.get_funnel cascade;
drop function if exists public.get_negotiation cascade;
drop function if exists public.get_place_sweep_summary cascade;
drop function if exists public.get_profitability cascade;
drop function if exists public.get_readiness_checks cascade;
drop function if exists public.get_receivables cascade;
drop function if exists public.get_review_case cascade;
drop function if exists public.get_sales_pipeline cascade;
drop function if exists public.get_unit_economics cascade;
drop function if exists public.invoices_create_for_case cascade;
drop function if exists public.list_ai_decisions cascade;
drop function if exists public.list_negotiations cascade;
drop function if exists public.list_review_cases cascade;
drop function if exists public.market_map_begin cascade;
drop function if exists public.market_map_fail_cell cascade;
drop function if exists public.market_map_record cascade;
drop function if exists public.negotiation_respond_begin cascade;
drop function if exists public.negotiation_respond_record cascade;
drop function if exists public.place_live_begin cascade;
drop function if exists public.place_sweep_begin cascade;
drop function if exists public.place_sweep_fail_cell cascade;
drop function if exists public.place_sweep_record cascade;
drop function if exists public.record_case_decision cascade;
drop function if exists public.record_probability_estimates cascade;
drop function if exists public.reject_ai_decision cascade;
drop function if exists public.request_ai_draft cascade;
drop function if exists public.request_forecast cascade;
drop function if exists public.request_statistics_refresh cascade;
drop function if exists public.retire_service_fact cascade;
drop function if exists public.review_case_evidence cascade;
drop function if exists public.save_case_justification cascade;
drop function if exists public.save_service_fact cascade;
drop function if exists public.save_terms_version cascade;
drop function if exists public.send_agreement cascade;
drop function if exists public.set_ai_settings cascade;
drop function if exists public.set_terms_version_status cascade;
drop function if exists public.start_market_map_run cascade;
drop function if exists public.start_negotiation_for_conversation cascade;
drop function if exists public.start_place_sweep cascade;
drop function if exists public.statistics_outcome_counts cascade;
drop function if exists public.terminate_agreement cascade;
drop function if exists public.update_experiment_status cascade;
drop function if exists public.update_negotiation cascade;
drop function if exists public.verify_agreement_authority cascade;
drop function if exists public.verify_case_removal cascade;
drop function if exists private.activate_agreement cascade;
drop function if exists private.aggregate_retention_days cascade;
drop function if exists private.analytics_horizon cascade;
drop function if exists private.analytics_hourly cascade;
drop function if exists private.apply_experiment_variant cascade;
drop function if exists private.case_next_check cascade;
drop function if exists private.case_row cascade;
drop function if exists private.close_agreement_if_complete cascade;
drop function if exists private.confirmed_cases cascade;
drop function if exists private.create_invoice_for_agreement cascade;
drop function if exists private.create_quote cascade;
drop function if exists private.deal_journey_rows cascade;
drop function if exists private.default_place_queries cascade;
drop function if exists private.default_place_types cascade;
drop function if exists private.enqueue_market_cell cascade;
drop function if exists private.enqueue_place_sweep cascade;
drop function if exists private.experiment_arm_counts cascade;
drop function if exists private.experiment_arm_for cascade;
drop function if exists private.experiment_sample_size cascade;
drop function if exists private.expire_commercial cascade;
drop function if exists private.fail_orphaned_market_map_runs cascade;
drop function if exists private.fail_orphaned_place_sweeps cascade;
drop function if exists private.finish_market_map_run cascade;
drop function if exists private.finish_place_sweep_run cascade;
drop function if exists private.forecast_inputs cascade;
drop function if exists private.funnel_metrics cascade;
drop function if exists private.funnel_units cascade;
drop function if exists private.guard_case_outcome cascade;
drop function if exists private.guard_review_case cascade;
drop function if exists private.industry_place_types cascade;
drop function if exists private.industry_sweep_queries cascade;
drop function if exists private.lock_case cascade;
drop function if exists private.log_experiment_exposure cascade;
drop function if exists private.market_band_bounds cascade;
drop function if exists private.market_map_spend cascade;
drop function if exists private.negotiation_changed cascade;
drop function if exists private.negotiation_ladder cascade;
drop function if exists private.notify_case_outcome cascade;
drop function if exists private.place_sweep_call cascade;
drop function if exists private.place_sweep_close_cell cascade;
drop function if exists private.place_sweep_spend cascade;
drop function if exists private.positive_reply_categories cascade;
drop function if exists private.price_ladder cascade;
drop function if exists private.price_option cascade;
drop function if exists private.protect_agreement cascade;
drop function if exists private.protect_ai_decision cascade;
drop function if exists private.protect_case_evidence cascade;
drop function if exists private.protect_experiment cascade;
drop function if exists private.protect_quotation cascade;
drop function if exists private.protect_service_fact cascade;
drop function if exists private.protect_terms_version cascade;
drop function if exists private.quote_block cascade;
drop function if exists private.record_case_success cascade;
drop function if exists private.rect_meets_circle cascade;
drop function if exists private.remember_places cascade;
drop function if exists private.request_negotiation_reply cascade;
drop function if exists private.require_reason cascade;
drop function if exists private.schedule_case_checks cascade;
drop function if exists private.send_negotiation_reply cascade;
drop function if exists private.set_case_status cascade;
drop function if exists private.set_experiment_status cascade;
drop function if exists private.set_negotiation_status cascade;
drop function if exists private.start_negotiation cascade;
drop function if exists private.sync_known_place_business cascade;

-- -----------------------------------------------------------------------------
-- 4. Tables (their policies, indexes, triggers and foreign keys go with them)
-- -----------------------------------------------------------------------------
alter table public.email_messages drop column if exists ai_decision_id;

drop table if exists
  public.experiment_assignments, public.experiments, public.forecast_runs,
  public.place_rating_flags, public.known_places, public.place_sweep_cells, public.place_sweep_runs,
  public.market_counts, public.market_map_cells, public.market_map_runs, public.market_areas,
  public.case_outcomes, public.case_status_checks, public.case_submissions, public.case_evidence, public.review_cases,
  public.ai_decisions, public.agreement_items, public.clients, public.agreements, public.quotations,
  public.negotiations, public.service_facts, public.ai_settings, public.terms_versions
  cascade;

-- Columns that pointed at them.
alter table public.invoices drop column if exists agreement_id, drop column if exists client_id;
alter table public.provider_requests drop column if exists market_map_run_id, drop column if exists place_sweep_run_id;

-- -----------------------------------------------------------------------------
-- 5. Catalogue rows: state machines, event types, permissions, settings and
--    kill switches of removed modules. Event types that already have events
--    (none of these on the hosted project) are kept: events are history.
-- -----------------------------------------------------------------------------
delete from public.state_machines
where key in ('terms_version', 'negotiation', 'quotation', 'agreement', 'review_case', 'experiment',
              'market_map_run', 'place_sweep_run');

delete from public.event_types t
where t.event_type in (
    'terms.version_changed', 'ai.settings_changed', 'negotiation.started', 'negotiation.changed',
    'negotiation.reply_requested', 'ai.decision_recorded', 'quote.generated', 'agreement.sent', 'agreement.confirmed',
    'authorisation.verified', 'client.created', 'case.created', 'case.status_changed', 'case.evidence_changed',
    'case.approved', 'case.submitted', 'review.status_checked', 'case.removal_verified', 'case.rejected',
    'case.reappeared', 'transaction.closed', 'experiment.status_changed', 'forecast.requested', 'forecast.completed',
    'market_map.run_started', 'market_map.run_finished', 'place_sweep.run_started', 'place_sweep.run_finished')
  and not exists (select 1 from public.domain_events d where d.event_type = t.event_type);

delete from public.permissions
where key in ('pricing.approve_special', 'ai.configure', 'negotiations.read', 'negotiations.manage',
              'agreements.read', 'agreements.manage', 'agreements.verify', 'terms.manage', 'cases.approve',
              'experiments.manage', 'forecasts.run');

delete from public.system_settings
where key in ('cases.monitoring_schedule', 'cases.removal_verification_days', 'cases.max_submissions_per_day',
              'cases.official_reporting_url', 'analytics.horizons', 'analytics.labour',
              'analytics.forecast_max_iterations', 'experiments.guardrails');
delete from public.setting_definitions
where key in ('cases.monitoring_schedule', 'cases.removal_verification_days', 'cases.max_submissions_per_day',
              'cases.official_reporting_url', 'analytics.horizons', 'analytics.labour',
              'analytics.forecast_max_iterations', 'experiments.guardrails');

delete from public.automation_controls where control_key = 'ai_replies';
delete from public.automation_control_types where key = 'ai_replies';
