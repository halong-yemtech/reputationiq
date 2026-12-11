-- =============================================================================
-- Phase 3 (2 of 2): opportunity intelligence, statistical estimates and leads
-- (specification §8, §24, §26, §27).
--
--   review.assessment_completed / review.assessment_verified
--     -> job opportunity.score {event_id | business_id}
--        -> opportunity_score_begin  (opportunity, compliance, model, inputs, estimates)
--        -> scoring (TypeScript, src/lib/intelligence/scoring.ts)
--        -> record_opportunity_score (history + latest, identified -> assessed)
--   statistics.refresh_requested (hourly cron, staff) / scoring.model_changed
--     -> job statistics.refresh_estimates
--        -> statistics_outcome_counts -> Beta-Binomial (TypeScript)
--        -> record_probability_estimates -> statistics.estimates_refreshed
--     -> job opportunity.rescore_sweep (only after a material change)
--
-- Compliance is separate from commercial scoring and wins:
--   * opportunities.compliance_status is computed here from human-verified
--     review assessments only, and re-evaluated whenever review indicators
--     change (trigger) and whenever a business is archived or merged;
--   * a check constraint makes "qualified" impossible unless the opportunity
--     is compliance-eligible, so no score, expected value or automation can
--     qualify an ineligible business;
--   * a qualified lead that loses eligibility drops back to "assessed" in the
--     same transaction, with an exception for staff.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('opportunities.read', 'pipeline', 'View potential opportunities, scores, expected values, leads and scoring models.', false),
  ('opportunities.manage', 'pipeline', 'Qualify, disqualify and reopen opportunities, assign leads and add notes.', false),
  ('scoring.manage', 'pipeline', 'Create and activate scoring models: weights, priors and planning assumptions.', true),
  ('analytics.read', 'analytics', 'View probability estimates, their priors and the data behind them.', false);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin')
  and p.key in ('opportunities.read', 'opportunities.manage', 'scoring.manage', 'analytics.read');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'opportunities.read'), ('operations', 'opportunities.manage'), ('operations', 'analytics.read'),
  ('sales', 'opportunities.read'), ('sales', 'opportunities.manage'), ('sales', 'analytics.read'),
  ('finance', 'opportunities.read'), ('finance', 'analytics.read'),
  ('analyst', 'opportunities.read'), ('analyst', 'analytics.read');

-- -----------------------------------------------------------------------------
-- 2. Scoring model versions (mirrored in src/lib/intelligence/scoring.ts)
-- -----------------------------------------------------------------------------
create function private.probability_stages()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['suitable_prospect', 'email_delivery', 'reply', 'positive_reply', 'agreement', 'dispute_success',
               'payment', 'flag_confirmation'];
$$;

create function private.score_components()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['industry_suitability', 'business_size', 'contact_availability', 'reputation_indicators',
               'legitimate_cases', 'service_revenue', 'acquisition_cost', 'operational_cost',
               'historical_conversion', 'contribution_margin'];
$$;

create function private.default_scoring_config()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "weights": {
      "industry_suitability": 10, "business_size": 5, "contact_availability": 5, "reputation_indicators": 10,
      "legitimate_cases": 20, "service_revenue": 10, "acquisition_cost": 5, "operational_cost": 5,
      "historical_conversion": 10, "contribution_margin": 20
    },
    "industry_suitability": {"default": 50, "by_industry": {}},
    "references": {
      "size_reviews": 200, "full_cases": 5, "full_revenue_micros": 1000000000,
      "full_contribution_micros": 500000000, "zero_acquisition_micros": 20000000,
      "zero_operational_micros": 200000000
    },
    "economics": {
      "price_per_case_cents": 25000, "expected_messages": 3, "email_cost_micros": 1000,
      "contact_lookup_cost_micros": 0, "ai_negotiation_cost_micros": 50000, "support_minutes": 20,
      "labour_rate_micros_per_hour": 45000000, "assessment_minutes_per_case": 15,
      "reporting_minutes_per_case": 10, "checks_per_case": 6, "check_cost_micros": 25000,
      "payment_processing_micros": 500000, "reminders_per_invoice": 1
    },
    "priors": {
      "suitable_prospect": {"alpha": 1, "beta": 1}, "email_delivery": {"alpha": 9, "beta": 1},
      "reply": {"alpha": 1, "beta": 9}, "positive_reply": {"alpha": 3, "beta": 7},
      "agreement": {"alpha": 3, "beta": 7}, "dispute_success": {"alpha": 2, "beta": 8},
      "payment": {"alpha": 9, "beta": 1}, "flag_confirmation": {"alpha": 1, "beta": 1}
    },
    "shrinkage_strength": 20
  }'::jsonb;
$$;

create function private.cfg_require_keys(p_obj jsonb, p_keys text[], p_label text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_keys text[];
begin
  if p_obj is null or jsonb_typeof(p_obj) <> 'object' then
    raise exception '% must be an object.', p_label using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_obj) k;
  if not (v_keys @> p_keys and v_keys <@ p_keys) then
    raise exception '% must have exactly these fields: %.', p_label, array_to_string(p_keys, ', ') using errcode = '22023';
  end if;
end;
$$;

create function private.cfg_number(
  p_obj jsonb, p_key text, p_label text, p_min numeric, p_max numeric, p_integer boolean, p_exclusive_min boolean default false
)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v numeric;
begin
  if jsonb_typeof(p_obj -> p_key) is distinct from 'number' then
    raise exception '% must be a number.', p_label using errcode = '22023';
  end if;
  v := (p_obj ->> p_key)::numeric;
  if (p_integer and v <> trunc(v)) or v > p_max or (p_exclusive_min and v <= p_min) or (not p_exclusive_min and v < p_min) then
    raise exception '% must be % between % and %.', p_label, case when p_integer then 'a whole number' else 'a number' end,
      p_min, p_max using errcode = '22023';
  end if;
  return v;
end;
$$;

-- Mirror of scoringConfigSchema. Raises 22023 with a message for people.
create function private.validate_scoring_config(p_config jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_sum numeric := 0;
  v_max_micros numeric := 1000000000000;
begin
  perform private.cfg_require_keys(p_config,
    array['weights', 'industry_suitability', 'references', 'economics', 'priors', 'shrinkage_strength'], 'The scoring model');

  perform private.cfg_require_keys(p_config -> 'weights', private.score_components(), 'Weights');
  foreach v_key in array private.score_components() loop
    v_sum := v_sum + private.cfg_number(p_config -> 'weights', v_key, 'The weight for ' || replace(v_key, '_', ' '), 0, 100, true);
  end loop;
  if v_sum <= 0 then
    raise exception 'At least one weight must be above zero.' using errcode = '22023';
  end if;

  perform private.cfg_require_keys(p_config -> 'industry_suitability', array['default', 'by_industry'], 'Industry suitability');
  perform private.cfg_number(p_config -> 'industry_suitability', 'default', 'Default industry suitability', 0, 100, true);
  if jsonb_typeof(p_config #> '{industry_suitability,by_industry}') <> 'object' then
    raise exception 'Industry suitability by industry must be an object.' using errcode = '22023';
  end if;
  for v_key in select k from jsonb_object_keys(p_config #> '{industry_suitability,by_industry}') k loop
    if not exists (select 1 from public.industries i where i.key = v_key) then
      raise exception 'Unknown industry "%".', v_key using errcode = '22023';
    end if;
    perform private.cfg_number(p_config #> '{industry_suitability,by_industry}', v_key,
      'Suitability for ' || v_key, 0, 100, true);
  end loop;

  perform private.cfg_require_keys(p_config -> 'references', array[
    'size_reviews', 'full_cases', 'full_revenue_micros', 'full_contribution_micros', 'zero_acquisition_micros',
    'zero_operational_micros'], 'References');
  perform private.cfg_number(p_config -> 'references', 'size_reviews', 'Reviews for a full size score', 1, 100000, true);
  perform private.cfg_number(p_config -> 'references', 'full_cases', 'Cases for a full score', 0.1, 100, false);
  perform private.cfg_number(p_config -> 'references', 'full_revenue_micros', 'Revenue for a full score', 1, v_max_micros, true);
  perform private.cfg_number(p_config -> 'references', 'full_contribution_micros', 'Contribution for a full score', 1, v_max_micros, true);
  perform private.cfg_number(p_config -> 'references', 'zero_acquisition_micros', 'Acquisition cost that scores zero', 1, v_max_micros, true);
  perform private.cfg_number(p_config -> 'references', 'zero_operational_micros', 'Operational cost that scores zero', 1, v_max_micros, true);

  perform private.cfg_require_keys(p_config -> 'economics', array[
    'price_per_case_cents', 'expected_messages', 'email_cost_micros', 'contact_lookup_cost_micros',
    'ai_negotiation_cost_micros', 'support_minutes', 'labour_rate_micros_per_hour', 'assessment_minutes_per_case',
    'reporting_minutes_per_case', 'checks_per_case', 'check_cost_micros', 'payment_processing_micros',
    'reminders_per_invoice'], 'Economics');
  perform private.cfg_number(p_config -> 'economics', 'price_per_case_cents', 'The planning price per case', 0, 10000000, true);
  perform private.cfg_number(p_config -> 'economics', 'expected_messages', 'Expected messages', 0, 20, false);
  perform private.cfg_number(p_config -> 'economics', 'email_cost_micros', 'Email cost', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'contact_lookup_cost_micros', 'Contact lookup cost', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'ai_negotiation_cost_micros', 'AI negotiation cost', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'support_minutes', 'Support minutes', 0, 600, false);
  perform private.cfg_number(p_config -> 'economics', 'labour_rate_micros_per_hour', 'Labour rate', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'assessment_minutes_per_case', 'Assessment minutes', 0, 600, false);
  perform private.cfg_number(p_config -> 'economics', 'reporting_minutes_per_case', 'Reporting minutes', 0, 600, false);
  perform private.cfg_number(p_config -> 'economics', 'checks_per_case', 'Checks per case', 0, 100, false);
  perform private.cfg_number(p_config -> 'economics', 'check_cost_micros', 'Check cost', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'payment_processing_micros', 'Payment processing cost', 0, v_max_micros, true);
  perform private.cfg_number(p_config -> 'economics', 'reminders_per_invoice', 'Reminders per invoice', 0, 20, false);

  perform private.cfg_require_keys(p_config -> 'priors', private.probability_stages(), 'Priors');
  foreach v_key in array private.probability_stages() loop
    perform private.cfg_require_keys(p_config #> array['priors', v_key], array['alpha', 'beta'], 'The prior for ' || v_key);
    perform private.cfg_number(p_config #> array['priors', v_key], 'alpha', 'Prior alpha for ' || v_key, 0, 10000, false, true);
    perform private.cfg_number(p_config #> array['priors', v_key], 'beta', 'Prior beta for ' || v_key, 0, 10000, false, true);
  end loop;

  perform private.cfg_number(p_config, 'shrinkage_strength', 'Shrinkage strength', 1, 1000, false);
  return p_config;
end;
$$;

select private.define_state_machine(
  'scoring_model',
  'Scoring model versions: drafts are edited, one version per organisation is active, retired versions are kept for history.',
  array['draft'],
  array['retired'],
  array[['draft', 'active'], ['draft', 'retired'], ['active', 'retired']]
);

create table public.scoring_model_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  version int not null check (version >= 1),
  name text not null check (char_length(name) between 3 and 120),
  description text check (description is null or char_length(description) <= 1000),
  status text not null default 'draft',
  config jsonb not null,
  created_by uuid references public.profiles (id) on delete set null,
  activated_by uuid references public.profiles (id) on delete set null,
  activated_at timestamptz,
  retired_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, version)
);

create unique index scoring_model_versions_one_active_idx on public.scoring_model_versions (organisation_id)
  where status = 'active';

create trigger scoring_model_versions_state_machine
  before insert or update of status on public.scoring_model_versions
  for each row execute function private.enforce_state_machine('scoring_model');

create trigger scoring_model_versions_set_updated_at
  before update on public.scoring_model_versions
  for each row execute function private.set_updated_at();

-- A version that has been used is a record: only drafts change.
create function private.protect_scoring_model()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' and (new.config is distinct from old.config or new.name is distinct from old.name
                                or new.description is distinct from old.description) then
    raise exception 'Only draft scoring models can be changed. Create a new version instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger scoring_model_versions_protect
  before update on public.scoring_model_versions
  for each row execute function private.protect_scoring_model();

create function private.seed_scoring_model(p_organisation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select m.id into v_id from public.scoring_model_versions m
  where m.organisation_id = p_organisation_id and m.status = 'active';
  if v_id is not null then
    return v_id;
  end if;
  insert into public.scoring_model_versions (organisation_id, version, name, description, config)
  values (p_organisation_id,
          coalesce((select max(m.version) + 1 from public.scoring_model_versions m where m.organisation_id = p_organisation_id), 1),
          'Default model',
          'Seeded defaults. The priors and the planning price are assumptions until outcome data and staff replace them.',
          private.default_scoring_config())
  returning id into v_id;
  update public.scoring_model_versions set status = 'active', activated_at = now() where id = v_id;
  return v_id;
end;
$$;

create or replace function private.seed_organisation_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.automation_controls (organisation_id, control_key, is_paused, reason)
  select new.id, t.key, t.default_paused,
         case when t.default_paused then 'Paused by default until an administrator activates it.' end
  from public.automation_control_types t
  on conflict do nothing;
  perform private.seed_mock_provider(new.id);
  perform private.seed_scoring_model(new.id);
  return new;
end;
$$;

select private.seed_scoring_model(o.id) from public.organisations o;

-- -----------------------------------------------------------------------------
-- 3. Probability estimates (STATISTICAL_MODELS.md §5)
-- -----------------------------------------------------------------------------
create table public.probability_estimates (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  model_version_id uuid not null references public.scoring_model_versions (id) on delete cascade,
  stage text not null check (stage = any (private.probability_stages())),
  segment_type text not null check (segment_type in ('organisation', 'industry', 'state')),
  segment_key text not null default '' check (char_length(segment_key) <= 40),
  prior_alpha numeric(14, 6) not null check (prior_alpha > 0),
  prior_beta numeric(14, 6) not null check (prior_beta > 0),
  prior_source text not null check (prior_source in ('configured', 'shrinkage')),
  successes int not null check (successes >= 0),
  failures int not null check (failures >= 0),
  pending int not null check (pending >= 0),
  posterior_alpha numeric(14, 6) not null check (posterior_alpha > 0),
  posterior_beta numeric(14, 6) not null check (posterior_beta > 0),
  posterior_mean numeric(8, 6) not null check (posterior_mean between 0 and 1),
  ci_low numeric(8, 6) not null check (ci_low between 0 and 1),
  ci_high numeric(8, 6) not null check (ci_high between 0 and 1),
  low_evidence boolean not null,
  -- no_data_source: the phase that records this stage's outcomes has not shipped; the prior alone.
  data_status text not null check (data_status in ('observed', 'no_data_source')),
  is_synthetic boolean not null default false,
  computed_at timestamptz not null default now(),
  unique (model_version_id, stage, segment_type, segment_key),
  check ((segment_type = 'organisation') = (segment_key = '')),
  check ((segment_type = 'organisation') = (prior_source = 'configured')),
  check (ci_low <= posterior_mean and posterior_mean <= ci_high)
);

create index probability_estimates_org_idx on public.probability_estimates (organisation_id, model_version_id);

-- -----------------------------------------------------------------------------
-- 4. Opportunities, score history and notes
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'opportunity',
  'A potential opportunity for one business. Scoring assesses it; a person qualifies (only when compliance-eligible) or disqualifies it. Outreach states arrive with Phase 4.',
  array['identified'],
  array[]::text[],
  array[
    ['identified', 'assessed'], ['identified', 'disqualified'],
    ['assessed', 'qualified'], ['assessed', 'disqualified'],
    ['qualified', 'assessed'], ['qualified', 'disqualified'],
    ['disqualified', 'assessed']
  ]
);

create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null unique references public.businesses (id) on delete cascade,
  status text not null default 'identified',
  compliance_status text not null default 'needs_review'
    check (compliance_status in ('eligible', 'needs_review', 'ineligible')),
  compliance_reasons jsonb not null default '[]'::jsonb check (jsonb_typeof(compliance_reasons) = 'array'),
  compliance_checked_at timestamptz not null default now(),
  -- Latest score, denormalised for lists (history in opportunity_scores).
  score int check (score is null or score between 0 and 100),
  expected_value_micros bigint,
  expected_revenue_micros bigint check (expected_revenue_micros is null or expected_revenue_micros >= 0),
  expected_cases numeric(10, 4),
  score_flags text[] not null default '{}'::text[],
  model_version_id uuid references public.scoring_model_versions (id) on delete set null,
  scored_at timestamptz,
  -- Lead management.
  owner_id uuid references public.profiles (id) on delete set null,
  next_action text check (next_action is null or char_length(next_action) between 1 and 300),
  next_action_due_at timestamptz,
  qualified_by uuid references public.profiles (id) on delete set null,
  qualified_at timestamptz,
  qualification_note text check (qualification_note is null or char_length(qualification_note) <= 1000),
  disqualification_code text check (disqualification_code is null or disqualification_code in (
    'not_a_fit', 'no_legitimate_cases', 'compliance', 'duplicate', 'business_closed', 'other'
  )),
  disqualification_reason text check (disqualification_reason is null or char_length(disqualification_reason) <= 1000),
  disqualified_by uuid references public.profiles (id) on delete set null,
  disqualified_at timestamptz,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Spec §8: a high expected profit must never override a compliance restriction.
  constraint opportunities_qualified_requires_eligible check (status <> 'qualified' or compliance_status = 'eligible'),
  check ((status = 'disqualified') = (disqualification_code is not null))
);

create index opportunities_org_status_idx on public.opportunities (organisation_id, status, score desc nulls last, id desc);
create index opportunities_org_created_idx on public.opportunities (organisation_id, created_at desc, id desc);
create index opportunities_owner_idx on public.opportunities (owner_id) where owner_id is not null;

create trigger opportunities_state_machine
  before insert or update of status on public.opportunities
  for each row execute function private.enforce_state_machine('opportunity');

create trigger opportunities_set_updated_at
  before update on public.opportunities
  for each row execute function private.set_updated_at();

create table public.opportunity_scores (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  opportunity_id uuid not null references public.opportunities (id) on delete cascade,
  model_version_id uuid not null references public.scoring_model_versions (id) on delete cascade,
  scorer_version text not null check (scorer_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  job_id uuid references public.background_jobs (id) on delete set null,
  score int not null check (score between 0 and 100),
  components jsonb not null check (jsonb_typeof(components) = 'object'),
  probabilities jsonb not null check (jsonb_typeof(probabilities) = 'object'),
  inputs jsonb not null check (jsonb_typeof(inputs) = 'object'),
  expected_cases numeric(10, 4) not null check (expected_cases >= 0),
  expected_revenue_micros bigint not null check (expected_revenue_micros >= 0),
  expected_costs jsonb not null check (jsonb_typeof(expected_costs) = 'object'),
  expected_contribution_micros bigint not null,
  flags text[] not null default '{}'::text[],
  compliance_status text not null check (compliance_status in ('eligible', 'needs_review', 'ineligible')),
  is_synthetic boolean not null default false,
  scored_at timestamptz not null default now()
);

create index opportunity_scores_opportunity_idx on public.opportunity_scores (opportunity_id, scored_at desc);
create unique index opportunity_scores_job_idx on public.opportunity_scores (job_id, opportunity_id) where job_id is not null;

create table public.opportunity_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  opportunity_id uuid not null references public.opportunities (id) on delete cascade,
  author_id uuid references public.profiles (id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index opportunity_notes_opportunity_idx on public.opportunity_notes (opportunity_id, created_at desc);

create function private.prevent_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only.', tg_table_name using errcode = '42501';
end;
$$;

create trigger opportunity_scores_append_only
  before update on public.opportunity_scores
  for each row execute function private.prevent_update();
create trigger opportunity_notes_append_only
  before update on public.opportunity_notes
  for each row execute function private.prevent_update();

-- -----------------------------------------------------------------------------
-- 5. Events and handlers
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('opportunity.identified', 1, 'opportunity', 'A business with potential review cases became a potential opportunity.', true),
  ('opportunity.scored', 1, 'opportunity', 'An opportunity was scored with the active scoring model.', false),
  ('opportunity.status_changed', 1, 'opportunity', 'An opportunity was qualified, disqualified, reopened, or lost eligibility.', true),
  ('opportunity.lead_updated', 1, 'opportunity', 'A lead''s owner or next action changed.', true),
  ('scoring.model_changed', 1, 'scoring_model_version', 'A scoring model version was activated.', true),
  ('statistics.refresh_requested', 1, 'organisation', 'Probability estimates were due for a refresh (schedule or staff).', false),
  ('statistics.estimates_refreshed', 1, 'organisation', 'Probability estimates were recomputed from outcome data.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('opportunity.score',
   'Scores one business''s opportunity with the active scoring model and current probability estimates.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null),
  ('opportunity.rescore_sweep',
   'Queues rescoring for every opportunity, in batches, after the model or its estimates changed materially.',
   'business', 'jobs_bulk', 5, 10, 600, 60, '{all_automation}', null),
  ('statistics.refresh_estimates',
   'Recomputes Beta-Binomial probability estimates per stage and segment from recorded outcomes.',
   'business', 'jobs_default', 5, 10, 600, 120, '{all_automation}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('review.assessment_completed', 'opportunity.score'),
  ('review.assessment_verified', 'opportunity.score'),
  ('statistics.estimates_refreshed', 'opportunity.rescore_sweep'),
  ('statistics.refresh_requested', 'statistics.refresh_estimates'),
  ('scoring.model_changed', 'statistics.refresh_estimates');

-- -----------------------------------------------------------------------------
-- 6. Compliance (separate from scoring; fail closed)
-- -----------------------------------------------------------------------------
create function private.opportunity_compliance(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_assessed int;
  v_confirmed int;
  v_flagged int;
  v_review int;
begin
  select b.status into v_status from public.businesses b where b.id = p_business_id;
  if v_status is distinct from 'active' then
    return jsonb_build_object('status', 'ineligible', 'reasons', jsonb_build_array('The business is not active.'));
  end if;
  select count(a.id),
         count(a.id) filter (where a.verification_status <> 'unverified' and a.verified_eligibility = 'potentially_eligible'),
         count(a.id) filter (where a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'),
         count(a.id) filter (where a.verification_status <> 'unverified' and a.verified_eligibility = 'needs_review')
  into v_assessed, v_confirmed, v_flagged, v_review
  from public.review_cache c
  join public.review_assessments a on a.id = c.current_assessment_id
  where c.business_id = p_business_id and c.retain_until > now();

  -- Only reviews a person confirmed make a business eligible. Assessor flags,
  -- ratings and expected value never do.
  if v_confirmed > 0 then
    return jsonb_build_object('status', 'eligible', 'reasons', jsonb_build_array(
      format('%s review(s) confirmed by a person as potential policy violations.', v_confirmed)));
  end if;
  if v_flagged > 0 then
    return jsonb_build_object('status', 'needs_review', 'reasons', jsonb_build_array(
      format('%s flagged review(s) await human verification.', v_flagged)));
  end if;
  if v_review > 0 then
    return jsonb_build_object('status', 'needs_review', 'reasons', jsonb_build_array(
      format('%s review(s) need legal review or the business''s records before any dispute.', v_review)));
  end if;
  if v_assessed = 0 then
    return jsonb_build_object('status', 'needs_review', 'reasons', jsonb_build_array('No reviews have been assessed.'));
  end if;
  return jsonb_build_object('status', 'ineligible', 'reasons', jsonb_build_array(
    'No review has an identifiable policy violation. Negative reviews alone are never grounds for a dispute.'));
end;
$$;

create function private.refresh_opportunity_compliance(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v jsonb;
  v_next text;
  v_name text;
begin
  select * into v_o from public.opportunities o where o.business_id = p_business_id for update;
  if not found then
    return;
  end if;
  v := private.opportunity_compliance(p_business_id);
  v_next := case when v_o.status = 'qualified' and v ->> 'status' <> 'eligible' then 'assessed' else v_o.status end;
  if v ->> 'status' = v_o.compliance_status and v -> 'reasons' = v_o.compliance_reasons and v_next = v_o.status then
    return;
  end if;
  -- One statement, so the qualified-requires-eligible check holds throughout.
  update public.opportunities set
    compliance_status = v ->> 'status',
    compliance_reasons = v -> 'reasons',
    compliance_checked_at = now(),
    status = v_next
  where id = v_o.id;

  if v_next <> v_o.status then
    select b.display_name into v_name from public.businesses b where b.id = p_business_id;
    perform private.write_audit(
      v_o.organisation_id, 'system', null, 'opportunity.compliance_lost', 'opportunity', v_o.id::text,
      'Compliance eligibility changed after the opportunity was qualified.',
      jsonb_build_object('status', v_o.status, 'compliance_status', v_o.compliance_status),
      jsonb_build_object('status', v_next, 'compliance_status', v ->> 'status', 'reasons', v -> 'reasons'),
      null, 'opportunities'
    );
    perform private.raise_exception_record(
      v_o.organisation_id, 'opportunity.compliance_lost', 'warning',
      left('Qualified lead lost compliance eligibility: ' || coalesce(v_name, 'unknown business'), 300),
      'The lead went back to "assessed". ' || coalesce(v -> 'reasons' ->> 0, ''),
      jsonb_build_object('opportunity_id', v_o.id, 'business_id', p_business_id),
      'opportunity', v_o.id, 'opportunity_compliance:' || v_o.id::text, null
    );
    perform private.publish_event(
      v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
      jsonb_build_object('business_id', p_business_id, 'from', v_o.status, 'to', v_next,
                         'reason_code', 'compliance_changed'),
      'opportunity.status_changed:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
      'system', null, 'opportunities', null, null, null, null, v_o.is_synthetic
    );
  end if;
end;
$$;

-- Indicators are refreshed on every path that changes reviews or their
-- assessments (retrieval, assessment, verification, merge, retention), so
-- compliance follows them in the same transaction.
create function private.on_review_indicators_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.refresh_opportunity_compliance(new.business_id);
  return null;
end;
$$;

create trigger business_review_indicators_compliance
  after insert or update on public.business_review_indicators
  for each row execute function private.on_review_indicators_changed();

create function private.on_business_status_opportunities()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
begin
  select * into v_o from public.opportunities o where o.business_id = new.id for update;
  if not found then
    return null;
  end if;
  if new.status = 'merged' and v_o.status <> 'disqualified' then
    update public.opportunities set
      status = 'disqualified', disqualification_code = 'duplicate',
      disqualification_reason = 'The business was merged into another record.', disqualified_at = now(),
      compliance_status = 'ineligible', compliance_reasons = jsonb_build_array('The business is not active.'),
      compliance_checked_at = now()
    where id = v_o.id;
    perform private.publish_event(
      v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
      jsonb_build_object('business_id', new.id, 'from', v_o.status, 'to', 'disqualified', 'reason_code', 'merged'),
      'opportunity.status_changed:' || v_o.id::text || ':merged', 'system', null, 'opportunities',
      null, null, null, null, v_o.is_synthetic
    );
  else
    perform private.refresh_opportunity_compliance(new.id);
  end if;
  return null;
end;
$$;

create trigger businesses_opportunity_status
  after update of status on public.businesses
  for each row when (old.status is distinct from new.status)
  execute function private.on_business_status_opportunities();

-- -----------------------------------------------------------------------------
-- 7. Internals
-- -----------------------------------------------------------------------------
create function private.active_scoring_model(p_organisation_id uuid)
returns public.scoring_model_versions
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.scoring_model_versions m where m.organisation_id = p_organisation_id and m.status = 'active';
$$;

create function private.enqueue_opportunity_score(p_business_id uuid, p_key text, p_correlation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    return null;
  end if;
  return private.create_job(v_b.organisation_id, 'opportunity.score', jsonb_build_object('business_id', v_b.id),
                            p_key, p_correlation_id, null, 0, null, v_b.is_synthetic);
end;
$$;

-- Cron (hourly): asks for fresh estimates, and scores any business whose
-- reviews show potential cases but has no opportunity yet (e.g. after a merge).
create function private.hourly_intelligence_sweep()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_hour text := to_char(date_trunc('hour', now()), 'YYYYMMDDHH24');
  v_business uuid;
  v_count int := 0;
begin
  for v_org in
    select m.organisation_id from public.scoring_model_versions m where m.status = 'active' order by 1
  loop
    perform private.publish_event(
      v_org, 'statistics.refresh_requested', 'organisation', v_org, jsonb_build_object('trigger', 'schedule'),
      'statistics.refresh_requested:' || v_org::text || ':' || v_hour, 'system', null, 'statistics',
      null, null, null, null, false
    );
    v_count := v_count + 1;
    for v_business in
      select i.business_id from public.business_review_indicators i
      join public.businesses b on b.id = i.business_id
      where i.organisation_id = v_org and b.status = 'active'
        and i.flagged_count + i.confirmed_count + i.needs_review_count > 0
        and not exists (select 1 from public.opportunities o where o.business_id = i.business_id)
      limit 200
    loop
      perform private.enqueue_opportunity_score(v_business, 'opportunity.score:sweep:' || v_business::text || ':' || v_hour, null);
    end loop;
  end loop;
  return v_count;
end;
$$;

select cron.schedule('riq-intelligence-hourly', '23 * * * *', 'select private.hourly_intelligence_sweep()');

-- -----------------------------------------------------------------------------
-- 8. Worker RPCs (service role only)
-- -----------------------------------------------------------------------------
create function public.opportunity_score_begin(p_business_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_i public.business_review_indicators%rowtype;
  v_o public.opportunities%rowtype;
  v_m public.scoring_model_versions%rowtype;
  v_c jsonb;
  v_costs bigint;
begin
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_active');
  end if;
  select * into v_i from public.business_review_indicators i where i.business_id = v_b.id;
  select * into v_o from public.opportunities o where o.business_id = v_b.id for update;
  if v_o.id is null and (v_i.business_id is null or v_i.flagged_count + v_i.confirmed_count + v_i.needs_review_count = 0) then
    -- Nothing that could become a legitimate case: not an opportunity.
    return jsonb_build_object('action', 'skip', 'reason', 'no_potential_cases');
  end if;
  v_m := private.active_scoring_model(v_b.organisation_id);
  if v_m.id is null then
    perform private.raise_exception_record(
      v_b.organisation_id, 'opportunity.no_scoring_model', 'warning', 'No active scoring model',
      'Opportunities cannot be scored until a scoring model is active.', '{}'::jsonb, null, null,
      'no_scoring_model:' || v_b.organisation_id::text, v_job.correlation_id
    );
    return jsonb_build_object('action', 'skip', 'reason', 'no_active_model');
  end if;

  if v_o.id is null then
    v_c := private.opportunity_compliance(v_b.id);
    insert into public.opportunities (organisation_id, business_id, compliance_status, compliance_reasons, is_synthetic)
    values (v_b.organisation_id, v_b.id, v_c ->> 'status', v_c -> 'reasons', v_b.is_synthetic)
    returning * into v_o;
    perform private.publish_event(
      v_b.organisation_id, 'opportunity.identified', 'opportunity', v_o.id,
      jsonb_build_object('business_id', v_b.id, 'compliance_status', v_o.compliance_status),
      'opportunity.identified:' || v_o.id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_b.is_synthetic
    );
  end if;

  select coalesce(sum(pr.cost_micros), 0) into v_costs from public.provider_requests pr where pr.business_id = v_b.id;

  return jsonb_build_object(
    'action', 'score',
    'opportunity_id', v_o.id,
    'business_id', v_b.id,
    'model_version_id', v_m.id,
    'config', v_m.config,
    'industry_key', v_b.industry_key,
    'input', jsonb_build_object(
      'industry_key', v_b.industry_key,
      'has_phone', v_b.phone_e164 is not null,
      'has_website', v_b.website_domain is not null,
      'reported_review_count', v_i.reported_review_count,
      'retrieved_count', coalesce(v_i.retrieved_count, 0),
      'dataset', coalesce(v_i.dataset, 'none'),
      'negative_share', v_i.negative_share,
      'recent_negative_count', coalesce(v_i.recent_negative_count, 0),
      'confirmed_cases', coalesce(v_i.confirmed_count, 0),
      'flagged_unverified', coalesce(v_i.flagged_count, 0),
      'costs_to_date_micros', v_costs
    ),
    'estimates', (select coalesce(jsonb_agg(jsonb_build_object(
                    'stage', e.stage, 'segment_type', e.segment_type, 'segment_key', e.segment_key,
                    'posterior_mean', e.posterior_mean, 'successes', e.successes, 'failures', e.failures,
                    'low_evidence', e.low_evidence) order by e.stage, e.segment_type), '[]'::jsonb)
                  from public.probability_estimates e
                  where e.model_version_id = v_m.id
                    and (e.segment_type = 'organisation'
                         or (e.segment_type = 'industry' and e.segment_key = v_b.industry_key)
                         or (e.segment_type = 'state' and e.segment_key = v_b.state))),
    'is_synthetic', v_b.is_synthetic
  );
end;
$$;

create function public.record_opportunity_score(
  p_opportunity_id uuid,
  p_job_id uuid,
  p_lease_token uuid,
  p_model_version_id uuid,
  p_scorer_version text,
  p_result jsonb,
  p_inputs jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_o public.opportunities%rowtype;
  v_key text;
  v_costs bigint := 0;
  v_revenue bigint;
  v_contribution bigint;
  v_score int;
  v_flags text[];
  v_id bigint;
begin
  select * into v_o from public.opportunities o
  where o.id = p_opportunity_id and o.organisation_id = v_job.organisation_id for update;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.opportunity_scores s where s.job_id = p_job_id and s.opportunity_id = v_o.id) then
    return jsonb_build_object('duplicate', true, 'score', v_o.score);
  end if;
  if not exists (select 1 from public.scoring_model_versions m
                 where m.id = p_model_version_id and m.organisation_id = v_o.organisation_id) then
    raise exception 'Unknown scoring model version.' using errcode = '22023';
  end if;
  if coalesce(p_scorer_version, '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then
    raise exception 'The scorer version is not valid.' using errcode = '22023';
  end if;
  perform private.cfg_require_keys(p_result, array[
    'score', 'components', 'probabilities', 'expected_cases', 'expected_revenue_micros', 'expected_costs_micros',
    'expected_contribution_micros', 'flags'], 'The score result');
  perform private.cfg_require_keys(p_result -> 'components', private.score_components(), 'Score components');
  foreach v_key in array private.score_components() loop
    perform private.cfg_number(p_result -> 'components', v_key, 'Component ' || v_key, 0, 100, true);
  end loop;
  perform private.cfg_require_keys(p_result -> 'expected_costs_micros',
    array['acquisition', 'negotiation', 'delivery', 'monitoring', 'collection'], 'Expected costs');
  foreach v_key in array array['acquisition', 'negotiation', 'delivery', 'monitoring', 'collection'] loop
    v_costs := v_costs + private.cfg_number(p_result -> 'expected_costs_micros', v_key, 'Expected ' || v_key || ' cost',
                                            0, 1000000000000, true)::bigint;
  end loop;
  v_score := private.cfg_number(p_result, 'score', 'The score', 0, 100, true)::int;
  v_revenue := private.cfg_number(p_result, 'expected_revenue_micros', 'Expected revenue', 0, 1000000000000, true)::bigint;
  v_contribution := private.cfg_number(p_result, 'expected_contribution_micros', 'Expected contribution',
                                       -1000000000000, 1000000000000, true)::bigint;
  perform private.cfg_number(p_result, 'expected_cases', 'Expected cases', 0, 100000, false);
  -- Integer micros throughout, and the arithmetic must hold exactly.
  if v_contribution <> v_revenue - v_costs then
    raise exception 'Expected contribution must equal expected revenue minus expected costs.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_result -> 'flags') <> 'array' or jsonb_typeof(p_result -> 'probabilities') <> 'object'
     or p_inputs is null or jsonb_typeof(p_inputs) <> 'object' then
    raise exception 'Flags, probabilities and inputs are required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(f), '{}') into v_flags from jsonb_array_elements_text(p_result -> 'flags') f;
  if not (v_flags <@ array['sample_only', 'no_reviews', 'prior_only', 'low_evidence', 'unverified_cases']) then
    raise exception 'Unknown score flag.' using errcode = '22023';
  end if;

  insert into public.opportunity_scores (
    organisation_id, opportunity_id, model_version_id, scorer_version, job_id, score, components, probabilities,
    inputs, expected_cases, expected_revenue_micros, expected_costs, expected_contribution_micros, flags,
    compliance_status, is_synthetic
  ) values (
    v_o.organisation_id, v_o.id, p_model_version_id, p_scorer_version, p_job_id, v_score, p_result -> 'components',
    p_result -> 'probabilities', p_inputs, (p_result ->> 'expected_cases')::numeric, v_revenue,
    p_result -> 'expected_costs_micros', v_contribution, v_flags, v_o.compliance_status, v_o.is_synthetic
  )
  returning id into v_id;

  update public.opportunities set
    score = v_score,
    expected_value_micros = v_contribution,
    expected_revenue_micros = v_revenue,
    expected_cases = (p_result ->> 'expected_cases')::numeric,
    score_flags = v_flags,
    model_version_id = p_model_version_id,
    scored_at = now(),
    status = case when status = 'identified' then 'assessed' else status end
  where id = v_o.id;

  perform private.publish_event(
    v_o.organisation_id, 'opportunity.scored', 'opportunity', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'score', v_score, 'expected_contribution_micros', v_contribution,
                       'model_version_id', p_model_version_id, 'flags', to_jsonb(v_flags)),
    'opportunity.scored:' || v_o.id::text || ':' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
    v_job.correlation_id, v_job.event_id, null, null, v_o.is_synthetic
  );
  return jsonb_build_object('duplicate', false, 'score', v_score, 'score_id', v_id);
end;
$$;

create function public.opportunity_rescore_sweep(p_job_id uuid, p_lease_token uuid, p_after uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_o record;
  v_last uuid;
  v_count int := 0;
begin
  for v_o in
    select o.id, o.business_id from public.opportunities o
    join public.businesses b on b.id = o.business_id
    where o.organisation_id = v_job.organisation_id and o.status <> 'disqualified' and b.status = 'active'
      and (p_after is null or o.id > p_after)
    order by o.id
    limit 200
  loop
    perform private.enqueue_opportunity_score(v_o.business_id, 'opportunity.score:' || p_job_id::text || ':' || v_o.id::text,
                                              v_job.correlation_id);
    v_last := v_o.id;
    v_count := v_count + 1;
  end loop;
  if v_count = 200 then
    perform private.create_job(v_job.organisation_id, 'opportunity.rescore_sweep', jsonb_build_object('after', v_last),
                               'opportunity.rescore_sweep:' || p_job_id::text, v_job.correlation_id, null, 0, null,
                               v_job.is_synthetic);
  end if;
  return jsonb_build_object('enqueued', v_count, 'done', v_count < 200);
end;
$$;

create function public.statistics_outcome_counts(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_m public.scoring_model_versions%rowtype := private.active_scoring_model(v_job.organisation_id);
  -- Synthetic outcomes never feed a live organisation's estimates (STATISTICAL_MODELS.md §1.6).
  -- In simulation everything is synthetic, so it is used and the estimates are labelled synthetic.
  v_live boolean := coalesce((select o.execution_mode = 'live' from public.organisations o
                              where o.id = v_job.organisation_id), false);
  v_stages jsonb;
  v_synthetic boolean;
begin
  if v_m.id is null then
    return jsonb_build_object('action', 'skip', 'reason', 'no_active_model');
  end if;

  -- Outcomes with a data source in Phase 3. Each row is one unit of the
  -- stage's analysis unit (stages.ts); rows without an outcome are not counted.
  with obs as (
    select 'suitable_prospect'::text as stage, b.industry_key, b.state,
           case when o.status = 'qualified' then 's'
                when o.status = 'disqualified' and o.disqualified_by is not null
                     and o.disqualification_code <> 'duplicate' then 'f'
                when o.status in ('identified', 'assessed') then 'p' end as outcome,
           o.is_synthetic
    from public.opportunities o join public.businesses b on b.id = o.business_id
    where o.organisation_id = v_job.organisation_id and not (v_live and o.is_synthetic)
    union all
    select 'flag_confirmation', b.industry_key, b.state,
           case when a.verification_status = 'unverified' then 'p'
                when a.verified_eligibility = 'potentially_eligible' then 's' else 'f' end,
           a.is_synthetic
    from public.review_assessments a join public.businesses b on b.id = a.business_id
    where a.organisation_id = v_job.organisation_id and a.eligibility = 'potentially_eligible'
      and not (v_live and a.is_synthetic)
  ),
  counted as (select * from obs where outcome is not null)
  select
    coalesce((select bool_or(c.is_synthetic) from counted c), false),
    (select jsonb_agg(jsonb_build_object(
       'stage', st.key,
       'has_data_source', st.key in ('suitable_prospect', 'flag_confirmation'),
       'organisation', (select jsonb_build_object(
                          'successes', count(*) filter (where x.outcome = 's'),
                          'failures', count(*) filter (where x.outcome = 'f'),
                          'pending', count(*) filter (where x.outcome = 'p'))
                        from counted x where x.stage = st.key),
       'industries', (select coalesce(jsonb_agg(jsonb_build_object('key', g.k, 'successes', g.s, 'failures', g.f,
                                                                   'pending', g.p) order by g.k), '[]'::jsonb)
                      from (select x.industry_key as k, count(*) filter (where x.outcome = 's') as s,
                                   count(*) filter (where x.outcome = 'f') as f,
                                   count(*) filter (where x.outcome = 'p') as p
                            from counted x where x.stage = st.key and x.industry_key is not null
                            group by x.industry_key) g),
       'states', (select coalesce(jsonb_agg(jsonb_build_object('key', g.k, 'successes', g.s, 'failures', g.f,
                                                               'pending', g.p) order by g.k), '[]'::jsonb)
                  from (select x.state as k, count(*) filter (where x.outcome = 's') as s,
                               count(*) filter (where x.outcome = 'f') as f,
                               count(*) filter (where x.outcome = 'p') as p
                        from counted x where x.stage = st.key and x.state is not null
                        group by x.state) g)
     ) order by st.ord)
     from unnest(private.probability_stages()) with ordinality as st(key, ord))
  into v_synthetic, v_stages;

  return jsonb_build_object('action', 'compute', 'model_version_id', v_m.id, 'config', v_m.config,
                            'stages', v_stages, 'is_synthetic', v_synthetic);
end;
$$;

create function private.parse_probability_estimates(p_estimates jsonb)
returns table (
  stage text, segment_type text, segment_key text, prior_alpha numeric, prior_beta numeric, prior_source text,
  successes int, failures int, pending int, posterior_alpha numeric, posterior_beta numeric,
  posterior_mean numeric, ci_low numeric, ci_high numeric, low_evidence boolean, data_status text
)
language sql
immutable
set search_path = ''
as $$
  select * from jsonb_to_recordset(p_estimates) as x(
    stage text, segment_type text, segment_key text, prior_alpha numeric, prior_beta numeric, prior_source text,
    successes int, failures int, pending int, posterior_alpha numeric, posterior_beta numeric,
    posterior_mean numeric, ci_low numeric, ci_high numeric, low_evidence boolean, data_status text);
$$;

create function public.record_probability_estimates(
  p_job_id uuid, p_lease_token uuid, p_model_version_id uuid, p_estimates jsonb, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_bad int;
  v_material boolean;
  v_count int;
  v_deleted int;
begin
  if not exists (select 1 from public.scoring_model_versions m
                 where m.id = p_model_version_id and m.organisation_id = v_job.organisation_id) then
    raise exception 'Unknown scoring model version.' using errcode = '22023';
  end if;
  if p_estimates is null or jsonb_typeof(p_estimates) <> 'array' or jsonb_array_length(p_estimates) > 2000 then
    raise exception 'Estimates must be an array of at most 2000 rows.' using errcode = '22023';
  end if;

  begin
    select count(*) into v_bad from private.parse_probability_estimates(p_estimates);
  exception when others then
    raise exception 'An estimate row has a field of the wrong type.' using errcode = '22023';
  end;

  -- The posterior must follow from the prior and the counts (Beta-Binomial conjugacy).
  select count(*) into v_bad from private.parse_probability_estimates(p_estimates) e
  where e.stage is null or not (e.stage = any (private.probability_stages()))
     or e.segment_type is null or e.segment_key is null or e.prior_source is null or e.data_status is null
     or e.successes is null or e.failures is null or e.pending is null or e.low_evidence is null
     or e.successes < 0 or e.failures < 0 or e.pending < 0
     or abs(e.posterior_alpha - (e.prior_alpha + e.successes)) > 0.00001
     or abs(e.posterior_beta - (e.prior_beta + e.failures)) > 0.00001
     or abs(e.posterior_mean - e.posterior_alpha / (e.posterior_alpha + e.posterior_beta)) > 0.00001;
  if v_bad > 0 then
    raise exception '% estimate row(s) are inconsistent with the Beta-Binomial model.', v_bad using errcode = '22023';
  end if;

  select exists (
    select 1 from private.parse_probability_estimates(p_estimates) e
    left join public.probability_estimates p
      on p.model_version_id = p_model_version_id and p.stage = e.stage and p.segment_type = e.segment_type
         and p.segment_key = e.segment_key
    where p.id is null or abs(p.posterior_mean - e.posterior_mean) > 0.005
  ) into v_material;

  delete from public.probability_estimates p
  where p.model_version_id = p_model_version_id
    and not exists (select 1 from private.parse_probability_estimates(p_estimates) e where e.stage = p.stage and e.segment_type = p.segment_type
                                                    and e.segment_key = p.segment_key);
  get diagnostics v_deleted = row_count;
  v_material := v_material or v_deleted > 0;

  insert into public.probability_estimates as p (
    organisation_id, model_version_id, stage, segment_type, segment_key, prior_alpha, prior_beta, prior_source,
    successes, failures, pending, posterior_alpha, posterior_beta, posterior_mean, ci_low, ci_high, low_evidence,
    data_status, is_synthetic, computed_at
  )
  select v_job.organisation_id, p_model_version_id, e.stage, e.segment_type, e.segment_key, e.prior_alpha,
         e.prior_beta, e.prior_source, e.successes, e.failures, e.pending, e.posterior_alpha, e.posterior_beta,
         e.posterior_mean, e.ci_low, e.ci_high, e.low_evidence, e.data_status, coalesce(p_is_synthetic, false), now()
  from private.parse_probability_estimates(p_estimates) e
  on conflict (model_version_id, stage, segment_type, segment_key) do update set
    prior_alpha = excluded.prior_alpha, prior_beta = excluded.prior_beta, prior_source = excluded.prior_source,
    successes = excluded.successes, failures = excluded.failures, pending = excluded.pending,
    posterior_alpha = excluded.posterior_alpha, posterior_beta = excluded.posterior_beta,
    posterior_mean = excluded.posterior_mean, ci_low = excluded.ci_low, ci_high = excluded.ci_high,
    low_evidence = excluded.low_evidence, data_status = excluded.data_status, is_synthetic = excluded.is_synthetic,
    computed_at = excluded.computed_at;
  get diagnostics v_count = row_count;

  perform private.publish_event(
    v_job.organisation_id, 'statistics.estimates_refreshed', 'organisation', v_job.organisation_id,
    jsonb_build_object('model_version_id', p_model_version_id, 'estimates', v_count, 'material_change', v_material),
    'statistics.estimates_refreshed:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
    v_job.correlation_id, v_job.event_id, null, null, coalesce(p_is_synthetic, false)
  );
  return jsonb_build_object('recorded', v_count, 'material_change', v_material);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.upsert_scoring_model(p_organisation_id uuid, p_model_id uuid, p_model jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'scoring.manage');
  v_name text;
  v_description text;
  v_config jsonb;
  v_before public.scoring_model_versions%rowtype;
  v_id uuid;
begin
  if p_model is null or jsonb_typeof(p_model) <> 'object' then
    raise exception 'The scoring model is required.' using errcode = '22023';
  end if;
  v_name := private.cfg_text(p_model, 'name', 'Name', 120, true);
  if char_length(v_name) < 3 then
    raise exception 'Name must be at least 3 characters.' using errcode = '22023';
  end if;
  v_description := private.cfg_text(p_model, 'description', 'Description', 1000, false);
  v_config := private.validate_scoring_config(p_model -> 'config');

  if p_model_id is null then
    insert into public.scoring_model_versions (organisation_id, version, name, description, config, created_by)
    values (p_organisation_id,
            coalesce((select max(m.version) + 1 from public.scoring_model_versions m where m.organisation_id = p_organisation_id), 1),
            v_name, v_description, v_config, v_user)
    returning id into v_id;
  else
    select * into v_before from public.scoring_model_versions m
    where m.id = p_model_id and m.organisation_id = p_organisation_id for update;
    if not found then
      raise exception 'Scoring model not found.' using errcode = 'P0002';
    end if;
    if v_before.status <> 'draft' then
      raise exception 'Only draft scoring models can be changed. Create a new version instead.' using errcode = '23514';
    end if;
    update public.scoring_model_versions set name = v_name, description = v_description, config = v_config
    where id = p_model_id;
    v_id := p_model_id;
  end if;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_model_id is null then 'scoring.model_created' else 'scoring.model_updated' end,
    'scoring_model_version', v_id::text, null,
    case when p_model_id is null then null
         else jsonb_build_object('name', v_before.name, 'config', v_before.config) end,
    jsonb_build_object('name', v_name, 'config', v_config), null, 'scoring'
  );
  return v_id;
end;
$$;

create function public.activate_scoring_model(p_model_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.scoring_model_versions%rowtype;
  v_user uuid;
  v_previous uuid;
  v_reason text := nullif(trim(p_reason), '');
begin
  select * into v_m from public.scoring_model_versions m where m.id = p_model_id for update;
  if not found then
    raise exception 'Scoring model not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_m.organisation_id, 'scoring.manage');
  if v_reason is null or char_length(v_reason) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  if v_m.status <> 'draft' then
    raise exception 'Only a draft can be activated.' using errcode = '23514';
  end if;
  perform private.validate_scoring_config(v_m.config);

  update public.scoring_model_versions set status = 'retired', retired_at = now()
  where organisation_id = v_m.organisation_id and status = 'active'
  returning id into v_previous;
  update public.scoring_model_versions set status = 'active', activated_by = v_user, activated_at = now()
  where id = v_m.id;

  perform private.write_audit(
    v_m.organisation_id, 'user', v_user::text, 'scoring.model_activated', 'scoring_model_version', v_m.id::text,
    left(v_reason, 500), jsonb_build_object('active_model_version_id', v_previous),
    jsonb_build_object('active_model_version_id', v_m.id, 'version', v_m.version), null, 'scoring'
  );
  perform private.publish_event(
    v_m.organisation_id, 'scoring.model_changed', 'scoring_model_version', v_m.id,
    jsonb_build_object('version', v_m.version, 'previous_model_version_id', v_previous),
    'scoring.model_changed:' || v_m.id::text, 'user', v_user::text, 'scoring', null, null, null, null, false
  );
end;
$$;

create function public.qualify_opportunity(p_opportunity_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_note text := nullif(trim(p_note), '');
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'The note must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  -- Re-evaluate now rather than trusting the stored status (fail closed).
  perform private.refresh_opportunity_compliance(v_o.business_id);
  select * into v_o from public.opportunities o where o.id = p_opportunity_id for update;
  if v_o.status <> 'assessed' then
    raise exception 'Only an assessed opportunity can be qualified (this one is %).', v_o.status using errcode = '23514';
  end if;
  if v_o.compliance_status <> 'eligible' then
    raise exception 'This opportunity is not compliance-eligible: %. A score or expected value cannot override that.',
      coalesce(v_o.compliance_reasons ->> 0, v_o.compliance_status) using errcode = '23514';
  end if;
  update public.opportunities set status = 'qualified', qualified_by = v_user, qualified_at = now(),
    qualification_note = v_note, owner_id = coalesce(owner_id, v_user)
  where id = v_o.id;
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.qualified', 'opportunity', v_o.id::text, v_note,
    jsonb_build_object('status', v_o.status), jsonb_build_object('status', 'qualified', 'score', v_o.score,
                                                                 'expected_value_micros', v_o.expected_value_micros),
    null, 'opportunities'
  );
  perform private.publish_event(
    v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'from', v_o.status, 'to', 'qualified', 'reason_code', null),
    'opportunity.status_changed:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'opportunities', null, null, null, null, v_o.is_synthetic
  );
end;
$$;

create function public.disqualify_opportunity(p_opportunity_id uuid, p_code text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_reason text := nullif(trim(p_reason), '');
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id for update;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  if p_code is null or p_code not in ('not_a_fit', 'no_legitimate_cases', 'compliance', 'duplicate', 'business_closed', 'other') then
    raise exception 'Choose a disqualification reason.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Explain the decision in 10 to 1000 characters.' using errcode = '22023';
  end if;
  if v_o.status = 'disqualified' then
    raise exception 'This opportunity is already disqualified.' using errcode = '23514';
  end if;
  update public.opportunities set status = 'disqualified', disqualification_code = p_code,
    disqualification_reason = v_reason, disqualified_by = v_user, disqualified_at = now()
  where id = v_o.id;
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.disqualified', 'opportunity', v_o.id::text, v_reason,
    jsonb_build_object('status', v_o.status), jsonb_build_object('status', 'disqualified', 'code', p_code),
    null, 'opportunities'
  );
  perform private.publish_event(
    v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'from', v_o.status, 'to', 'disqualified', 'reason_code', p_code),
    'opportunity.status_changed:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'opportunities', null, null, null, null, v_o.is_synthetic
  );
end;
$$;

create function public.reopen_opportunity(p_opportunity_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_reason text := nullif(trim(p_reason), '');
  v_status text;
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id for update;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  if v_reason is null or char_length(v_reason) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Explain the decision in 10 to 1000 characters.' using errcode = '22023';
  end if;
  if v_o.status <> 'disqualified' then
    raise exception 'Only a disqualified opportunity can be reopened.' using errcode = '23514';
  end if;
  select b.status into v_status from public.businesses b where b.id = v_o.business_id;
  if v_status <> 'active' then
    raise exception 'The business is %, so its opportunity cannot be reopened.', v_status using errcode = '23514';
  end if;
  update public.opportunities set status = 'assessed', disqualification_code = null, disqualification_reason = null,
    disqualified_by = null, disqualified_at = null
  where id = v_o.id;
  perform private.refresh_opportunity_compliance(v_o.business_id);
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.reopened', 'opportunity', v_o.id::text, v_reason,
    jsonb_build_object('status', 'disqualified', 'code', v_o.disqualification_code),
    jsonb_build_object('status', 'assessed'), null, 'opportunities'
  );
  perform private.publish_event(
    v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'from', 'disqualified', 'to', 'assessed', 'reason_code', null),
    'opportunity.status_changed:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'opportunities', null, null, null, null, v_o.is_synthetic
  );
end;
$$;

create function public.update_lead(p_opportunity_id uuid, p_changes jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_owner uuid;
  v_action text;
  v_due timestamptz;
  v_changed text[] := '{}';
  v_keys text[];
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id for update;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_changes) k;
  if cardinality(v_keys) = 0 or not (v_keys <@ array['owner_id', 'next_action', 'next_action_due_at']) then
    raise exception 'Only the owner and next action of a lead can be changed here.' using errcode = '22023';
  end if;
  if v_o.status <> 'qualified' then
    raise exception 'Only qualified opportunities are leads.' using errcode = '23514';
  end if;

  v_owner := v_o.owner_id;
  v_action := v_o.next_action;
  v_due := v_o.next_action_due_at;
  if p_changes ? 'owner_id' then
    v_owner := private.try_uuid(p_changes ->> 'owner_id');
    if p_changes ->> 'owner_id' is not null and (v_owner is null or not exists (
      select 1 from public.memberships m
      where m.organisation_id = v_o.organisation_id and m.profile_id = v_owner and m.status = 'active')) then
      raise exception 'The owner must be an active member of this organisation.' using errcode = '22023';
    end if;
    if v_owner is distinct from v_o.owner_id then v_changed := array_append(v_changed, 'owner_id'); end if;
  end if;
  if p_changes ? 'next_action' then
    v_action := nullif(trim(p_changes ->> 'next_action'), '');
    if v_action is not null and char_length(v_action) > 300 then
      raise exception 'The next action must be 300 characters or fewer.' using errcode = '22023';
    end if;
    if v_action is distinct from v_o.next_action then v_changed := array_append(v_changed, 'next_action'); end if;
  end if;
  if p_changes ? 'next_action_due_at' then
    begin
      v_due := (p_changes ->> 'next_action_due_at')::timestamptz;
    exception when others then
      raise exception 'The due date is not valid.' using errcode = '22023';
    end;
    if v_due is distinct from v_o.next_action_due_at then v_changed := array_append(v_changed, 'next_action_due_at'); end if;
  end if;
  if cardinality(v_changed) = 0 then
    return;
  end if;

  update public.opportunities set owner_id = v_owner, next_action = v_action, next_action_due_at = v_due
  where id = v_o.id;
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.lead_updated', 'opportunity', v_o.id::text, null,
    jsonb_build_object('owner_id', v_o.owner_id, 'next_action', v_o.next_action, 'next_action_due_at', v_o.next_action_due_at),
    jsonb_build_object('owner_id', v_owner, 'next_action', v_action, 'next_action_due_at', v_due),
    null, 'opportunities'
  );
  perform private.publish_event(
    v_o.organisation_id, 'opportunity.lead_updated', 'opportunity', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'changed', to_jsonb(v_changed)),
    'opportunity.lead_updated:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'opportunities', null, null, null, null, v_o.is_synthetic
  );
end;
$$;

create function public.add_opportunity_note(p_opportunity_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_body text := nullif(trim(p_body), '');
  v_id uuid;
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  if v_body is null or char_length(v_body) > 2000 then
    raise exception 'A note needs 1 to 2000 characters.' using errcode = '22023';
  end if;
  insert into public.opportunity_notes (organisation_id, opportunity_id, author_id, body)
  values (v_o.organisation_id, v_o.id, v_user, v_body)
  returning id into v_id;
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.note_added', 'opportunity', v_o.id::text, null, null,
    jsonb_build_object('note_id', v_id), null, 'opportunities'
  );
  return v_id;
end;
$$;

create function public.request_opportunity_rescore(p_opportunity_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v_user uuid;
  v_job uuid;
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'opportunities.manage');
  -- Repeated clicks within a minute collapse into one job.
  v_job := private.enqueue_opportunity_score(
    v_o.business_id, 'opportunity.score:staff:' || v_o.id::text || ':' || floor(extract(epoch from now()) / 60)::bigint::text, null);
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'opportunity.rescore_requested', 'opportunity', v_o.id::text, null,
    null, jsonb_build_object('job_id', v_job), null, 'opportunities'
  );
  return v_job;
end;
$$;

create function public.request_statistics_refresh(p_organisation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'analytics.read');
  v_event uuid;
begin
  v_event := private.publish_event(
    p_organisation_id, 'statistics.refresh_requested', 'organisation', p_organisation_id,
    jsonb_build_object('trigger', 'staff'),
    'statistics.refresh_requested:' || p_organisation_id::text || ':staff:' || floor(extract(epoch from now()) / 60)::bigint::text,
    'user', v_user::text, 'statistics', null, null, null, null, false
  );
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'statistics.refresh_requested', 'organisation', p_organisation_id::text,
    null, null, jsonb_build_object('event_id', v_event), null, 'statistics'
  );
  return v_event;
end;
$$;

create function public.list_opportunities(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'opportunities.read');
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_view text := coalesce(nullif(v_filters ->> 'view', ''), 'opportunities');
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'open');
  v_compliance text := coalesce(nullif(v_filters ->> 'compliance', ''), 'all');
  v_sort text := coalesce(nullif(v_filters ->> 'sort', ''), 'score');
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_owner text := nullif(v_filters ->> 'owner', '');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_owner_id uuid;
  v_cursor_k numeric;
  v_cursor_id uuid;
  v_rows jsonb;
begin
  if v_view not in ('opportunities', 'leads')
     or v_status not in ('open', 'all', 'identified', 'assessed', 'qualified', 'disqualified')
     or v_compliance not in ('all', 'eligible', 'needs_review', 'ineligible')
     or v_sort not in ('score', 'value', 'recent', 'due')
     or v_synthetic not in ('all', 'synthetic', 'real') then
    raise exception 'Unknown opportunity filter.' using errcode = '22023';
  end if;
  if v_owner = 'me' then
    v_owner_id := v_user;
  elsif v_owner is not null then
    v_owner_id := private.try_uuid(v_owner);
    if v_owner_id is null then
      raise exception 'Unknown opportunity filter.' using errcode = '22023';
    end if;
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_k := (v_filters #>> '{cursor,k}')::numeric;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown opportunity filter.' using errcode = '22023';
    end;
  end if;

  select coalesce(jsonb_agg(r order by (r ->> 'sort_key')::numeric desc, r ->> 'id' desc), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'id', o.id, 'status', o.status, 'compliance_status', o.compliance_status,
      'compliance_reasons', o.compliance_reasons, 'score', o.score,
      'expected_value_micros', o.expected_value_micros, 'expected_revenue_micros', o.expected_revenue_micros,
      'expected_cases', o.expected_cases, 'score_flags', to_jsonb(o.score_flags), 'scored_at', o.scored_at,
      'owner_id', o.owner_id, 'next_action', o.next_action, 'next_action_due_at', o.next_action_due_at,
      'qualified_at', o.qualified_at, 'disqualification_code', o.disqualification_code,
      'is_synthetic', o.is_synthetic, 'created_at', o.created_at,
      'business', private.business_summary(o.business_id),
      'industry_key', b.industry_key, 'state', b.state,
      'flagged_count', coalesce(i.flagged_count, 0), 'confirmed_count', coalesce(i.confirmed_count, 0),
      'dataset', coalesce(i.dataset, 'none'),
      'sort_key', k.sort_key
    ) as r
    from public.opportunities o
    join public.businesses b on b.id = o.business_id
    left join public.business_review_indicators i on i.business_id = o.business_id
    cross join lateral (
      select case v_sort
        when 'score' then coalesce(o.score, -1)::numeric
        when 'value' then coalesce(o.expected_value_micros, -1000000000000000)::numeric
        when 'recent' then extract(epoch from o.created_at)::numeric
        -- 'due': soonest first, undated last.
        else -coalesce(extract(epoch from o.next_action_due_at), 99999999999)::numeric
      end as sort_key
    ) k
    where o.organisation_id = p_organisation_id
      and (v_view = 'opportunities' or o.status = 'qualified')
      and (v_status = 'all' or (v_status = 'open' and o.status <> 'disqualified') or o.status = v_status)
      and (v_compliance = 'all' or o.compliance_status = v_compliance)
      and (v_state is null or b.state = v_state)
      and (v_industry is null or b.industry_key = v_industry)
      and (v_owner_id is null or o.owner_id = v_owner_id)
      and (v_synthetic = 'all' or o.is_synthetic = (v_synthetic = 'synthetic'))
      and (v_cursor_k is null or (k.sort_key, o.id) < (v_cursor_k, v_cursor_id))
    order by k.sort_key desc, o.id desc
    limit v_limit + 1
  ) page;

  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e - 'sort_key' order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality as t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then
                     jsonb_build_object('k', v_rows -> (v_limit - 1) -> 'sort_key',
                                        'id', v_rows -> (v_limit - 1) ->> 'id') end
  );
end;
$$;

create function public.get_opportunity_detail(p_opportunity_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
begin
  select * into v_o from public.opportunities o where o.id = p_opportunity_id;
  if not found then
    raise exception 'Opportunity not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_o.organisation_id, 'opportunities.read');
  return jsonb_build_object(
    'opportunity', to_jsonb(v_o) - 'organisation_id',
    'business', private.business_summary(v_o.business_id),
    'indicators', (select to_jsonb(i) - 'organisation_id' from public.business_review_indicators i
                   where i.business_id = v_o.business_id),
    'model', (select jsonb_build_object('id', m.id, 'version', m.version, 'name', m.name, 'status', m.status)
              from public.scoring_model_versions m where m.id = v_o.model_version_id),
    'scores', (select coalesce(jsonb_agg(jsonb_build_object(
                 'id', s.id, 'score', s.score, 'components', s.components, 'probabilities', s.probabilities,
                 'inputs', s.inputs, 'expected_cases', s.expected_cases,
                 'expected_revenue_micros', s.expected_revenue_micros, 'expected_costs', s.expected_costs,
                 'expected_contribution_micros', s.expected_contribution_micros, 'flags', to_jsonb(s.flags),
                 'compliance_status', s.compliance_status, 'model_version_id', s.model_version_id,
                 'scorer_version', s.scorer_version, 'scored_at', s.scored_at
               ) order by s.scored_at desc, s.id desc), '[]'::jsonb)
               from (select * from public.opportunity_scores s where s.opportunity_id = v_o.id
                     order by s.scored_at desc, s.id desc limit 10) s),
    'notes', (select coalesce(jsonb_agg(jsonb_build_object(
                'id', n.id, 'author_id', n.author_id, 'body', n.body, 'created_at', n.created_at
              ) order by n.created_at desc), '[]'::jsonb)
              from (select * from public.opportunity_notes n where n.opportunity_id = v_o.id
                    order by n.created_at desc limit 50) n),
    'cases', (select coalesce(jsonb_agg(private.assessment_json(a) || jsonb_build_object(
                'review_id', c.id, 'rating', c.rating, 'text', c.review_text, 'published_at', c.published_at,
                'author_label', c.author_label)
              order by coalesce(a.verified_eligibility, a.eligibility), a.assessed_at desc), '[]'::jsonb)
              from public.review_cache c
              join public.review_assessments a on a.id = c.current_assessment_id
              where c.business_id = v_o.business_id and c.retain_until > now()
                and coalesce(a.verified_eligibility, a.eligibility) <> 'not_eligible')
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.scoring_model_versions enable row level security;
alter table public.probability_estimates enable row level security;
alter table public.opportunities enable row level security;
alter table public.opportunity_scores enable row level security;
alter table public.opportunity_notes enable row level security;

create policy scoring_model_versions_read on public.scoring_model_versions
  for select to authenticated using (
    organisation_id in (select private.permitted_org_ids('opportunities.read'))
    or organisation_id in (select private.permitted_org_ids('analytics.read')));
create policy probability_estimates_read on public.probability_estimates
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('analytics.read')));
create policy opportunities_read on public.opportunities
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('opportunities.read')));
create policy opportunity_scores_read on public.opportunity_scores
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('opportunities.read')));
create policy opportunity_notes_read on public.opportunity_notes
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('opportunities.read')));

grant select on public.scoring_model_versions, public.probability_estimates, public.opportunities,
  public.opportunity_scores, public.opportunity_notes to authenticated;
grant all on public.scoring_model_versions, public.probability_estimates, public.opportunities,
  public.opportunity_scores, public.opportunity_notes to service_role;

revoke execute on function
  public.opportunity_score_begin(uuid, uuid, uuid),
  public.record_opportunity_score(uuid, uuid, uuid, uuid, text, jsonb, jsonb),
  public.opportunity_rescore_sweep(uuid, uuid, uuid),
  public.statistics_outcome_counts(uuid, uuid),
  public.record_probability_estimates(uuid, uuid, uuid, jsonb, boolean),
  public.upsert_scoring_model(uuid, uuid, jsonb),
  public.activate_scoring_model(uuid, text),
  public.qualify_opportunity(uuid, text),
  public.disqualify_opportunity(uuid, text, text),
  public.reopen_opportunity(uuid, text),
  public.update_lead(uuid, jsonb),
  public.add_opportunity_note(uuid, text),
  public.request_opportunity_rescore(uuid),
  public.request_statistics_refresh(uuid),
  public.list_opportunities(uuid, jsonb, int),
  public.get_opportunity_detail(uuid)
from public, anon;

grant execute on function
  public.upsert_scoring_model(uuid, uuid, jsonb),
  public.activate_scoring_model(uuid, text),
  public.qualify_opportunity(uuid, text),
  public.disqualify_opportunity(uuid, text, text),
  public.reopen_opportunity(uuid, text),
  public.update_lead(uuid, jsonb),
  public.add_opportunity_note(uuid, text),
  public.request_opportunity_rescore(uuid),
  public.request_statistics_refresh(uuid),
  public.list_opportunities(uuid, jsonb, int),
  public.get_opportunity_detail(uuid)
to authenticated;

revoke execute on function
  public.opportunity_score_begin(uuid, uuid, uuid),
  public.record_opportunity_score(uuid, uuid, uuid, uuid, text, jsonb, jsonb),
  public.opportunity_rescore_sweep(uuid, uuid, uuid),
  public.statistics_outcome_counts(uuid, uuid),
  public.record_probability_estimates(uuid, uuid, uuid, jsonb, boolean)
from authenticated;

grant execute on function
  public.opportunity_score_begin(uuid, uuid, uuid),
  public.record_opportunity_score(uuid, uuid, uuid, uuid, text, jsonb, jsonb),
  public.opportunity_rescore_sweep(uuid, uuid, uuid),
  public.statistics_outcome_counts(uuid, uuid),
  public.record_probability_estimates(uuid, uuid, uuid, jsonb, boolean)
to service_role;
