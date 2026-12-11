-- =============================================================================
-- Phase 6: review cases, evidence, the official reporting workflow, outcome
-- monitoring and success notification (specification §16–§19;
-- BUSINESS_RULES.md §4.8–§4.9).
--
--   agreement.confirmed / authorisation.verified -> cases.open_for_agreement
--     (one independent case per agreed review)
--   evidence (maker) -> verification (a different person) -> approval for
--   reporting (a different person from the preparer) -> official link ->
--   manual submission confirmation, one case at a time (no bulk submission)
--   riq-case-monitoring -> case.check_status (licensed "monitoring" use)
--   A missing review is never treated as removed: removal needs official
--   decision evidence, or the agreed method (absent at two complete checks at
--   least N days apart, confirmed by a person). One chargeable outcome per case.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and settings
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('cases.read', 'cases', 'View review cases, evidence, submissions, status checks and outcomes.', false),
  ('cases.manage', 'cases', 'Prepare cases: add evidence, write justifications, confirm manual submissions, request checks.', false),
  ('cases.verify', 'cases', 'Verify evidence, record official decisions and confirm removals under the agreed method.', true),
  ('cases.approve', 'cases', 'Approve cases for reporting, decide appeals and close cases.', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key from public.roles r cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('cases.read', 'cases.manage', 'cases.verify', 'cases.approve');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'cases.read'), ('operations', 'cases.manage'), ('operations', 'cases.verify'), ('operations', 'cases.approve'),
  ('sales', 'cases.read'), ('finance', 'cases.read'), ('analyst', 'cases.read');

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('cases.monitoring_schedule',
   'Outcome checks: first check after submission (hours), then intervals by case age, checks after a verified removal, pages per check.',
   'object',
   '{"first_check_hours": 48, "steps": [{"until_days": 30, "every_hours": 72}, {"until_days": 90, "every_hours": 168}, {"until_days": 365, "every_hours": 336}], "after_verified_days": 90, "after_verified_every_hours": 336, "max_pages": 5}'),
  ('cases.removal_verification_days',
   'Agreed verification: days between the first and a later complete check that both did not return the review (1–60).', 'number', '7'),
  ('cases.max_submissions_per_day',
   'Most report and appeal submissions an organisation may confirm per day (1–200). Reporting is never done in bulk.', 'number', '20'),
  ('cases.official_reporting_url',
   'Google''s official page for reporting a review (opened by staff; submissions are made by hand). Confirm before production.',
   'string', '"https://support.google.com/business/answer/4596773"');

-- -----------------------------------------------------------------------------
-- 2. Review cases
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'review_case',
  'One review dispute. No step may skip evidence, authorisation or human approval; a missing review is never assumed removed.',
  array['discovered', 'customer_agreed'], array['closed_successful', 'closed_unsuccessful', 'not_eligible'],
  array[
    ['discovered', 'awaiting_assessment'],
    ['awaiting_assessment', 'potentially_eligible'], ['awaiting_assessment', 'not_eligible'],
    ['potentially_eligible', 'offered_to_customer'], ['potentially_eligible', 'not_eligible'],
    ['offered_to_customer', 'customer_agreed'], ['offered_to_customer', 'closed_unsuccessful'],
    ['customer_agreed', 'awaiting_authorisation'], ['customer_agreed', 'closed_unsuccessful'],
    ['awaiting_authorisation', 'awaiting_evidence'], ['awaiting_authorisation', 'closed_unsuccessful'],
    ['awaiting_evidence', 'under_verification'], ['awaiting_evidence', 'closed_unsuccessful'],
    ['under_verification', 'approved_for_reporting'], ['under_verification', 'not_eligible'],
    ['under_verification', 'awaiting_evidence'], ['under_verification', 'closed_unsuccessful'],
    ['approved_for_reporting', 'ready_for_submission'], ['approved_for_reporting', 'closed_unsuccessful'],
    ['ready_for_submission', 'submitted'], ['ready_for_submission', 'closed_unsuccessful'],
    ['submitted', 'awaiting_google_decision'],
    ['awaiting_google_decision', 'still_visible'], ['awaiting_google_decision', 'temporarily_unavailable'],
    ['awaiting_google_decision', 'removal_suspected'], ['awaiting_google_decision', 'rejected'],
    ['temporarily_unavailable', 'still_visible'], ['temporarily_unavailable', 'removal_suspected'],
    ['temporarily_unavailable', 'awaiting_google_decision'], ['temporarily_unavailable', 'rejected'],
    ['removal_suspected', 'removal_verified'], ['removal_suspected', 'still_visible'],
    ['removal_suspected', 'temporarily_unavailable'], ['removal_suspected', 'rejected'],
    ['still_visible', 'awaiting_google_decision'], ['still_visible', 'rejected'],
    ['still_visible', 'temporarily_unavailable'], ['still_visible', 'removal_suspected'], ['still_visible', 'closed_unsuccessful'],
    ['rejected', 'appeal_eligible'], ['rejected', 'closed_unsuccessful'],
    ['appeal_eligible', 'appeal_submitted'], ['appeal_eligible', 'closed_unsuccessful'],
    ['appeal_submitted', 'appeal_resolved'],
    ['appeal_resolved', 'removal_verified'], ['appeal_resolved', 'closed_unsuccessful'],
    ['removal_verified', 'closed_successful']
  ]
);

create table public.review_cases (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  case_number int not null check (case_number >= 1),
  -- The business is the location (one listing per business record).
  business_id uuid not null references public.businesses (id) on delete cascade,
  client_id uuid references public.clients (id) on delete set null,
  agreement_id uuid references public.agreements (id) on delete set null,
  agreement_item_id uuid unique references public.agreement_items (id) on delete set null,
  review_id uuid references public.review_cache (id) on delete set null,
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  provider_key text,
  provider_review_id text check (provider_review_id is null or char_length(provider_review_id) <= 300),
  assessment_id uuid references public.review_assessments (id) on delete set null,
  -- The relevant Google policy (the human-verified classification).
  policy_key text check (policy_key is null or char_length(policy_key) <= 80),
  justification text check (justification is null or char_length(justification) between 30 and 4000),
  status text not null default 'discovered',
  status_reason text check (status_reason is null or char_length(status_reason) <= 1000),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  gst_rate_bps int not null default 0 check (gst_rate_bps between 0 and 5000),
  justification_by uuid references public.profiles (id) on delete set null,
  -- The person who submitted the case for verification.
  prepared_by uuid references public.profiles (id) on delete set null,
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  submitted_by uuid references public.profiles (id) on delete set null,
  submitted_at timestamptz,
  official_decision text check (official_decision is null or official_decision in ('removed', 'rejected')),
  official_decision_at timestamptz,
  appeal_status text not null default 'none' check (appeal_status in ('none', 'eligible', 'submitted', 'resolved')),
  last_check_at timestamptz,
  last_check_status text,
  next_check_at timestamptz,
  absent_since timestamptz,
  absent_checks int not null default 0 check (absent_checks >= 0),
  outcome text check (outcome is null or outcome in ('removed', 'not_removed')),
  outcome_method text check (outcome_method is null or outcome_method in ('official_decision', 'agreed_verification')),
  outcome_verified_by uuid references public.profiles (id) on delete set null,
  outcome_verified_at timestamptz,
  billing_eligible boolean not null default false,
  -- Set by invoicing (Phase 7).
  invoice_id uuid,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, case_number),
  check (not billing_eligible or (outcome = 'removed' and outcome_method is not null))
);
create index review_cases_org_status_idx on public.review_cases (organisation_id, status, updated_at desc);
create index review_cases_due_idx on public.review_cases (next_check_at) where next_check_at is not null;
create index review_cases_business_idx on public.review_cases (business_id);
create trigger review_cases_state_machine before insert or update of status on public.review_cases
  for each row execute function private.enforce_state_machine('review_case');
create trigger review_cases_set_updated_at before update on public.review_cases
  for each row execute function private.set_updated_at();

create table public.case_evidence (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  case_id uuid not null references public.review_cases (id) on delete cascade,
  kind text not null check (kind in ('review_snapshot', 'policy_reference', 'screenshot', 'customer_statement', 'official_decision', 'other')),
  description text not null check (char_length(description) between 3 and 4000),
  -- A link, document reference or file name; files themselves are not stored here.
  reference text check (reference is null or char_length(reference) <= 1000),
  content jsonb,
  content_sha256 text check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  added_by uuid references public.profiles (id) on delete set null,
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz,
  verification_note text check (verification_note is null or char_length(verification_note) <= 1000),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  check (status = 'pending' or verified_by is not null or kind = 'review_snapshot')
);
create index case_evidence_case_idx on public.case_evidence (case_id, created_at);
create index case_evidence_pending_idx on public.case_evidence (organisation_id, created_at) where status = 'pending';

create function private.protect_case_evidence()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind is distinct from old.kind or new.description is distinct from old.description
     or new.reference is distinct from old.reference or new.content is distinct from old.content
     or new.case_id is distinct from old.case_id or new.added_by is distinct from old.added_by then
    raise exception 'Evidence is never edited; add a new item instead.' using errcode = '42501';
  end if;
  if old.status <> 'pending' and new.status is distinct from old.status then
    raise exception 'Evidence was already reviewed.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger case_evidence_protect before update on public.case_evidence
  for each row execute function private.protect_case_evidence();

create table public.case_submissions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  case_id uuid not null references public.review_cases (id) on delete cascade,
  kind text not null check (kind in ('report', 'appeal')),
  channel text not null check (channel in ('google_business_profile', 'google_maps', 'google_support_form', 'provider_adapter')),
  official_link text check (official_link is null or char_length(official_link) <= 1000),
  justification text check (justification is null or char_length(justification) <= 4000),
  external_reference text check (external_reference is null or char_length(external_reference) <= 300),
  confirmed_by uuid references public.profiles (id) on delete set null,
  confirmed_at timestamptz not null default now(),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now()
);
create index case_submissions_case_idx on public.case_submissions (case_id, created_at);
create index case_submissions_org_day_idx on public.case_submissions (organisation_id, confirmed_at);

create table public.case_status_checks (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  case_id uuid not null references public.review_cases (id) on delete cascade,
  job_id uuid unique references public.background_jobs (id) on delete set null,
  state text not null default 'running' check (state in ('running', 'done')),
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  provider_key text,
  provider_business_id text,
  returned_status text check (returned_status is null or returned_status in (
    'present', 'unavailable', 'provider_unavailable', 'partial_results', 'request_failed', 'listing_unavailable',
    'official_removal_confirmed', 'official_rejection_confirmed', 'unknown'
  )),
  completeness text check (completeness is null or completeness in ('complete', 'partial', 'unknown')),
  verification_source text not null default 'provider_retrieval'
    check (verification_source in ('provider_retrieval', 'official_decision', 'staff')),
  pages_fetched int not null default 0 check (pages_fetched >= 0),
  reviews_seen int not null default 0 check (reviews_seen >= 0),
  review_found boolean not null default false,
  listing_missing boolean not null default false,
  provider_partial boolean not null default false,
  page_token text check (page_token is null or char_length(page_token) <= 2000),
  last_page boolean not null default false,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  detail text check (detail is null or char_length(detail) <= 500),
  next_check_at timestamptz,
  checked_at timestamptz not null default now(),
  finished_at timestamptz,
  is_synthetic boolean not null default false,
  check (state = 'running' or returned_status is not null)
);
create index case_status_checks_case_idx on public.case_status_checks (case_id, checked_at desc);

-- One chargeable outcome per case, only with the agreed verification satisfied (BUSINESS_RULES G1).
create table public.case_outcomes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  case_id uuid not null unique references public.review_cases (id) on delete cascade,
  agreement_id uuid references public.agreements (id) on delete set null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  client_id uuid references public.clients (id) on delete set null,
  method text not null check (method in ('official_decision', 'agreed_verification')),
  evidence_id uuid references public.case_evidence (id) on delete set null,
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz not null default now(),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  gst_cents bigint not null check (gst_cents >= 0),
  total_cents bigint not null,
  status text not null default 'chargeable' check (status in ('chargeable', 'invoiced', 'void')),
  void_reason text check (void_reason is null or char_length(void_reason) <= 1000),
  reappeared_at timestamptz,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  check (total_cents = unit_price_cents + gst_cents)
);
create index case_outcomes_org_idx on public.case_outcomes (organisation_id, status, verified_at desc);

create function private.guard_case_outcome()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.review_cases c
                 where c.id = new.case_id and c.status = 'removal_verified' and c.outcome = 'removed' and c.outcome_method = new.method) then
    raise exception 'A chargeable outcome needs a verified removal.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger case_outcomes_guard before insert on public.case_outcomes
  for each row execute function private.guard_case_outcome();

-- Mandatory steps cannot be skipped, whatever the caller.
create function private.guard_review_case()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_days int;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return new;
  end if;
  if new.status = 'awaiting_evidence' and not exists (
       select 1 from public.agreements a where a.id = new.agreement_id and a.authority_status = 'verified'
         and a.status in ('active', 'completed')) then
    raise exception 'Authority to act must be verified before evidence is prepared.' using errcode = '23514';
  end if;
  if new.status = 'under_verification' then
    if new.justification is null then
      raise exception 'Write the report justification first.' using errcode = '23514';
    end if;
    if not exists (select 1 from public.case_evidence e
                   where e.case_id = new.id and e.kind <> 'review_snapshot' and e.status <> 'rejected') then
      raise exception 'Add supporting evidence besides the review snapshot.' using errcode = '23514';
    end if;
  end if;
  if new.status = 'approved_for_reporting' then
    if exists (select 1 from public.case_evidence e where e.case_id = new.id and e.status = 'pending') then
      raise exception 'Every evidence item must be verified or rejected first.' using errcode = '23514';
    end if;
    if not exists (select 1 from public.case_evidence e
                   where e.case_id = new.id and e.kind <> 'review_snapshot' and e.status = 'verified') then
      raise exception 'At least one supporting evidence item must be verified.' using errcode = '23514';
    end if;
    if new.approved_by is null or new.approved_by is not distinct from new.prepared_by
       or new.approved_by is not distinct from new.justification_by then
      raise exception 'A case is approved by someone other than the person who prepared it.' using errcode = '42501';
    end if;
  end if;
  if new.status = 'submitted' and not exists (
       select 1 from public.case_submissions s where s.case_id = new.id and s.kind = 'report') then
    raise exception 'Confirm the manual submission first.' using errcode = '23514';
  end if;
  if new.status = 'appeal_submitted' and not exists (
       select 1 from public.case_submissions s where s.case_id = new.id and s.kind = 'appeal') then
    raise exception 'Confirm the manual appeal submission first.' using errcode = '23514';
  end if;
  if new.status = 'removal_verified' then
    if new.outcome_method = 'official_decision' then
      if not exists (select 1 from public.case_evidence e
                     where e.case_id = new.id and e.kind = 'official_decision' and e.status = 'verified') then
        raise exception 'A removal is verified only with official decision evidence.' using errcode = '23514';
      end if;
    elsif new.outcome_method = 'agreed_verification' then
      v_days := private.setting_int(new.organisation_id, 'cases.removal_verification_days', 1, 60, 7);
      if new.outcome_verified_by is null or new.absent_since is null or new.absent_checks < 2
         or not exists (select 1 from public.case_status_checks k
                        where k.case_id = new.id and k.returned_status = 'unavailable' and k.completeness = 'complete'
                          and k.checked_at >= new.absent_since + make_interval(days => v_days)) then
        raise exception 'The agreed verification is not met: the review must be missing from two complete checks % days apart, confirmed by a person.', v_days
          using errcode = '23514';
      end if;
    else
      raise exception 'A removal needs a verification method.' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
create trigger review_cases_guard before insert or update of status on public.review_cases
  for each row execute function private.guard_review_case();

-- The mock provider can be told which reviews are gone (simulation of a removal).
create or replace function private.validate_mock_settings(p_settings jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := coalesce(p_settings, '{}'::jsonb);
  v_unknown text;
  v_removed jsonb := coalesce(v -> 'removed_review_ids', '[]'::jsonb);
begin
  if jsonb_typeof(v) <> 'object' then
    raise exception 'Mock settings must be an object.' using errcode = '22023';
  end if;
  select k into v_unknown from jsonb_object_keys(v) k
  where k not in ('seed', 'businesses_per_segment', 'failure_rate', 'rate_limit_rate', 'latency_ms',
                  'duplicate_rate', 'missing_review_rate', 'downtime', 'removed_review_ids')
  limit 1;
  if v_unknown is not null then
    raise exception 'Unknown mock setting "%".', v_unknown using errcode = '22023';
  end if;
  if jsonb_typeof(v_removed) <> 'array' or jsonb_array_length(v_removed) > 500
     or exists (select 1 from jsonb_array_elements(v_removed) e
                where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') not between 1 and 300) then
    raise exception 'Removed review ids must be a list of at most 500 ids.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'seed', private.cfg_int(v, 'seed', 'Seed', 0, 2147483647, 20261211),
    'businesses_per_segment', private.cfg_int(v, 'businesses_per_segment', 'Businesses per segment', 1, 500, 60),
    'failure_rate', coalesce(private.cfg_num(v, 'failure_rate', 'Failure rate', 0, 1), 0),
    'rate_limit_rate', coalesce(private.cfg_num(v, 'rate_limit_rate', 'Rate-limit rate', 0, 1), 0),
    'latency_ms', private.cfg_int(v, 'latency_ms', 'Latency', 0, 10000, 0),
    'duplicate_rate', coalesce(private.cfg_num(v, 'duplicate_rate', 'Duplicate rate', 0, 1), 0.15),
    'missing_review_rate', coalesce(private.cfg_num(v, 'missing_review_rate', 'Missing review rate', 0, 1), 0.02),
    'downtime', private.cfg_bool(v, 'downtime', 'Downtime', false),
    'removed_review_ids', v_removed
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Events, handlers, cron
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('case.created', 1, 'review_case', 'A review case was opened for an agreed review.', true),
  ('case.status_changed', 1, 'review_case', 'A review case changed status.', true),
  ('case.evidence_changed', 1, 'review_case', 'Evidence was added to a case, or verified or rejected.', true),
  ('case.approved', 1, 'review_case', 'A case was approved for reporting by a person.', true),
  ('case.submitted', 1, 'review_case', 'Staff confirmed a manual report or appeal submission through an official channel.', true),
  ('review.status_checked', 1, 'review_case', 'A permitted status check of a reported review finished.', true),
  ('case.removal_verified', 1, 'review_case', 'A removal was verified (official decision or agreed method); a chargeable outcome was recorded.', true),
  ('case.rejected', 1, 'review_case', 'Google declined to remove the review (report or appeal).', true),
  ('case.reappeared', 1, 'review_case', 'A review verified as removed was returned again by a status check.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('cases.open_for_agreement', 'Opens one review case per agreed review and moves cases on when authority is verified or rejected.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null),
  ('case.check_status', 'Checks whether a reported review is still returned by the licensed data provider (monitoring use).',
   'business', 'jobs_default', 5, 15, 900, 120, '{all_automation,provider_calls}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('agreement.confirmed', 'cases.open_for_agreement'),
  ('authorisation.verified', 'cases.open_for_agreement');

-- -----------------------------------------------------------------------------
-- 4. Internals
-- -----------------------------------------------------------------------------
create function private.set_case_status(p_case_id uuid, p_status text, p_reason text, p_actor_type text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id for update;
  if not found or v_c.status = p_status then
    return;
  end if;
  update public.review_cases set status = p_status, status_reason = left(p_reason, 1000) where id = v_c.id;
  perform private.publish_event(
    v_c.organisation_id, 'case.status_changed', 'review_case', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'from', v_c.status, 'to', p_status, 'reason', left(p_reason, 200)),
    'case.status_changed:' || v_c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    p_actor_type, p_actor, 'cases', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

-- When the next permitted check is due (null: monitoring has ended for this case).
create function private.case_next_check(p_case_id uuid)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
  v_s jsonb;
  v_step jsonb;
  v_age numeric;
  v_days int;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id;
  v_s := coalesce(private.get_setting(v_c.organisation_id, 'cases.monitoring_schedule'), '{}'::jsonb);
  v_days := private.setting_int(v_c.organisation_id, 'cases.removal_verification_days', 1, 60, 7);
  if v_c.status = 'removal_verified' then
    if v_c.outcome_verified_at < now() - make_interval(days => least(greatest(coalesce((v_s ->> 'after_verified_days')::int, 90), 0), 730)) then
      return null;
    end if;
    return now() + make_interval(hours => least(greatest(coalesce((v_s ->> 'after_verified_every_hours')::int, 336), 24), 8760));
  end if;
  if v_c.status not in ('awaiting_google_decision', 'still_visible', 'temporarily_unavailable', 'removal_suspected', 'appeal_submitted') then
    return null;
  end if;
  if v_c.status = 'temporarily_unavailable' then
    -- The second check must be at least the agreed number of days after the first absence.
    return greatest(now() + interval '24 hours', coalesce(v_c.absent_since, now()) + make_interval(days => v_days));
  end if;
  if v_c.status = 'removal_suspected' then
    return now() + interval '72 hours';
  end if;
  v_age := extract(epoch from now() - coalesce(v_c.submitted_at, v_c.created_at)) / 86400;
  for v_step in select e from jsonb_array_elements(coalesce(v_s -> 'steps', '[]'::jsonb)) e loop
    if v_age < coalesce((v_step ->> 'until_days')::numeric, 0) then
      return now() + make_interval(hours => least(greatest(coalesce((v_step ->> 'every_hours')::int, 72), 6), 8760));
    end if;
  end loop;
  return null;
end;
$$;

-- Queues due checks; a bounded number per run (never a massive job in one request).
create function private.schedule_case_checks()
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_c record;
  v_n int := 0;
begin
  for v_c in
    select c.id, c.organisation_id, c.next_check_at, c.is_synthetic from public.review_cases c
    where c.next_check_at is not null and c.next_check_at <= now()
      and c.status in ('awaiting_google_decision', 'still_visible', 'temporarily_unavailable', 'removal_suspected',
                       'appeal_submitted', 'removal_verified')
    order by c.next_check_at limit 200
  loop
    perform private.create_job(v_c.organisation_id, 'case.check_status', jsonb_build_object('case_id', v_c.id),
      'case_check:' || v_c.id::text || ':' || floor(extract(epoch from v_c.next_check_at))::bigint::text,
      gen_random_uuid(), null, 0, null, v_c.is_synthetic);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

select cron.schedule('riq-case-monitoring', '*/10 * * * *', 'select private.schedule_case_checks()');

-- Customer notification in the existing conversation (fixed, reviewed wording; goes through the send gate).
create function private.notify_case_outcome(p_case_id uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
  v_a public.agreements%rowtype;
  v_o public.case_outcomes%rowtype;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id;
  select * into v_a from public.agreements a where a.id = v_c.agreement_id;
  select * into v_o from public.case_outcomes o where o.case_id = v_c.id;
  if v_a.negotiation_id is null then
    perform private.raise_exception_record(v_c.organisation_id, 'case.notification_needed', 'info',
      'Tell the client about case C-' || v_c.case_number, 'No conversation is linked to this case; notify the client by hand.',
      jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_notify:' || v_c.id::text, null);
    return;
  end if;
  begin
    perform private.send_negotiation_reply(v_a.negotiation_id,
      'Good news: we have verified that a review covered by agreement A-' || v_a.agreement_number
      || ' is no longer shown on Google (case C-' || v_c.case_number || ').' || E'\n'
      || 'Under the agreement this removal is chargeable at ' || private.format_aud(v_o.unit_price_cents) || ' plus GST of '
      || private.format_aud(v_o.gst_cents) || '. An invoice will follow; please pay only against the invoice, never '
      || 'against bank details sent in a reply.', null, 'system', p_actor, null, null, null);
  exception when others then
    perform private.raise_exception_record(v_c.organisation_id, 'case.notification_needed', 'info',
      'Tell the client about case C-' || v_c.case_number, 'The success email could not be queued: ' || left(sqlerrm, 300),
      jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_notify:' || v_c.id::text, null);
  end;
end;
$$;

-- Records the chargeable outcome of a verified removal (once per case) and tells the client.
create function private.record_case_success(p_case_id uuid, p_method text, p_actor uuid, p_evidence_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
  v_gst bigint;
  v_id uuid;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id for update;
  update public.review_cases set outcome = 'removed', outcome_method = p_method, outcome_verified_by = p_actor,
    outcome_verified_at = now()
  where id = v_c.id;
  perform private.set_case_status(v_c.id, 'removal_verified',
    case when p_method = 'official_decision' then 'Official removal decision recorded.' else 'Removal verified under the agreed method.' end,
    case when p_actor is null then 'system' else 'user' end, p_actor::text);
  update public.review_cases set billing_eligible = true, next_check_at = private.case_next_check(v_c.id) where id = v_c.id;
  v_gst := private.bps_of(v_c.unit_price_cents, v_c.gst_rate_bps);
  insert into public.case_outcomes (organisation_id, case_id, agreement_id, business_id, client_id, method, evidence_id, verified_by,
                                    unit_price_cents, gst_cents, total_cents, is_synthetic)
  values (v_c.organisation_id, v_c.id, v_c.agreement_id, v_c.business_id, v_c.client_id, p_method, p_evidence_id, p_actor,
          v_c.unit_price_cents, v_gst, v_c.unit_price_cents + v_gst, v_c.is_synthetic)
  on conflict (case_id) do nothing
  returning id into v_id;
  if v_id is null then
    return null;
  end if;
  perform private.publish_event(
    v_c.organisation_id, 'case.removal_verified', 'review_case', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'agreement_id', v_c.agreement_id, 'method', p_method,
                       'total_cents', v_c.unit_price_cents + v_gst),
    'case.removal_verified:' || v_c.id::text, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'cases', null, null, null, null, v_c.is_synthetic
  );
  perform private.notify_case_outcome(v_c.id, p_actor);
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Service RPCs (worker)
-- -----------------------------------------------------------------------------
-- Opens a case per agreed review; follows the agreement's authority decision. Idempotent.
create function public.cases_open_for_agreement(p_agreement_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_a public.agreements%rowtype;
  v_q public.quotations%rowtype;
  v_i public.agreement_items%rowtype;
  v_r public.review_cache%rowtype;
  v_as public.review_assessments%rowtype;
  v_client uuid;
  v_id uuid;
  v_snapshot jsonb;
  v_opened int := 0;
  v_moved int := 0;
  v_c record;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id and a.organisation_id = v_job.organisation_id for update;
  if not found or v_a.accepted_at is null then
    return jsonb_build_object('outcome', 'skipped');
  end if;
  select * into v_q from public.quotations q where q.id = v_a.quotation_id;
  select c.id into v_client from public.clients c where c.business_id = v_a.business_id;
  for v_i in select * from public.agreement_items i where i.agreement_id = v_a.id order by i.id loop
    continue when exists (select 1 from public.review_cases c where c.agreement_item_id = v_i.id);
    select * into v_r from public.review_cache r where r.id = v_i.review_id;
    select * into v_as from public.review_assessments s where s.id = v_i.assessment_id;
    v_snapshot := jsonb_build_object('rating', v_r.rating, 'text', v_r.review_text, 'author_label', v_r.author_label,
      'published_at', v_r.published_at, 'provider_review_id', coalesce(v_r.provider_review_id, v_i.provider_review_id),
      'captured_at', now());
    insert into public.review_cases (organisation_id, case_number, business_id, client_id, agreement_id, agreement_item_id, review_id,
      provider_config_id, provider_key, provider_review_id, assessment_id, policy_key, status, unit_price_cents, gst_rate_bps, is_synthetic)
    values (v_a.organisation_id,
      coalesce((select max(c.case_number) + 1 from public.review_cases c where c.organisation_id = v_a.organisation_id), 1),
      v_a.business_id, v_client, v_a.id, v_i.id, v_r.id, v_r.provider_config_id, v_r.provider_key,
      coalesce(v_r.provider_review_id, v_i.provider_review_id), v_as.id, v_as.verified_classification, 'customer_agreed',
      v_i.unit_price_cents, coalesce(v_q.gst_rate_bps, 0), v_a.is_synthetic)
    returning id into v_id;
    -- The review as it stood when the case opened: evidence that cannot change later.
    insert into public.case_evidence (organisation_id, case_id, kind, description, content, content_sha256, status, is_synthetic)
    values (v_a.organisation_id, v_id, 'review_snapshot', 'The review as returned by the licensed provider when the case opened.',
            v_snapshot, encode(sha256(convert_to(v_snapshot::text, 'UTF8')), 'hex'), 'verified', v_a.is_synthetic);
    perform private.publish_event(v_a.organisation_id, 'case.created', 'review_case', v_id,
      jsonb_build_object('business_id', v_a.business_id, 'agreement_id', v_a.id),
      'case.created:' || v_id::text, 'system', null, 'cases', v_job.correlation_id, v_job.event_id, null, null, v_a.is_synthetic);
    perform private.set_case_status(v_id, 'awaiting_authorisation', 'Waiting for authority to act to be verified.', 'system', null);
    v_opened := v_opened + 1;
  end loop;

  for v_c in select c.id, c.status from public.review_cases c where c.agreement_id = v_a.id for update loop
    if v_a.authority_status = 'verified' and v_a.status in ('active', 'completed') and v_c.status = 'awaiting_authorisation' then
      update public.review_cases set client_id = coalesce(client_id, v_client) where id = v_c.id;
      perform private.set_case_status(v_c.id, 'awaiting_evidence', 'Authority to act verified.', 'system', null);
      v_moved := v_moved + 1;
    elsif (v_a.authority_status = 'rejected' or v_a.status in ('terminated', 'declined', 'expired'))
          and v_c.status in ('customer_agreed', 'awaiting_authorisation', 'awaiting_evidence', 'under_verification',
                             'approved_for_reporting', 'ready_for_submission') then
      perform private.set_case_status(v_c.id, 'closed_unsuccessful', 'The agreement ended before reporting.', 'system', null);
      v_moved := v_moved + 1;
    end if;
  end loop;
  return jsonb_build_object('outcome', 'done', 'opened', v_opened, 'moved', v_moved);
end;
$$;

create function public.case_check_begin(p_case_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_c public.review_cases%rowtype;
  v_k public.case_status_checks%rowtype;
  v_pbid text;
  v_max int;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id and c.organisation_id = v_job.organisation_id;
  if not found or v_c.status not in ('awaiting_google_decision', 'still_visible', 'temporarily_unavailable', 'removal_suspected',
                                     'appeal_submitted', 'removal_verified') then
    return jsonb_build_object('action', 'skip', 'reason', 'not_monitored');
  end if;
  select * into v_k from public.case_status_checks k where k.job_id = p_job_id;
  if found and v_k.state = 'done' then
    return jsonb_build_object('action', 'skip', 'reason', 'already_checked');
  end if;
  if v_c.provider_config_id is null or v_c.provider_review_id is null then
    return jsonb_build_object('action', 'skip', 'reason', 'no_provider_reference');
  end if;
  select i.value into v_pbid from public.business_identifiers i
  where i.business_id = v_c.business_id and i.kind = 'provider_id' and i.namespace = v_c.provider_key limit 1;
  v_max := least(greatest(coalesce((private.get_setting(v_c.organisation_id, 'cases.monitoring_schedule') ->> 'max_pages')::int, 5), 1), 20);
  if v_k.id is null then
    insert into public.case_status_checks (organisation_id, case_id, job_id, provider_config_id, provider_key, provider_business_id, is_synthetic)
    values (v_c.organisation_id, v_c.id, p_job_id, v_c.provider_config_id, v_c.provider_key, v_pbid, v_c.is_synthetic)
    returning * into v_k;
  end if;
  return jsonb_build_object('action', 'check', 'check_id', v_k.id, 'provider_business_id', v_pbid,
    'provider_review_id', v_c.provider_review_id, 'max_pages', v_max, 'next_page_seq', v_k.pages_fetched + 1,
    'done', v_k.review_found or v_k.listing_missing or v_k.last_page);
end;
$$;

create function public.case_check_page(p_check_id uuid, p_page_seq int, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_k public.case_status_checks%rowtype;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_k from public.case_status_checks k where k.id = p_check_id and k.job_id = p_job_id for update;
  if not found or v_k.state <> 'running' or p_page_seq <> v_k.pages_fetched + 1 then
    return jsonb_build_object('action', 'skip', 'reason', 'stale');
  end if;
  if v_k.provider_business_id is null then
    return jsonb_build_object('action', 'stop', 'reason', 'listing_unknown', 'message', 'The business has no listing at this provider.');
  end if;
  v_decision := private.provider_call_begin(
    v_k.organisation_id, v_k.provider_config_id, 'get_business_reviews', 'monitoring', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':check:' || p_page_seq::text, null,
    (select c.business_id from public.review_cases c where c.id = v_k.case_id)
  );
  if v_decision ->> 'decision' = 'reject' then
    return jsonb_build_object('action', 'stop', 'reason', v_decision ->> 'reason_code', 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' = 'defer' then
    return jsonb_build_object('action', 'defer', 'reason', v_decision ->> 'reason',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int, 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    return jsonb_build_object('action', 'defer', 'reason', 'provider_request_conflict', 'delay_seconds', 5,
                              'message', 'The provider request was already used; retrying.');
  end if;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_k.organisation_id;
  return jsonb_build_object('action', 'fetch', 'request_id', (v_decision ->> 'request_id')::bigint,
    'provider', v_decision -> 'provider', 'execution_mode', v_mode, 'page_token', v_k.page_token,
    'provider_business_id', v_k.provider_business_id, 'is_synthetic', v_k.is_synthetic);
end;
$$;

-- Records one page: only whether the case's review was among the returned ids (no review text is stored).
create function public.case_check_page_record(
  p_check_id uuid, p_page_seq int, p_job_id uuid, p_lease_token uuid, p_request_id bigint, p_outcome text,
  p_latency_ms int, p_found boolean, p_returned int, p_next_page_token text, p_completeness text, p_is_synthetic boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_k public.case_status_checks%rowtype;
  v_finish jsonb;
  v_max int;
begin
  if p_outcome not in ('ok', 'not_found') or (p_completeness is not null and p_completeness not in ('complete', 'partial')) then
    raise exception 'Use finish_provider_request for failed calls.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.provider_requests r where r.id = p_request_id and r.job_id = p_job_id) then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_finish := private.provider_call_finish(p_request_id, p_outcome, null, p_latency_ms, greatest(coalesce(p_returned, 0), 0),
                                           p_completeness, null, p_is_synthetic);
  select * into v_k from public.case_status_checks k where k.id = p_check_id and k.job_id = p_job_id for update;
  if not found or v_k.state <> 'running' or p_page_seq <> v_k.pages_fetched + 1 or coalesce((v_finish ->> 'duplicate')::boolean, false) then
    return jsonb_build_object('continue', false, 'stale', true);
  end if;
  v_max := least(greatest(coalesce((private.get_setting(v_k.organisation_id, 'cases.monitoring_schedule') ->> 'max_pages')::int, 5), 1), 20);
  update public.case_status_checks set
    pages_fetched = pages_fetched + 1,
    reviews_seen = reviews_seen + greatest(coalesce(p_returned, 0), 0),
    review_found = review_found or coalesce(p_found, false),
    listing_missing = p_outcome = 'not_found',
    provider_partial = provider_partial or coalesce(p_completeness, 'partial') <> 'complete',
    page_token = left(p_next_page_token, 2000),
    last_page = p_next_page_token is null
  where id = v_k.id
  returning * into v_k;
  return jsonb_build_object('continue', not (v_k.review_found or v_k.listing_missing or v_k.last_page) and v_k.pages_fetched < v_max);
end;
$$;

-- Finishes a check: interprets it (never "removed"), moves the case and schedules the next check.
create function public.case_check_finish(p_check_id uuid, p_job_id uuid, p_lease_token uuid, p_status text, p_detail text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_k public.case_status_checks%rowtype;
  v_c public.review_cases%rowtype;
  v_status text := p_status;
  v_complete text;
  v_days int;
  v_cost bigint;
begin
  select * into v_k from public.case_status_checks k where k.id = p_check_id and k.job_id = p_job_id for update;
  if not found then
    raise exception 'Status check not found.' using errcode = 'P0002';
  end if;
  if v_k.state = 'done' then
    return jsonb_build_object('status', v_k.returned_status, 'duplicate', true);
  end if;
  if v_status is not null and v_status not in ('provider_unavailable', 'request_failed', 'unknown', 'listing_unavailable') then
    raise exception 'Unknown check failure "%".', v_status using errcode = '22023';
  end if;
  if v_status is null then
    v_status := case
      when v_k.review_found then 'present'
      when v_k.listing_missing then 'listing_unavailable'
      when v_k.last_page and not v_k.provider_partial then 'unavailable'
      else 'partial_results' end;
  end if;
  v_complete := case when v_status in ('present', 'unavailable') then 'complete'
                     when v_status = 'partial_results' then 'partial' else 'unknown' end;
  select coalesce(sum(coalesce(r.cost_micros, 0)), 0) into v_cost from public.provider_requests r where r.job_id = p_job_id;

  select * into v_c from public.review_cases c where c.id = v_k.case_id for update;
  v_days := private.setting_int(v_c.organisation_id, 'cases.removal_verification_days', 1, 60, 7);
  update public.review_cases set last_check_at = now(), last_check_status = v_status where id = v_c.id;

  if v_status = 'present' then
    update public.review_cases set absent_since = null, absent_checks = 0 where id = v_c.id;
    if v_c.status = 'removal_verified' then
      if exists (select 1 from public.case_outcomes o where o.case_id = v_c.id and o.reappeared_at is null) then
        update public.case_outcomes set reappeared_at = now() where case_id = v_c.id;
        perform private.raise_exception_record(v_c.organisation_id, 'case.review_reappeared', 'critical',
          'A removed review is showing again (case C-' || v_c.case_number || ')',
          'A status check returned a review that was verified as removed. Check the listing and apply the agreement terms before any billing step.',
          jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_reappeared:' || v_c.id::text, v_job.correlation_id);
        perform private.publish_event(v_c.organisation_id, 'case.reappeared', 'review_case', v_c.id,
          jsonb_build_object('business_id', v_c.business_id), 'case.reappeared:' || v_c.id::text, 'automation', 'case.check_status',
          'cases', v_job.correlation_id, null, null, null, v_c.is_synthetic);
      end if;
    elsif v_c.status in ('awaiting_google_decision', 'temporarily_unavailable', 'removal_suspected') then
      perform private.set_case_status(v_c.id, 'still_visible', 'The review is still returned by the provider.', 'automation', 'case.check_status');
    end if;
  elsif v_status = 'unavailable' then
    update public.review_cases set absent_since = coalesce(absent_since, now()), absent_checks = absent_checks + 1
    where id = v_c.id returning * into v_c;
    if v_c.status in ('awaiting_google_decision', 'still_visible') then
      perform private.set_case_status(v_c.id, 'temporarily_unavailable',
        'A complete check did not return the review. That is not evidence of removal.', 'automation', 'case.check_status');
    elsif v_c.status = 'temporarily_unavailable' and v_c.absent_checks >= 2 and now() >= v_c.absent_since + make_interval(days => v_days) then
      perform private.set_case_status(v_c.id, 'removal_suspected',
        'Missing from complete checks ' || v_days || '+ days apart. A person must confirm before anything is billed.',
        'automation', 'case.check_status');
      perform private.raise_exception_record(v_c.organisation_id, 'case.removal_suspected', 'info',
        'Confirm the removal of case C-' || v_c.case_number,
        'The review has been missing from complete checks at least ' || v_days || ' days apart. Look at the listing yourself, then verify the removal or record what you found.',
        jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_suspected:' || v_c.id::text, v_job.correlation_id);
    elsif v_c.status = 'appeal_submitted' and v_c.absent_checks >= 2 then
      perform private.raise_exception_record(v_c.organisation_id, 'case.appeal_review_missing', 'info',
        'Check the appeal outcome of case C-' || v_c.case_number,
        'The review is missing from complete checks after the appeal. Record Google''s decision when you have it.',
        jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_appeal_missing:' || v_c.id::text, v_job.correlation_id);
    end if;
  elsif v_status = 'listing_unavailable' then
    perform private.raise_exception_record(v_c.organisation_id, 'case.listing_unavailable', 'warning',
      'The listing for case C-' || v_c.case_number || ' was not returned',
      'The provider did not return the business listing. That is not evidence of removal; check the listing.',
      jsonb_build_object('case_id', v_c.id), 'review_case', v_c.id, 'case_listing:' || v_c.id::text, v_job.correlation_id);
  end if;

  update public.review_cases set next_check_at = private.case_next_check(v_c.id) where id = v_c.id returning * into v_c;
  update public.case_status_checks set state = 'done', returned_status = v_status, completeness = v_complete,
    cost_micros = v_cost, detail = left(p_detail, 500), next_check_at = v_c.next_check_at, finished_at = now()
  where id = v_k.id;
  perform private.publish_event(v_c.organisation_id, 'review.status_checked', 'review_case', v_c.id,
    jsonb_build_object('status', v_status, 'completeness', v_complete, 'case_status', v_c.status),
    'review.status_checked:' || v_k.id::text, 'automation', 'case.check_status', 'cases', v_job.correlation_id, null,
    null, null, v_c.is_synthetic);
  return jsonb_build_object('status', v_status, 'case_status', v_c.status, 'next_check_at', v_c.next_check_at);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
create function private.lock_case(p_case_id uuid, p_permission text)
returns public.review_cases language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id for update;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_c.organisation_id, p_permission);
  return v_c;
end;
$$;

create function public.add_case_evidence(p_case_id uuid, p_kind text, p_description text, p_reference text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype := private.lock_case(p_case_id, 'cases.manage');
  v_user uuid := (select auth.uid());
  v_id uuid;
begin
  if p_kind not in ('policy_reference', 'screenshot', 'customer_statement', 'other') then
    raise exception 'Choose a kind of evidence. Official decisions are recorded with the decision.' using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(p_description)), 0) not between 3 and 4000 or coalesce(char_length(p_reference), 0) > 1000 then
    raise exception 'Describe the evidence (3–4000 characters); a reference may be up to 1000 characters.' using errcode = '22023';
  end if;
  if v_c.status not in ('awaiting_evidence', 'under_verification', 'awaiting_google_decision', 'still_visible',
                        'temporarily_unavailable', 'removal_suspected', 'rejected', 'appeal_eligible', 'appeal_submitted') then
    raise exception 'Evidence cannot be added to a % case.', replace(v_c.status, '_', ' ') using errcode = '23514';
  end if;
  insert into public.case_evidence (organisation_id, case_id, kind, description, reference, added_by, is_synthetic)
  values (v_c.organisation_id, v_c.id, p_kind, btrim(p_description), nullif(btrim(p_reference), ''), v_user, v_c.is_synthetic)
  returning id into v_id;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.evidence_added', 'review_case', v_c.id::text,
                              null, null, jsonb_build_object('evidence_id', v_id, 'kind', p_kind), null, 'cases');
  perform private.publish_event(v_c.organisation_id, 'case.evidence_changed', 'review_case', v_c.id,
    jsonb_build_object('change', 'added', 'kind', p_kind), 'case.evidence_changed:' || v_id::text || ':added',
    'user', v_user::text, 'cases', null, null, null, null, v_c.is_synthetic);
  return v_id;
end;
$$;

-- Maker-checker: evidence is verified by someone other than the person who added it.
create function public.review_case_evidence(p_evidence_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_e public.case_evidence%rowtype;
  v_user uuid;
begin
  select * into v_e from public.case_evidence e where e.id = p_evidence_id for update;
  if not found then
    raise exception 'Evidence not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'cases.verify');
  if p_decision not in ('verified', 'rejected') then
    raise exception 'Choose verified or rejected.' using errcode = '22023';
  end if;
  if v_e.status <> 'pending' then
    raise exception 'This evidence was already reviewed.' using errcode = '23514';
  end if;
  if v_e.added_by = v_user then
    raise exception 'Evidence is verified by someone other than the person who added it.' using errcode = '42501';
  end if;
  if p_decision = 'rejected' and coalesce(char_length(btrim(p_note)), 0) < 5 then
    raise exception 'Say why the evidence is rejected (5+ characters).' using errcode = '22023';
  end if;
  update public.case_evidence set status = p_decision, verified_by = v_user, verified_at = now(),
    verification_note = left(nullif(btrim(p_note), ''), 1000)
  where id = v_e.id;
  perform private.write_audit(v_e.organisation_id, 'user', v_user::text, 'case.evidence_' || p_decision, 'review_case',
                              v_e.case_id::text, p_note, null, jsonb_build_object('evidence_id', v_e.id), null, 'cases');
  perform private.publish_event(v_e.organisation_id, 'case.evidence_changed', 'review_case', v_e.case_id,
    jsonb_build_object('change', p_decision, 'kind', v_e.kind), 'case.evidence_changed:' || v_e.id::text || ':' || p_decision,
    'user', v_user::text, 'cases', null, null, null, null, v_e.is_synthetic);
end;
$$;

create function public.save_case_justification(p_case_id uuid, p_justification text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype := private.lock_case(p_case_id, 'cases.manage');
  v_user uuid := (select auth.uid());
begin
  if v_c.status not in ('awaiting_evidence', 'under_verification') then
    raise exception 'The justification is written while evidence is prepared.' using errcode = '23514';
  end if;
  if coalesce(char_length(btrim(p_justification)), 0) not between 30 and 4000 then
    raise exception 'Explain in 30–4000 characters which Google policy the review breaches and why.' using errcode = '22023';
  end if;
  update public.review_cases set justification = btrim(p_justification), justification_by = v_user where id = v_c.id;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.justification_saved', 'review_case', v_c.id::text,
                              null, jsonb_build_object('justification', v_c.justification),
                              jsonb_build_object('justification', btrim(p_justification)), null, 'cases');
end;
$$;

-- Moves a case through preparation and approval. Each step is a separate, audited decision.
create function public.advance_review_case(p_case_id uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
  v_user uuid;
  v_perm text := case when p_action in ('submit_for_verification', 'request_check') then 'cases.manage' else 'cases.approve' end;
begin
  v_c := private.lock_case(p_case_id, v_perm);
  v_user := (select auth.uid());
  if p_action = 'submit_for_verification' and v_c.status = 'awaiting_evidence' then
    update public.review_cases set prepared_by = v_user where id = v_c.id;
    perform private.set_case_status(v_c.id, 'under_verification', 'Evidence and justification ready for verification.', 'user', v_user::text);
  elsif p_action = 'approve' and v_c.status = 'under_verification' then
    update public.review_cases set approved_by = v_user, approved_at = now() where id = v_c.id;
    perform private.set_case_status(v_c.id, 'approved_for_reporting', coalesce(nullif(btrim(p_reason), ''), 'Approved for reporting.'),
                                    'user', v_user::text);
    perform private.set_case_status(v_c.id, 'ready_for_submission', 'Ready for manual submission through Google''s official channel.',
                                    'user', v_user::text);
    perform private.publish_event(v_c.organisation_id, 'case.approved', 'review_case', v_c.id,
      jsonb_build_object('business_id', v_c.business_id), 'case.approved:' || v_c.id::text || ':' ||
      (extract(epoch from clock_timestamp()) * 1000000)::bigint::text, 'user', v_user::text, 'cases', null, null, null, null, v_c.is_synthetic);
  elsif p_action = 'return_for_evidence' and v_c.status = 'under_verification' then
    perform private.require_reason(p_reason);
    perform private.set_case_status(v_c.id, 'awaiting_evidence', p_reason, 'user', v_user::text);
  elsif p_action = 'not_eligible' and v_c.status = 'under_verification' then
    perform private.require_reason(p_reason);
    perform private.set_case_status(v_c.id, 'not_eligible', p_reason, 'user', v_user::text);
  elsif p_action = 'appeal_eligible' and v_c.status = 'rejected' then
    perform private.require_reason(p_reason);
    update public.review_cases set appeal_status = 'eligible' where id = v_c.id;
    perform private.set_case_status(v_c.id, 'appeal_eligible', p_reason, 'user', v_user::text);
  elsif p_action = 'close' and v_c.status in ('customer_agreed', 'awaiting_authorisation', 'awaiting_evidence', 'under_verification',
                                               'approved_for_reporting', 'ready_for_submission', 'still_visible', 'rejected',
                                               'appeal_eligible', 'appeal_resolved') then
    perform private.require_reason(p_reason);
    perform private.set_case_status(v_c.id, 'closed_unsuccessful', p_reason, 'user', v_user::text);
  elsif p_action = 'request_check' and v_c.status in ('awaiting_google_decision', 'still_visible', 'temporarily_unavailable',
                                                       'removal_suspected', 'appeal_submitted', 'removal_verified') then
    if v_c.last_check_at > now() - interval '1 hour' then
      raise exception 'This case was checked in the last hour.' using errcode = '23514';
    end if;
    perform private.create_job(v_c.organisation_id, 'case.check_status', jsonb_build_object('case_id', v_c.id),
      -- One queued staff check per completed check (a repeat click reuses the queued job).
      'case_check:' || v_c.id::text || ':staff:' || coalesce(floor(extract(epoch from v_c.last_check_at))::bigint, 0)::text,
      gen_random_uuid(), null, 0, null, v_c.is_synthetic);
  else
    raise exception 'That action is not available for a % case.', replace(v_c.status, '_', ' ') using errcode = '23514';
  end if;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.' || p_action, 'review_case', v_c.id::text,
                              p_reason, jsonb_build_object('status', v_c.status), null, null, 'cases');
end;
$$;

create function private.require_reason(p_reason text)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(char_length(btrim(p_reason)), 0) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
end;
$$;

-- Staff submitted the report or appeal by hand through Google's official channel. One case per call; daily cap.
create function public.confirm_case_submission(
  p_case_id uuid, p_kind text, p_channel text, p_reference text, p_confirmed boolean
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype := private.lock_case(p_case_id, 'cases.manage');
  v_user uuid := (select auth.uid());
  v_cap int;
  v_today int;
  v_id uuid;
  v_link text;
begin
  if not coalesce(p_confirmed, false) then
    raise exception 'Confirm that you submitted this yourself through Google''s official channel.' using errcode = '22023';
  end if;
  if p_kind not in ('report', 'appeal') or p_channel not in ('google_business_profile', 'google_maps', 'google_support_form') then
    raise exception 'Choose the official channel you used.' using errcode = '22023';
  end if;
  if (p_kind = 'report' and v_c.status <> 'ready_for_submission') or (p_kind = 'appeal' and v_c.status <> 'appeal_eligible') then
    raise exception 'This case is not waiting for a % submission.', p_kind using errcode = '23514';
  end if;
  v_cap := private.setting_int(v_c.organisation_id, 'cases.max_submissions_per_day', 1, 200, 20);
  select count(*) into v_today from public.case_submissions s
  where s.organisation_id = v_c.organisation_id and s.confirmed_at > now() - interval '24 hours';
  if v_today >= v_cap then
    raise exception 'The daily limit of % submissions is reached. Reporting is deliberately not done in bulk.', v_cap using errcode = '23514';
  end if;
  v_link := (private.get_setting(v_c.organisation_id, 'cases.official_reporting_url')) #>> '{}';
  insert into public.case_submissions (organisation_id, case_id, kind, channel, official_link, justification, external_reference,
                                       confirmed_by, is_synthetic)
  values (v_c.organisation_id, v_c.id, p_kind, p_channel, v_link, v_c.justification, nullif(btrim(p_reference), ''), v_user, v_c.is_synthetic)
  returning id into v_id;
  if p_kind = 'report' then
    update public.review_cases set submitted_at = now(), submitted_by = v_user where id = v_c.id;
    perform private.set_case_status(v_c.id, 'submitted', 'Submitted by hand through ' || replace(p_channel, '_', ' ') || '.', 'user', v_user::text);
    perform private.set_case_status(v_c.id, 'awaiting_google_decision', 'Waiting for Google''s decision.', 'user', v_user::text);
    update public.review_cases set next_check_at = now() + make_interval(hours => least(greatest(coalesce(
      (private.get_setting(v_c.organisation_id, 'cases.monitoring_schedule') ->> 'first_check_hours')::int, 48), 1), 720))
    where id = v_c.id;
  else
    update public.review_cases set appeal_status = 'submitted' where id = v_c.id;
    perform private.set_case_status(v_c.id, 'appeal_submitted', 'Appeal submitted by hand.', 'user', v_user::text);
    update public.review_cases set next_check_at = private.case_next_check(v_c.id) where id = v_c.id;
  end if;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.' || p_kind || '_submitted', 'review_case', v_c.id::text,
                              null, null, jsonb_build_object('channel', p_channel, 'reference', p_reference), null, 'cases');
  perform private.publish_event(v_c.organisation_id, 'case.submitted', 'review_case', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'kind', p_kind, 'channel', p_channel),
    'case.submitted:' || v_id::text, 'user', v_user::text, 'cases', null, null, null, null, v_c.is_synthetic);
  return v_id;
end;
$$;

-- Google's decision, with the document that shows it (e.g. the decision email the business received).
create function public.record_case_decision(p_case_id uuid, p_decision text, p_description text, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype := private.lock_case(p_case_id, 'cases.verify');
  v_user uuid := (select auth.uid());
  v_evidence uuid;
  v_appeal boolean := v_c.status = 'appeal_submitted';
begin
  if p_decision not in ('removed', 'rejected') then
    raise exception 'Choose removed or rejected.' using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(p_description)), 0) < 10 then
    raise exception 'Describe the official decision and where it came from (10+ characters).' using errcode = '22023';
  end if;
  if v_c.status not in ('awaiting_google_decision', 'still_visible', 'temporarily_unavailable', 'removal_suspected', 'appeal_submitted') then
    raise exception 'A decision cannot be recorded for a % case.', replace(v_c.status, '_', ' ') using errcode = '23514';
  end if;
  insert into public.case_evidence (organisation_id, case_id, kind, description, reference, status, added_by, verified_by, verified_at,
                                    is_synthetic)
  values (v_c.organisation_id, v_c.id, 'official_decision', btrim(p_description), nullif(btrim(p_reference), ''), 'verified',
          v_user, v_user, now(), v_c.is_synthetic)
  returning id into v_evidence;
  update public.review_cases set official_decision = p_decision, official_decision_at = now() where id = v_c.id;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.decision_' || p_decision, 'review_case', v_c.id::text,
                              p_description, jsonb_build_object('status', v_c.status), jsonb_build_object('evidence_id', v_evidence), null, 'cases');
  if v_appeal then
    update public.review_cases set appeal_status = 'resolved' where id = v_c.id;
    perform private.set_case_status(v_c.id, 'appeal_resolved', 'Appeal decided: ' || p_decision || '.', 'user', v_user::text);
  end if;
  if p_decision = 'removed' then
    if not v_appeal and v_c.status <> 'removal_suspected' then
      perform private.set_case_status(v_c.id, 'removal_suspected', 'Official removal decision received.', 'user', v_user::text);
    end if;
    perform private.record_case_success(v_c.id, 'official_decision', v_user, v_evidence);
  else
    if v_appeal then
      perform private.set_case_status(v_c.id, 'closed_unsuccessful', 'The appeal was declined.', 'user', v_user::text);
    else
      perform private.set_case_status(v_c.id, 'rejected', 'Google declined to remove the review.', 'user', v_user::text);
    end if;
    update public.review_cases set next_check_at = null where id = v_c.id;
    perform private.publish_event(v_c.organisation_id, 'case.rejected', 'review_case', v_c.id,
      jsonb_build_object('business_id', v_c.business_id, 'stage', case when v_appeal then 'appeal' else 'report' end),
      'case.rejected:' || v_c.id::text || ':' || case when v_appeal then 'appeal' else 'report' end,
      'user', v_user::text, 'cases', null, null, null, null, v_c.is_synthetic);
  end if;
end;
$$;

-- The agreed verification method: a person confirms after the monitoring evidence is in place.
create function public.verify_case_removal(p_case_id uuid, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype := private.lock_case(p_case_id, 'cases.verify');
  v_user uuid := (select auth.uid());
begin
  if v_c.status <> 'removal_suspected' then
    raise exception 'Only a suspected removal can be verified.' using errcode = '23514';
  end if;
  if coalesce(char_length(btrim(p_note)), 0) < 10 then
    raise exception 'Describe what you checked (10+ characters).' using errcode = '22023';
  end if;
  update public.review_cases set outcome_method = 'agreed_verification', outcome_verified_by = v_user where id = v_c.id;
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'case.removal_verified', 'review_case', v_c.id::text,
                              p_note, null, null, null, 'cases');
  perform private.record_case_success(v_c.id, 'agreed_verification', v_user, null);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Read RPCs
-- -----------------------------------------------------------------------------
create function private.case_row(p_c public.review_cases)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p_c.id, 'case_number', p_c.case_number, 'status', p_c.status, 'status_reason', p_c.status_reason,
    'business', private.business_summary(p_c.business_id), 'agreement_id', p_c.agreement_id, 'client_id', p_c.client_id,
    'policy_key', p_c.policy_key, 'unit_price_cents', p_c.unit_price_cents, 'submitted_at', p_c.submitted_at,
    'last_check_at', p_c.last_check_at, 'last_check_status', p_c.last_check_status, 'next_check_at', p_c.next_check_at,
    'appeal_status', p_c.appeal_status, 'billing_eligible', p_c.billing_eligible, 'is_synthetic', p_c.is_synthetic,
    'pending_evidence', (select count(*) from public.case_evidence e where e.case_id = p_c.id and e.status = 'pending'),
    'created_at', p_c.created_at, 'updated_at', p_c.updated_at);
$$;

create function public.list_review_cases(p_organisation_id uuid, p_view text default 'open', p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_states text[];
begin
  perform private.require_permission(p_organisation_id, 'cases.read');
  v_states := case p_view
    when 'open' then array['customer_agreed', 'awaiting_authorisation', 'awaiting_evidence', 'under_verification', 'approved_for_reporting',
                           'ready_for_submission', 'submitted', 'awaiting_google_decision', 'still_visible', 'temporarily_unavailable',
                           'removal_suspected', 'rejected', 'appeal_eligible', 'appeal_submitted', 'appeal_resolved']
    when 'preparation' then array['awaiting_authorisation', 'awaiting_evidence', 'under_verification']
    when 'reporting' then array['approved_for_reporting', 'ready_for_submission']
    when 'monitoring' then array['submitted', 'awaiting_google_decision', 'still_visible', 'temporarily_unavailable', 'removal_suspected',
                                 'appeal_submitted', 'removal_verified']
    when 'appeals' then array['rejected', 'appeal_eligible', 'appeal_submitted', 'appeal_resolved']
    when 'successful' then array['removal_verified', 'closed_successful']
    when 'closed' then array['closed_successful', 'closed_unsuccessful', 'not_eligible']
    when 'all' then null
  end;
  if p_view not in ('open', 'preparation', 'reporting', 'monitoring', 'appeals', 'successful', 'closed', 'all') then
    raise exception 'Unknown case filter.' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(private.case_row(c) order by c.updated_at desc), '[]'::jsonb) from (
    select * from public.review_cases c
    where c.organisation_id = p_organisation_id and (v_states is null or c.status = any (v_states))
    order by c.updated_at desc limit least(greatest(coalesce(p_limit, 200), 1), 500)) c);
end;
$$;

create function public.get_review_case(p_case_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_c public.review_cases%rowtype;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id;
  if not found then
    raise exception 'Case not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_c.organisation_id, 'cases.read');
  return jsonb_build_object(
    'case', to_jsonb(v_c) - 'organisation_id',
    'business', private.business_summary(v_c.business_id),
    'agreement', (select jsonb_build_object('id', a.id, 'number', a.agreement_number, 'status', a.status,
                    'authority_status', a.authority_status) from public.agreements a where a.id = v_c.agreement_id),
    'evidence', (select coalesce(jsonb_agg(to_jsonb(e) - 'organisation_id' order by e.created_at), '[]'::jsonb)
                 from public.case_evidence e where e.case_id = v_c.id),
    'submissions', (select coalesce(jsonb_agg(to_jsonb(s) - 'organisation_id' order by s.confirmed_at), '[]'::jsonb)
                    from public.case_submissions s where s.case_id = v_c.id),
    'checks', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'checked_at', k.checked_at, 'provider_key', k.provider_key,
                 'returned_status', k.returned_status, 'completeness', k.completeness, 'verification_source', k.verification_source,
                 'pages_fetched', k.pages_fetched, 'cost_micros', k.cost_micros, 'next_check_at', k.next_check_at, 'detail', k.detail)
                 order by k.checked_at desc), '[]'::jsonb)
               from (select * from public.case_status_checks k where k.case_id = v_c.id and k.state = 'done'
                     order by k.checked_at desc limit 50) k),
    'outcome', (select to_jsonb(o) - 'organisation_id' from public.case_outcomes o where o.case_id = v_c.id),
    'official_reporting_url', (private.get_setting(v_c.organisation_id, 'cases.official_reporting_url')) #>> '{}',
    'verification_days', private.setting_int(v_c.organisation_id, 'cases.removal_verification_days', 1, 60, 7)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.review_cases enable row level security;
alter table public.case_evidence enable row level security;
alter table public.case_submissions enable row level security;
alter table public.case_status_checks enable row level security;
alter table public.case_outcomes enable row level security;

create policy review_cases_read on public.review_cases for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('cases.read')));
create policy case_evidence_read on public.case_evidence for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('cases.read')));
create policy case_submissions_read on public.case_submissions for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('cases.read')));
create policy case_status_checks_read on public.case_status_checks for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('cases.read')));
create policy case_outcomes_read on public.case_outcomes for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('cases.read')));

grant select on public.review_cases, public.case_evidence, public.case_submissions, public.case_status_checks,
  public.case_outcomes to authenticated;
grant all on public.review_cases, public.case_evidence, public.case_submissions, public.case_status_checks,
  public.case_outcomes to service_role;

revoke execute on function
  public.cases_open_for_agreement(uuid, uuid, uuid), public.case_check_begin(uuid, uuid, uuid),
  public.case_check_page(uuid, int, uuid, uuid),
  public.case_check_page_record(uuid, int, uuid, uuid, bigint, text, int, boolean, int, text, text, boolean),
  public.case_check_finish(uuid, uuid, uuid, text, text),
  public.add_case_evidence(uuid, text, text, text), public.review_case_evidence(uuid, text, text),
  public.save_case_justification(uuid, text), public.advance_review_case(uuid, text, text),
  public.confirm_case_submission(uuid, text, text, text, boolean), public.record_case_decision(uuid, text, text, text),
  public.verify_case_removal(uuid, text), public.list_review_cases(uuid, text, int), public.get_review_case(uuid)
from public, anon;

grant execute on function
  public.add_case_evidence(uuid, text, text, text), public.review_case_evidence(uuid, text, text),
  public.save_case_justification(uuid, text), public.advance_review_case(uuid, text, text),
  public.confirm_case_submission(uuid, text, text, text, boolean), public.record_case_decision(uuid, text, text, text),
  public.verify_case_removal(uuid, text), public.list_review_cases(uuid, text, int), public.get_review_case(uuid)
to authenticated;

grant execute on function
  public.cases_open_for_agreement(uuid, uuid, uuid), public.case_check_begin(uuid, uuid, uuid),
  public.case_check_page(uuid, int, uuid, uuid),
  public.case_check_page_record(uuid, int, uuid, uuid, bigint, text, int, boolean, int, text, text, boolean),
  public.case_check_finish(uuid, uuid, uuid, text, text)
to service_role;
