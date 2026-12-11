-- =============================================================================
-- Phase 3 (1 of 2): review intelligence (specification §7).
--
--   request_review_analysis / bulk / automatic sweep -> review_retrievals
--     -> job review.fetch_page {retrieval_id, page_seq}
--        -> review_fetch_begin   (licence, freshness, guarded provider call)
--        -> provider adapter     (mock in simulation)
--        -> review_fetch_record  (store within retention, observations, next page)
--     -> job review.assess {business_id}
--        -> review_assessment_batch -> versioned assessor (TypeScript)
--        -> record_review_assessments (validated again here)
--     -> business_review_indicators, event review.assessment_completed
--
-- Rules that hold whatever the caller does:
--   * Reviews are stored only when the provider's licence permits storage and
--     analysis, and only until its retention period ends (then purged).
--   * A retrieval is "complete" only when the provider said so on every page
--     and every page was fetched. Anything else is a sample, and indicators
--     never extrapolate a sample to the reported review count.
--   * A review the provider did not return is recorded as "not returned",
--     never as removed.
--   * A classification fixes its eligibility (check constraint): a genuine
--     complaint, or a review with no identifiable violation, can never be
--     eligible, whoever or whatever classified it.
--   * Model output columns are immutable; only the human verification columns
--     change, and only through verify_review_assessment.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and settings
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('reviews.read', 'intelligence', 'View retrieved reviews, review assessments and review indicators.', false),
  ('reviews.analyse', 'intelligence', 'Request review retrieval and analysis (paid provider calls).', true),
  ('reviews.verify', 'intelligence', 'Confirm or correct review assessments as the human reviewer.', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('reviews.read', 'reviews.analyse', 'reviews.verify');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'reviews.read'), ('operations', 'reviews.analyse'), ('operations', 'reviews.verify'),
  ('sales', 'reviews.read'),
  ('analyst', 'reviews.read');

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('review_analysis.max_pages', 'Most review pages fetched per business in one analysis (1–20). A listing with more pages is analysed as a sample.', 'number', '5'),
  ('review_analysis.auto_on_discovery', 'Analyse reviews automatically for newly discovered businesses. Each analysis makes paid provider calls.', 'boolean', 'false'),
  ('review_analysis.auto_min_reviews', 'Automatic analysis only for listings that report at least this many reviews.', 'number', '3'),
  ('review_analysis.auto_daily_limit', 'Most automatic analyses started per organisation in any 24 hours (0–1000).', 'number', '200');

create function private.setting_int(p_organisation_id uuid, p_key text, p_min int, p_max int, p_default int)
returns int
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb := private.get_setting(p_organisation_id, p_key);
begin
  if v is null or jsonb_typeof(v) <> 'number' then
    return p_default;
  end if;
  return least(greatest(floor((v #>> '{}')::numeric)::int, p_min), p_max);
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Classification taxonomy (mirrored in src/lib/intelligence/classification.ts)
-- -----------------------------------------------------------------------------
create function private.review_classifications()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'genuine_customer_complaint', 'potential_fake_engagement', 'potential_spam', 'potential_conflict_of_interest',
    'harassment', 'threatening_content', 'hate_speech', 'off_topic', 'inappropriate_personal_information',
    'impersonation', 'potential_extortion', 'potential_legal_issue', 'insufficient_information',
    'no_identifiable_violation'
  ];
$$;

-- Fixed by the classification, never chosen by an assessor. Unknown -> null,
-- which the not-null columns and checks below reject (fail closed).
create function private.classification_eligibility(p_classification text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    -- Insufficient information (rating only, or too little text) is not grounds for a dispute:
    -- nothing in it can be confirmed. A person may still correct it later, e.g. from the business's records.
    when p_classification in ('genuine_customer_complaint', 'no_identifiable_violation', 'insufficient_information')
      then 'not_eligible'
    when p_classification = 'potential_legal_issue' then 'needs_review'
    when p_classification in (
      'potential_fake_engagement', 'potential_spam', 'potential_conflict_of_interest', 'harassment',
      'threatening_content', 'hate_speech', 'off_topic', 'inappropriate_personal_information', 'impersonation',
      'potential_extortion'
    ) then 'potentially_eligible'
  end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Tables
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'review_retrieval',
  'One retrieval of a business''s reviews from a provider, page by page.',
  array['queued'],
  array['completed', 'failed', 'cancelled'],
  array[
    ['queued', 'running'], ['queued', 'failed'], ['queued', 'cancelled'],
    ['running', 'completed'], ['running', 'failed'], ['running', 'cancelled']
  ]
);

create table public.review_retrievals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  provider_key text not null,
  provider_business_id text not null check (char_length(provider_business_id) between 1 and 300),
  status text not null default 'queued',
  trigger text not null check (trigger in ('staff', 'bulk', 'discovery')),
  max_pages int not null check (max_pages between 1 and 20),
  pages_fetched int not null default 0 check (pages_fetched >= 0),
  reviews_returned int not null default 0 check (reviews_returned >= 0),
  reviews_new int not null default 0 check (reviews_new >= 0),
  reviews_changed int not null default 0 check (reviews_changed >= 0),
  -- The listing's own review count when the retrieval started (licensed snapshot), for comparison only.
  reported_review_count int check (reported_review_count is null or reported_review_count >= 0),
  provider_partial boolean not null default false,
  saw_all_pages boolean not null default false,
  completeness text check (completeness is null or completeness in ('complete', 'sample')),
  page_token text check (page_token is null or char_length(page_token) <= 2000),
  current_job_id uuid references public.background_jobs (id) on delete set null,
  waiting_reason text check (waiting_reason is null or char_length(waiting_reason) <= 300),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  error text check (error is null or char_length(error) <= 500),
  requested_by uuid references public.profiles (id) on delete set null,
  correlation_id uuid not null default gen_random_uuid(),
  is_synthetic boolean not null default false,
  started_at timestamptz,
  finished_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'completed' or completeness is not null)
);

create unique index review_retrievals_one_active_idx on public.review_retrievals (business_id)
  where status in ('queued', 'running');
create index review_retrievals_org_list_idx on public.review_retrievals (organisation_id, created_at desc, id desc);
create index review_retrievals_business_idx on public.review_retrievals (business_id, created_at desc);
create index review_retrievals_job_idx on public.review_retrievals (current_job_id) where current_job_id is not null;

create trigger review_retrievals_state_machine
  before insert or update of status on public.review_retrievals
  for each row execute function private.enforce_state_machine('review_retrieval');

create trigger review_retrievals_set_updated_at
  before update on public.review_retrievals
  for each row execute function private.set_updated_at();

-- Licensed third-party content: kept only while the licence allows.
create table public.review_cache (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  provider_key text not null,
  provider_review_id text not null check (char_length(provider_review_id) between 1 and 300),
  rating int not null check (rating between 1 and 5),
  review_text text check (review_text is null or char_length(review_text) <= 5000),
  -- sha256 of "rating:text": identifies exactly what an assessment looked at.
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  author_label text check (author_label is null or char_length(author_label) <= 120),
  published_at timestamptz not null,
  permitted_uses text[] not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- Latest observation only. 'not_returned' is never treated as removed.
  last_observation text not null default 'returned' check (last_observation in ('returned', 'not_returned')),
  last_observed_at timestamptz not null default now(),
  content_changed_at timestamptz,
  fetched_at timestamptz not null,
  retain_until timestamptz not null,
  current_assessment_id uuid,
  is_synthetic boolean not null default false,
  unique (business_id, provider_config_id, provider_review_id)
);

create index review_cache_business_idx on public.review_cache (business_id, published_at desc);
create index review_cache_retention_idx on public.review_cache (retain_until);
create index review_cache_unassessed_idx on public.review_cache (business_id) where current_assessment_id is null;
create index review_cache_org_idx on public.review_cache (organisation_id, published_at desc);

create table public.review_observations (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  review_id uuid not null references public.review_cache (id) on delete cascade,
  retrieval_id uuid not null references public.review_retrievals (id) on delete cascade,
  observation text not null check (observation in ('returned', 'not_returned')),
  observed_at timestamptz not null default now(),
  unique (retrieval_id, review_id)
);

create index review_observations_review_idx on public.review_observations (review_id, observed_at desc);

select private.define_state_machine(
  'review_verification',
  'Human verification of a review assessment. A confirmation can later be corrected; nothing returns to unverified.',
  array['unverified'],
  array[]::text[],
  array[['unverified', 'confirmed'], ['unverified', 'corrected'], ['confirmed', 'corrected']]
);

create table public.review_assessments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  review_id uuid not null references public.review_cache (id) on delete cascade,
  assessor_key text not null check (assessor_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  assessor_version text not null check (assessor_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  classification text not null check (classification = any (private.review_classifications())),
  secondary_classifications text[] not null default '{}'::text[]
    check (cardinality(secondary_classifications) <= 5
           and secondary_classifications <@ private.review_classifications()),
  sentiment text not null check (sentiment in ('positive', 'neutral', 'negative', 'mixed')),
  complaint_category text not null check (complaint_category in (
    'none', 'service_quality', 'timeliness', 'pricing', 'billing', 'communication', 'staff_behaviour',
    'hygiene_safety', 'other'
  )),
  potential_violation boolean not null,
  eligibility text not null,
  evidence_availability text not null
    check (evidence_availability in ('in_review_text', 'customer_records', 'external_evidence', 'none')),
  -- Character offsets into the review text, not quotations: no content of its own.
  evidence jsonb not null default '[]'::jsonb
    check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 20),
  confidence text not null check (confidence in ('low', 'medium', 'high')),
  required_verification text not null
    check (required_verification in ('none', 'human_review', 'customer_records', 'legal_review')),
  review_age_days int not null check (review_age_days between 0 and 36500),
  reasons jsonb not null default '[]'::jsonb
    check (jsonb_typeof(reasons) = 'array' and jsonb_array_length(reasons) <= 10),
  assessed_at timestamptz not null default now(),
  verification_status text not null default 'unverified',
  verified_classification text check (verified_classification is null
                                      or verified_classification = any (private.review_classifications())),
  verified_eligibility text,
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz,
  verification_note text check (verification_note is null or char_length(verification_note) <= 1000),
  is_synthetic boolean not null default false,
  check (eligibility = private.classification_eligibility(classification)),
  check (potential_violation = (eligibility = 'potentially_eligible')),
  check (not (classification = any (secondary_classifications))),
  check ((verification_status = 'unverified') = (verified_classification is null)),
  check ((verification_status = 'unverified') = (verified_at is null)),
  check (verified_classification is null
         or verified_eligibility = private.classification_eligibility(verified_classification)),
  check (verified_classification is not null or verified_eligibility is null)
);

create index review_assessments_review_idx on public.review_assessments (review_id, assessed_at desc);
create index review_assessments_business_idx on public.review_assessments (business_id);
create index review_assessments_org_queue_idx
  on public.review_assessments (organisation_id, verification_status, assessed_at desc, id desc);

alter table public.review_cache
  add constraint review_cache_current_assessment_fk
  foreign key (current_assessment_id) references public.review_assessments (id) on delete set null;

create trigger review_assessments_verification_state_machine
  before insert or update of verification_status on public.review_assessments
  for each row execute function private.enforce_state_machine('review_verification', 'verification_status');

-- What the assessor produced is a record; only verification (and the
-- business link, on merge) may change.
create function private.protect_review_assessment()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable text[] := array[
    'business_id', 'verification_status', 'verified_classification', 'verified_eligibility', 'verified_by',
    'verified_at', 'verification_note'
  ];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'Assessment results are immutable; record a new assessment or a verification instead.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger review_assessments_immutable
  before update on public.review_assessments
  for each row execute function private.protect_review_assessment();

create function private.protect_review_observation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'review_observations is append-only.' using errcode = '42501';
end;
$$;

create trigger review_observations_append_only
  before update on public.review_observations
  for each row execute function private.protect_review_observation();

-- Permitted reputation indicators per business (aggregates, no review content).
create table public.business_review_indicators (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  reported_rating numeric(2, 1),
  reported_review_count int,
  reported_provider_key text,
  retrieved_count int not null default 0,
  -- complete: the provider's full set; sample: anything less; none: nothing retrieved.
  dataset text not null default 'none' check (dataset in ('complete', 'sample', 'none')),
  star_1 int not null default 0,
  star_2 int not null default 0,
  star_3 int not null default 0,
  star_4 int not null default 0,
  star_5 int not null default 0,
  negative_count int not null default 0,
  -- Share of the retrieved reviews (of a sample, when dataset = 'sample').
  negative_share numeric(5, 4),
  recent_negative_count int not null default 0,
  latest_review_at timestamptz,
  median_review_age_days int,
  assessed_count int not null default 0,
  -- Potential violations awaiting a person / confirmed by a person.
  flagged_count int not null default 0,
  confirmed_count int not null default 0,
  needs_review_count int not null default 0,
  last_retrieved_at timestamptz,
  last_assessed_at timestamptz,
  is_synthetic boolean not null default false,
  computed_at timestamptz not null default now()
);

create index business_review_indicators_org_idx on public.business_review_indicators (organisation_id);

-- -----------------------------------------------------------------------------
-- 4. Events and handlers
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description) values
  ('review.analysis_requested', 1, 'review_retrieval', 'Review retrieval and analysis was requested for a business (by staff, in bulk, or automatically after discovery).'),
  ('review.retrieval_finished', 1, 'review_retrieval', 'A review retrieval completed, failed or was cancelled.'),
  ('review.assessment_completed', 1, 'business', 'A business''s retrieved reviews were assessed.'),
  ('review.assessment_verified', 1, 'review_assessment', 'A person confirmed or corrected a review assessment.');

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('review.fetch_page',
   'Fetches one page of a business''s reviews from a data provider, stores it within the licence''s retention period, then queues the next page or the assessment.',
   'business', 'jobs_default', 5, 15, 900, 120, '{all_automation,provider_calls}', null),
  ('review.assess',
   'Assesses a batch of retrieved reviews with the versioned rules assessor and records the structured results.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null);

-- -----------------------------------------------------------------------------
-- 5. Internals
-- -----------------------------------------------------------------------------
create function private.review_content_sha256(p_rating int, p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_rating::text || ':' || coalesce(p_text, ''), 'UTF8')), 'hex');
$$;

create function private.refresh_review_indicators(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_last public.review_retrievals%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    return;
  end if;
  if v_b.status = 'merged' then
    delete from public.business_review_indicators where business_id = v_b.id;
    return;
  end if;

  select * into v_last from public.review_retrievals r
  where r.business_id = v_b.id and r.status in ('completed', 'failed')
  order by r.finished_at desc nulls last, r.created_at desc limit 1;

  insert into public.business_review_indicators as i (
    business_id, organisation_id, reported_rating, reported_review_count, reported_provider_key, retrieved_count,
    dataset, star_1, star_2, star_3, star_4, star_5, negative_count, negative_share, recent_negative_count,
    latest_review_at, median_review_age_days, assessed_count, flagged_count, confirmed_count, needs_review_count,
    last_retrieved_at, last_assessed_at, is_synthetic, computed_at
  )
  select
    v_b.id, v_b.organisation_id, s.rating, s.review_count, s.provider_key, agg.n,
    case when agg.n = 0 then 'none'
         when v_last.status = 'completed' and v_last.completeness = 'complete' then 'complete'
         else 'sample' end,
    agg.s1, agg.s2, agg.s3, agg.s4, agg.s5, agg.s1 + agg.s2,
    case when agg.n > 0 then round((agg.s1 + agg.s2)::numeric / agg.n, 4) end,
    agg.recent_negative, agg.latest, agg.median_age, agg.assessed, agg.flagged, agg.confirmed, agg.needs_review,
    (select max(r.finished_at) from public.review_retrievals r where r.business_id = v_b.id and r.status = 'completed'),
    agg.last_assessed, v_b.is_synthetic, now()
  from (
    select
      count(*)::int as n,
      count(*) filter (where c.rating = 1)::int as s1,
      count(*) filter (where c.rating = 2)::int as s2,
      count(*) filter (where c.rating = 3)::int as s3,
      count(*) filter (where c.rating = 4)::int as s4,
      count(*) filter (where c.rating = 5)::int as s5,
      count(*) filter (where c.rating <= 2 and c.published_at > now() - interval '90 days')::int as recent_negative,
      max(c.published_at) as latest,
      round(percentile_cont(0.5) within group (
        order by extract(epoch from (now() - c.published_at)) / 86400))::int as median_age,
      count(a.id)::int as assessed,
      count(a.id) filter (where a.verification_status = 'unverified'
                            and a.eligibility = 'potentially_eligible')::int as flagged,
      count(a.id) filter (where a.verification_status <> 'unverified'
                            and a.verified_eligibility = 'potentially_eligible')::int as confirmed,
      count(a.id) filter (where coalesce(a.verified_eligibility, a.eligibility) = 'needs_review')::int as needs_review,
      max(a.assessed_at) as last_assessed
    from public.review_cache c
    left join public.review_assessments a on a.id = c.current_assessment_id
    where c.business_id = v_b.id and c.retain_until > now()
  ) agg
  left join lateral (
    select x.rating, x.review_count, x.provider_key
    from public.external_business_snapshots x
    where x.business_id = v_b.id and x.retain_until > now()
    order by x.fetched_at desc limit 1
  ) s on true
  on conflict (business_id) do update set
    reported_rating = excluded.reported_rating,
    reported_review_count = excluded.reported_review_count,
    reported_provider_key = excluded.reported_provider_key,
    retrieved_count = excluded.retrieved_count,
    dataset = excluded.dataset,
    star_1 = excluded.star_1, star_2 = excluded.star_2, star_3 = excluded.star_3,
    star_4 = excluded.star_4, star_5 = excluded.star_5,
    negative_count = excluded.negative_count,
    negative_share = excluded.negative_share,
    recent_negative_count = excluded.recent_negative_count,
    latest_review_at = excluded.latest_review_at,
    median_review_age_days = excluded.median_review_age_days,
    assessed_count = excluded.assessed_count,
    flagged_count = excluded.flagged_count,
    confirmed_count = excluded.confirmed_count,
    needs_review_count = excluded.needs_review_count,
    last_retrieved_at = excluded.last_retrieved_at,
    last_assessed_at = excluded.last_assessed_at,
    is_synthetic = excluded.is_synthetic,
    computed_at = excluded.computed_at;
end;
$$;

create function private.enqueue_review_page(p_retrieval_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.review_retrievals%rowtype;
  v_job uuid;
  v_seq int;
begin
  select * into v_r from public.review_retrievals r where r.id = p_retrieval_id;
  v_seq := v_r.pages_fetched + 1;
  v_job := private.create_job(
    v_r.organisation_id, 'review.fetch_page',
    jsonb_build_object('retrieval_id', v_r.id, 'page_seq', v_seq),
    'review_retrieval:' || v_r.id::text || ':' || v_seq::text,
    v_r.correlation_id, null, 0, null, v_r.is_synthetic
  );
  update public.review_retrievals set current_job_id = v_job where id = v_r.id;
  return v_job;
end;
$$;

create function private.enqueue_review_assessment(p_business_id uuid, p_key text, p_correlation_id uuid, p_is_synthetic boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select b.organisation_id into v_org from public.businesses b where b.id = p_business_id;
  if v_org is null or not exists (
    select 1 from public.review_cache c
    where c.business_id = p_business_id and c.current_assessment_id is null and c.retain_until > now()
      and 'analysis' = any (c.permitted_uses)
  ) then
    return null;
  end if;
  return private.create_job(
    v_org, 'review.assess', jsonb_build_object('business_id', p_business_id), p_key, p_correlation_id,
    null, 0, null, p_is_synthetic
  );
end;
$$;

create function private.finish_review_retrieval(p_retrieval_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.review_retrievals%rowtype;
  v_cost bigint;
  v_name text;
begin
  select * into v_r from public.review_retrievals r where r.id = p_retrieval_id for update;
  if not found or v_r.status not in ('queued', 'running') then
    return;
  end if;

  select coalesce(sum(pr.cost_micros), 0) into v_cost
  from public.provider_requests pr
  where pr.business_id = v_r.business_id and pr.capability = 'get_business_reviews'
    and pr.requested_at >= v_r.created_at
    and exists (select 1 from public.background_jobs j
                where j.id = pr.job_id and j.handler_key = 'review.fetch_page'
                  and j.payload ->> 'retrieval_id' = v_r.id::text);

  update public.review_retrievals set
    status = p_status,
    finished_at = now(),
    error = case when p_status = 'completed' then null else left(p_reason, 500) end,
    waiting_reason = null,
    cost_micros = v_cost,
    completeness = case when p_status = 'completed' then completeness
                        when pages_fetched > 0 then 'sample' end,
    page_token = case when p_status = 'completed' then null else page_token end
  where id = v_r.id
  returning * into v_r;

  perform private.refresh_review_indicators(v_r.business_id);

  perform private.publish_event(
    v_r.organisation_id, 'review.retrieval_finished', 'review_retrieval', v_r.id,
    jsonb_build_object(
      'business_id', v_r.business_id, 'provider_key', v_r.provider_key, 'outcome', v_r.status,
      'completeness', v_r.completeness, 'pages', v_r.pages_fetched, 'reviews_returned', v_r.reviews_returned,
      'reviews_new', v_r.reviews_new, 'reviews_changed', v_r.reviews_changed
    ),
    'review.retrieval_finished:' || v_r.id::text, 'automation', null, 'reviews',
    v_r.correlation_id, null, null, null, v_r.is_synthetic
  );

  if p_status = 'failed' then
    select b.display_name into v_name from public.businesses b where b.id = v_r.business_id;
    perform private.raise_exception_record(
      v_r.organisation_id, 'review.retrieval_failed', 'warning',
      left('Review retrieval failed: ' || coalesce(v_name, 'unknown business'), 300),
      coalesce(p_reason, 'The reviews could not be retrieved.'),
      jsonb_build_object('retrieval_id', v_r.id, 'business_id', v_r.business_id, 'provider_key', v_r.provider_key,
                         'pages_fetched', v_r.pages_fetched),
      'review_retrieval', v_r.id, 'review_retrieval_failed:' || v_r.business_id::text, v_r.correlation_id
    );
  end if;

  -- Whatever was stored is assessed, labelled as a sample when incomplete.
  if p_status in ('completed', 'failed') and v_r.reviews_returned > 0 then
    perform private.enqueue_review_assessment(
      v_r.business_id, 'review.assess:retrieval:' || v_r.id::text, v_r.correlation_id, v_r.is_synthetic
    );
  end if;
end;
$$;

-- Creates a retrieval (or explains why not). Callers decide whether a
-- refusal is an error (staff) or a skip (bulk, automatic).
create function private.create_review_retrieval(
  p_business_id uuid, p_provider_key text, p_trigger text, p_actor uuid, p_ignore_freshness boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_key text := nullif(trim(p_provider_key), '');
  v_pid text;
  v_reported int;
  v_existing uuid;
  v_r public.review_retrievals%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id for update;
  if not found then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'not_found', 'message', 'Business not found.');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'not_active',
                              'message', 'Only active businesses can be analysed.');
  end if;
  if v_key is null then
    select i.namespace into v_key from public.business_identifiers i
    where i.business_id = v_b.id and i.kind = 'provider_id'
    order by i.created_at desc limit 1;
  end if;
  select i.value into v_pid from public.business_identifiers i
  where i.business_id = v_b.id and i.kind = 'provider_id' and i.namespace = v_key
  order by i.created_at desc limit 1;
  select * into v_cfg from public.provider_configs c where c.organisation_id = v_b.organisation_id and c.key = v_key;
  if v_pid is null or v_cfg.id is null then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'no_listing',
                              'message', 'This business has no listing at that provider, so its reviews cannot be retrieved there.');
  end if;
  if v_cfg.status <> 'approved' then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'not_approved',
                              'message', format('Provider "%s" is %s, not approved.', v_cfg.name, v_cfg.status));
  end if;
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = 'get_business_reviews';
  if not found or not v_cap.is_enabled then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'capability_disabled',
                              'message', format('Provider "%s" does not offer review retrieval (or it is disabled).', v_cfg.name));
  end if;
  -- Licence (spec §7): analyse only where the data usage permissions allow it.
  if not ('analysis' = any (v_cap.permitted_uses)) then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'use_not_permitted',
                              'message', format('The licence configured for "%s" does not permit analysing its reviews.', v_cfg.name));
  end if;
  if not v_cap.may_store or coalesce(v_cap.retention_days, 0) <= 0 then
    return jsonb_build_object('outcome', 'unavailable', 'code', 'storage_not_permitted',
                              'message', format('The licence configured for "%s" does not allow storing reviews, so they cannot be analysed.', v_cfg.name));
  end if;

  select r.id into v_existing from public.review_retrievals r
  where r.business_id = v_b.id and r.status in ('queued', 'running');
  if v_existing is not null then
    return jsonb_build_object('outcome', 'already_running', 'retrieval_id', v_existing,
                              'message', 'Reviews are already being retrieved for this business.');
  end if;
  if not coalesce(p_ignore_freshness, false) and v_cap.freshness_seconds is not null then
    select r.id into v_existing from public.review_retrievals r
    where r.business_id = v_b.id and r.provider_config_id = v_cfg.id and r.status = 'completed'
      and r.finished_at > now() - make_interval(secs => v_cap.freshness_seconds)
    order by r.finished_at desc limit 1;
    if v_existing is not null then
      return jsonb_build_object('outcome', 'fresh', 'retrieval_id', v_existing,
                                'message', 'Reviews were retrieved recently and are still fresh.');
    end if;
  end if;

  select x.review_count into v_reported from public.external_business_snapshots x
  where x.business_id = v_b.id and x.provider_config_id = v_cfg.id and x.retain_until > now()
  order by x.fetched_at desc limit 1;

  insert into public.review_retrievals (
    organisation_id, business_id, provider_config_id, provider_key, provider_business_id, trigger, max_pages,
    reported_review_count, requested_by, is_synthetic
  ) values (
    v_b.organisation_id, v_b.id, v_cfg.id, v_cfg.key, v_pid, p_trigger,
    private.setting_int(v_b.organisation_id, 'review_analysis.max_pages', 1, 20, 5),
    v_reported, p_actor, v_b.is_synthetic or v_cfg.is_synthetic
  )
  returning * into v_r;

  perform private.publish_event(
    v_r.organisation_id, 'review.analysis_requested', 'review_retrieval', v_r.id,
    jsonb_build_object('business_id', v_b.id, 'provider_key', v_cfg.key, 'trigger', p_trigger),
    'review.analysis_requested:' || v_r.id::text,
    case when p_actor is null then 'automation' else 'user' end, p_actor::text, 'reviews',
    v_r.correlation_id, null, null, null, v_r.is_synthetic
  );
  perform private.enqueue_review_page(v_r.id);
  return jsonb_build_object('outcome', 'queued', 'retrieval_id', v_r.id,
                            'message', 'Review retrieval queued.');
end;
$$;

create function private.fail_orphaned_review_retrievals()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_count int := 0;
begin
  for r in
    select rr.id, j.last_error from public.review_retrievals rr
    join public.background_jobs j on j.id = rr.current_job_id
    where rr.status in ('queued', 'running') and j.status in ('dead_lettered', 'cancelled')
    limit 100
  loop
    perform private.finish_review_retrieval(r.id, 'failed',
      'The page job stopped permanently: ' || coalesce(r.last_error, 'unknown error'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Cron (every minute): tidies up, then starts automatic analyses where an
-- administrator turned them on. Bounded per organisation and per day, and
-- never while the provider-call kill switches are paused.
create function private.schedule_review_analysis()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_room int;
  v_min int;
  v_business uuid;
  v_result jsonb;
  v_count int := 0;
begin
  perform private.fail_orphaned_review_retrievals();

  for v_org in
    select o.id from public.organisations o
    where private.get_setting(o.id, 'review_analysis.auto_on_discovery') = 'true'::jsonb
    order by o.id
  loop
    if cardinality(private.blocking_controls(v_org, array['all_automation', 'provider_calls'])) > 0 then
      continue;
    end if;
    select least(20, private.setting_int(v_org, 'review_analysis.auto_daily_limit', 0, 1000, 200) - count(*))::int
    into v_room
    from public.review_retrievals r
    where r.organisation_id = v_org and r.trigger = 'discovery' and r.created_at > now() - interval '24 hours';
    continue when v_room <= 0;
    v_min := private.setting_int(v_org, 'review_analysis.auto_min_reviews', 0, 100000, 3);

    for v_business in
      select b.id from public.businesses b
      where b.organisation_id = v_org and b.status = 'active' and b.source = 'discovery'
        and b.created_at > now() - interval '7 days'
        and not exists (select 1 from public.review_retrievals r where r.business_id = b.id)
        and exists (select 1 from public.external_business_snapshots x
                    where x.business_id = b.id and x.retain_until > now() and x.review_count >= v_min)
      order by b.created_at
      limit v_room
    loop
      v_result := private.create_review_retrieval(v_business, null, 'discovery', null, false);
      if v_result ->> 'outcome' = 'queued' then
        v_count := v_count + 1;
      end if;
    end loop;
  end loop;
  return v_count;
end;
$$;

-- Reviews follow a merged business to the record it was merged into.
create function private.on_business_status_reviews()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('merged', 'archived') then
    update public.review_retrievals
    set status = 'cancelled', finished_at = now(), waiting_reason = null,
        error = case when new.status = 'merged' then 'The business was merged into another record.'
                     else 'The business was archived.' end
    where business_id = new.id and status in ('queued', 'running');
  end if;
  if new.status = 'merged' and new.merged_into_id is not null then
    delete from public.review_cache m
    using public.review_cache k
    where m.business_id = new.id and k.business_id = new.merged_into_id
      and k.provider_config_id = m.provider_config_id and k.provider_review_id = m.provider_review_id;
    update public.review_cache set business_id = new.merged_into_id where business_id = new.id;
    update public.review_assessments set business_id = new.merged_into_id where business_id = new.id;
    update public.review_retrievals set business_id = new.merged_into_id where business_id = new.id;
    delete from public.business_review_indicators where business_id = new.id;
    perform private.refresh_review_indicators(new.merged_into_id);
  end if;
  return null;
end;
$$;

create trigger businesses_review_status
  after update of status on public.businesses
  for each row when (old.status is distinct from new.status)
  execute function private.on_business_status_reviews();

-- -----------------------------------------------------------------------------
-- 6. Worker RPCs (service role only)
-- -----------------------------------------------------------------------------
create function public.review_fetch_begin(p_retrieval_id uuid, p_page_seq int, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_r public.review_retrievals%rowtype;
  v_status text;
  v_cap public.provider_capabilities%rowtype;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_r from public.review_retrievals r
  where r.id = p_retrieval_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'retrieval_not_found');
  end if;
  if v_r.status not in ('queued', 'running') then
    return jsonb_build_object('action', 'skip', 'reason', 'retrieval_' || v_r.status);
  end if;
  if p_page_seq <= v_r.pages_fetched then
    return jsonb_build_object('action', 'skip', 'reason', 'already_recorded');
  end if;
  if p_page_seq <> v_r.pages_fetched + 1 then
    return jsonb_build_object('action', 'skip', 'reason', 'out_of_order');
  end if;
  select b.status into v_status from public.businesses b where b.id = v_r.business_id;
  if v_status is distinct from 'active' then
    perform private.finish_review_retrieval(v_r.id, 'cancelled', 'The business is no longer active.');
    return jsonb_build_object('action', 'skip', 'reason', 'business_not_active');
  end if;

  -- The licence is checked again: it may have changed since the request.
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_r.provider_config_id and pc.capability = 'get_business_reviews';
  if not found or not v_cap.may_store or coalesce(v_cap.retention_days, 0) <= 0
     or not ('analysis' = any (v_cap.permitted_uses)) then
    perform private.finish_review_retrieval(v_r.id, 'failed',
      'The provider''s licence no longer permits storing and analysing reviews.');
    return jsonb_build_object('action', 'stop', 'reason', 'licence', 'message',
      'The provider''s licence no longer permits storing and analysing reviews.');
  end if;

  if v_r.status = 'queued' then
    update public.review_retrievals set status = 'running', started_at = coalesce(started_at, now())
    where id = v_r.id returning * into v_r;
  end if;

  v_decision := private.provider_call_begin(
    v_r.organisation_id, v_r.provider_config_id, 'get_business_reviews', 'analysis', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':reviews', null, v_r.business_id
  );
  if v_decision ->> 'decision' = 'reject' then
    perform private.finish_review_retrieval(v_r.id, 'failed', v_decision ->> 'message');
    return jsonb_build_object('action', 'stop', 'reason', v_decision ->> 'reason_code', 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' = 'defer' then
    update public.review_retrievals set waiting_reason = left(v_decision ->> 'message', 300) where id = v_r.id;
    return jsonb_build_object('action', 'defer', 'reason', v_decision ->> 'reason',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int, 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    return jsonb_build_object('action', 'defer', 'reason', 'provider_request_conflict', 'delay_seconds', 5,
                              'message', 'The provider request was already used; retrying.');
  end if;

  update public.review_retrievals set waiting_reason = null where id = v_r.id;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_r.organisation_id;
  return jsonb_build_object(
    'action', 'fetch',
    'retrieval_id', v_r.id,
    'page_seq', p_page_seq,
    'request_id', (v_decision ->> 'request_id')::bigint,
    'business_id', v_r.business_id,
    'provider_business_id', v_r.provider_business_id,
    'page_token', v_r.page_token,
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', v_r.is_synthetic
  );
end;
$$;

create function public.review_fetch_record(
  p_retrieval_id uuid,
  p_page_seq int,
  p_job_id uuid,
  p_lease_token uuid,
  p_request_id bigint,
  p_outcome text,
  p_latency_ms int,
  p_items jsonb,
  p_next_page_token text,
  p_completeness text,
  p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_req public.provider_requests%rowtype;
  v_finish jsonb;
  v_r public.review_retrievals%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_item jsonb;
  v_existing public.review_cache%rowtype;
  v_review_id uuid;
  v_rating int;
  v_text text;
  v_published timestamptz;
  v_hash text;
  v_count int := 0;
  v_new int := 0;
  v_changed int := 0;
  v_synthetic boolean;
  v_complete boolean;
  v_done boolean;
begin
  if p_outcome not in ('ok', 'not_found') then
    raise exception 'Use finish_provider_request for failed calls.' using errcode = '22023';
  end if;
  if p_outcome = 'ok' and (p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 100) then
    raise exception 'A page holds an array of at most 100 reviews.' using errcode = '22023';
  end if;
  if p_completeness is not null and p_completeness not in ('complete', 'partial') then
    raise exception 'Unknown completeness "%".', p_completeness using errcode = '22023';
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.organisation_id = v_job.organisation_id and r.job_id = p_job_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_finish := private.provider_call_finish(
    p_request_id, p_outcome, null, p_latency_ms,
    case when p_outcome = 'ok' then jsonb_array_length(p_items) else 0 end,
    p_completeness, null, p_is_synthetic
  );
  if (v_finish ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'retrieval_status', null, 'recorded', 0);
  end if;

  select * into v_r from public.review_retrievals r
  where r.id = p_retrieval_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_r.status <> 'running' or p_page_seq <> v_r.pages_fetched + 1 then
    -- Cancelled meanwhile, or a stale page: the data is discarded, not stored.
    return jsonb_build_object('duplicate', false, 'retrieval_status', v_r.status, 'recorded', 0);
  end if;

  if p_outcome = 'not_found' then
    perform private.finish_review_retrieval(v_r.id, 'failed',
      'The provider did not return this listing. That is not evidence that the business closed.');
    return jsonb_build_object('duplicate', false, 'retrieval_status', 'failed', 'recorded', 0);
  end if;

  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_r.provider_config_id and pc.capability = 'get_business_reviews';
  if not found or not v_cap.may_store or coalesce(v_cap.retention_days, 0) <= 0 then
    perform private.finish_review_retrieval(v_r.id, 'failed', 'The provider''s licence does not allow storing reviews.');
    return jsonb_build_object('duplicate', false, 'retrieval_status', 'failed', 'recorded', 0);
  end if;
  v_synthetic := v_r.is_synthetic or coalesce(p_is_synthetic, false);

  for v_item in select e from jsonb_array_elements(p_items) e loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(char_length(v_item ->> 'provider_review_id'), 0) not between 1 and 300
       or jsonb_typeof(v_item -> 'rating') <> 'number'
       or (v_item ->> 'rating') !~ '^[1-5]$'
       or (v_item ? 'text' and jsonb_typeof(v_item -> 'text') not in ('string', 'null'))
       or coalesce(char_length(v_item ->> 'text'), 0) > 5000
       or coalesce(char_length(v_item ->> 'author_label'), 0) > 120 then
      raise exception 'A review in the page is malformed.' using errcode = '22023';
    end if;
    begin
      v_published := (v_item ->> 'published_at')::timestamptz;
    exception when others then
      raise exception 'A review in the page has an invalid publication time.' using errcode = '22023';
    end;
    if v_published is null then
      raise exception 'A review in the page has no publication time.' using errcode = '22023';
    end if;
    v_rating := (v_item ->> 'rating')::int;
    v_text := v_item ->> 'text';
    v_hash := private.review_content_sha256(v_rating, v_text);

    select * into v_existing from public.review_cache c
    where c.business_id = v_r.business_id and c.provider_config_id = v_r.provider_config_id
      and c.provider_review_id = v_item ->> 'provider_review_id'
    for update;
    if not found then
      insert into public.review_cache (
        organisation_id, business_id, provider_config_id, provider_key, provider_review_id, rating, review_text,
        content_sha256, author_label, published_at, permitted_uses, fetched_at, retain_until, is_synthetic
      ) values (
        v_r.organisation_id, v_r.business_id, v_r.provider_config_id, v_r.provider_key,
        v_item ->> 'provider_review_id', v_rating, v_text, v_hash, nullif(v_item ->> 'author_label', ''),
        v_published, v_cap.permitted_uses, now(), now() + make_interval(days => v_cap.retention_days), v_synthetic
      )
      returning id into v_review_id;
      v_new := v_new + 1;
    else
      update public.review_cache set
        rating = v_rating,
        review_text = v_text,
        content_sha256 = v_hash,
        author_label = nullif(v_item ->> 'author_label', ''),
        published_at = v_published,
        permitted_uses = v_cap.permitted_uses,
        last_seen_at = now(),
        last_observation = 'returned',
        last_observed_at = now(),
        fetched_at = now(),
        retain_until = now() + make_interval(days => v_cap.retention_days),
        is_synthetic = v_synthetic,
        -- Edited text needs a fresh assessment; the old one stays in history.
        content_changed_at = case when content_sha256 <> v_hash then now() else content_changed_at end,
        current_assessment_id = case when content_sha256 <> v_hash then null else current_assessment_id end
      where id = v_existing.id;
      v_review_id := v_existing.id;
      if v_existing.content_sha256 <> v_hash then
        v_changed := v_changed + 1;
      end if;
    end if;
    insert into public.review_observations (organisation_id, review_id, retrieval_id, observation)
    values (v_r.organisation_id, v_review_id, v_r.id, 'returned')
    on conflict (retrieval_id, review_id) do nothing;
    v_count := v_count + 1;
  end loop;

  update public.review_retrievals set
    pages_fetched = pages_fetched + 1,
    reviews_returned = reviews_returned + v_count,
    reviews_new = reviews_new + v_new,
    reviews_changed = reviews_changed + v_changed,
    page_token = left(p_next_page_token, 2000),
    provider_partial = provider_partial or coalesce(p_completeness, 'partial') <> 'complete'
  where id = v_r.id
  returning * into v_r;

  if v_changed > 0 then
    -- Edited reviews lost their assessment: indicators (and anything that
    -- depends on them, such as compliance) must not wait for the last page.
    perform private.refresh_review_indicators(v_r.business_id);
  end if;

  v_done := p_next_page_token is null or v_r.pages_fetched >= v_r.max_pages;
  if not v_done then
    perform private.enqueue_review_page(v_r.id);
    return jsonb_build_object('duplicate', false, 'retrieval_status', 'running', 'recorded', v_count,
                              'reviews_new', v_new, 'reviews_changed', v_changed, 'next_page_seq', v_r.pages_fetched + 1);
  end if;

  -- Complete only if the provider said so on every page and every page was fetched.
  v_complete := p_next_page_token is null and not v_r.provider_partial;
  update public.review_retrievals
  set completeness = case when v_complete then 'complete' else 'sample' end,
      saw_all_pages = p_next_page_token is null
  where id = v_r.id;
  if v_complete then
    -- Stored reviews this complete listing did not include: observed as not
    -- returned (they may be hidden, filtered or temporarily missing), never removed.
    insert into public.review_observations (organisation_id, review_id, retrieval_id, observation)
    select c.organisation_id, c.id, v_r.id, 'not_returned'
    from public.review_cache c
    where c.business_id = v_r.business_id and c.provider_config_id = v_r.provider_config_id
      and not exists (select 1 from public.review_observations o where o.retrieval_id = v_r.id and o.review_id = c.id)
    on conflict (retrieval_id, review_id) do nothing;
    update public.review_cache c set last_observation = 'not_returned', last_observed_at = now()
    where c.business_id = v_r.business_id and c.provider_config_id = v_r.provider_config_id
      and exists (select 1 from public.review_observations o
                  where o.retrieval_id = v_r.id and o.review_id = c.id and o.observation = 'not_returned');
  end if;
  perform private.finish_review_retrieval(v_r.id, 'completed');
  return jsonb_build_object('duplicate', false, 'retrieval_status', 'completed', 'recorded', v_count,
                            'reviews_new', v_new, 'reviews_changed', v_changed, 'next_page_seq', null);
end;
$$;

create function public.review_fetch_fail(p_retrieval_id uuid, p_job_id uuid, p_lease_token uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
begin
  if exists (select 1 from public.review_retrievals r
             where r.id = p_retrieval_id and r.organisation_id = v_job.organisation_id and r.status in ('queued', 'running')) then
    perform private.finish_review_retrieval(p_retrieval_id, 'failed',
      coalesce(nullif(trim(p_reason), ''), 'The reviews could not be retrieved.'));
  end if;
end;
$$;

create function public.review_assessment_batch(p_business_id uuid, p_job_id uuid, p_lease_token uuid, p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_reviews jsonb;
begin
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_active');
  end if;
  -- Only what the licence permits to be analysed, and only while it is retained.
  select coalesce(jsonb_agg(jsonb_build_object(
           'review_id', c.id, 'rating', c.rating, 'text', c.review_text, 'published_at', c.published_at,
           'input_sha256', c.content_sha256) order by c.published_at desc), '[]'::jsonb)
  into v_reviews
  from (
    select * from public.review_cache c
    where c.business_id = v_b.id and c.current_assessment_id is null and c.retain_until > now()
      and 'analysis' = any (c.permitted_uses)
    order by c.published_at desc
    limit least(greatest(coalesce(p_limit, 100), 1), 200)
  ) c;
  if jsonb_array_length(v_reviews) = 0 then
    return jsonb_build_object('action', 'skip', 'reason', 'nothing_to_assess');
  end if;
  return jsonb_build_object('action', 'assess', 'business_id', v_b.id, 'as_of', now(), 'reviews', v_reviews,
                            'is_synthetic', v_b.is_synthetic);
end;
$$;

create function public.record_review_assessments(
  p_business_id uuid,
  p_job_id uuid,
  p_lease_token uuid,
  p_assessor_key text,
  p_assessor_version text,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_fields text[] := array[
    'review_id', 'classification', 'secondary_classifications', 'sentiment', 'complaint_category',
    'potential_violation', 'eligibility', 'evidence_availability', 'evidence', 'confidence',
    'required_verification', 'review_age_days', 'reasons'
  ];
  v_item jsonb;
  v_a jsonb;
  v_keys text[];
  v_c public.review_cache%rowtype;
  v_text_len int;
  v_span jsonb;
  v_reason jsonb;
  v_secondary text[];
  v_id uuid;
  v_recorded int := 0;
  v_skipped int := 0;
  v_remaining int;
  v_ind public.business_review_indicators%rowtype;
begin
  if p_assessor_key !~ '^[a-z][a-z0-9_]{1,39}$' or p_assessor_version !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then
    raise exception 'The assessor key or version is not valid.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'Assessments must be an array of at most 200 items.' using errcode = '22023';
  end if;
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found or v_b.status <> 'active' then
    return jsonb_build_object('recorded', 0, 'skipped', jsonb_array_length(p_items), 'remaining', 0);
  end if;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    v_a := v_item -> 'assessment';
    if jsonb_typeof(v_a) <> 'object' or coalesce(v_item ->> 'input_sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception 'Each item needs an assessment and the hash of the input it assessed.' using errcode = '22023';
    end if;
    select array_agg(k order by k) into v_keys from jsonb_object_keys(v_a) k;
    if not (v_keys @> v_fields and v_keys <@ v_fields) then
      raise exception 'An assessment has unknown or missing fields.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_a -> 'secondary_classifications') <> 'array' or jsonb_typeof(v_a -> 'evidence') <> 'array'
       or jsonb_typeof(v_a -> 'reasons') <> 'array' or jsonb_typeof(v_a -> 'potential_violation') <> 'boolean'
       or jsonb_typeof(v_a -> 'review_age_days') <> 'number' then
      raise exception 'An assessment field has the wrong type.' using errcode = '22023';
    end if;
    if private.classification_eligibility(v_a ->> 'classification') is distinct from v_a ->> 'eligibility' then
      raise exception 'An assessment''s eligibility does not follow from its classification.' using errcode = '22023';
    end if;

    select * into v_c from public.review_cache c
    where c.id = private.try_uuid(v_a ->> 'review_id') and c.business_id = v_b.id
    for update;
    -- Skipped: gone, already assessed, edited since the batch was read, or no longer permitted.
    if not found or v_c.current_assessment_id is not null or v_c.content_sha256 <> v_item ->> 'input_sha256'
       or v_c.retain_until <= now() or not ('analysis' = any (v_c.permitted_uses)) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_text_len := coalesce(char_length(v_c.review_text), 0);
    for v_span in select e from jsonb_array_elements(v_a -> 'evidence') e loop
      if jsonb_typeof(v_span) <> 'object'
         or coalesce(v_span ->> 'rule', '') !~ '^[a-z][a-z0-9_.]{1,59}$'
         or coalesce(char_length(v_span ->> 'label'), 0) not between 1 and 120
         or coalesce(v_span ->> 'start', '') !~ '^[0-9]+$' or coalesce(v_span ->> 'end', '') !~ '^[0-9]+$'
         or (v_span ->> 'start')::int >= (v_span ->> 'end')::int
         or (v_span ->> 'end')::int > v_text_len
         or (select count(*) from jsonb_object_keys(v_span)) <> 4 then
        raise exception 'An evidence span is malformed or outside the review text.' using errcode = '22023';
      end if;
    end loop;
    for v_reason in select e from jsonb_array_elements(v_a -> 'reasons') e loop
      if jsonb_typeof(v_reason) <> 'string' or char_length(v_reason #>> '{}') not between 1 and 200 then
        raise exception 'An assessment reason is malformed.' using errcode = '22023';
      end if;
    end loop;
    select coalesce(array_agg(x), '{}'::text[]) into v_secondary
    from jsonb_array_elements_text(v_a -> 'secondary_classifications') x;

    insert into public.review_assessments (
      organisation_id, business_id, review_id, assessor_key, assessor_version, input_sha256, classification,
      secondary_classifications, sentiment, complaint_category, potential_violation, eligibility,
      evidence_availability, evidence, confidence, required_verification, review_age_days, reasons, is_synthetic
    ) values (
      v_b.organisation_id, v_b.id, v_c.id, p_assessor_key, p_assessor_version, v_c.content_sha256,
      v_a ->> 'classification', v_secondary, v_a ->> 'sentiment', v_a ->> 'complaint_category',
      (v_a ->> 'potential_violation')::boolean, v_a ->> 'eligibility', v_a ->> 'evidence_availability',
      v_a -> 'evidence', v_a ->> 'confidence', v_a ->> 'required_verification',
      (v_a ->> 'review_age_days')::numeric::int, v_a -> 'reasons', v_c.is_synthetic
    )
    returning id into v_id;
    update public.review_cache set current_assessment_id = v_id where id = v_c.id;
    v_recorded := v_recorded + 1;
  end loop;

  select count(*) into v_remaining from public.review_cache c
  where c.business_id = v_b.id and c.current_assessment_id is null and c.retain_until > now()
    and 'analysis' = any (c.permitted_uses);
  -- Chain the next batch only after progress, so a stuck batch cannot loop.
  if v_remaining > 0 and v_recorded > 0 then
    perform private.enqueue_review_assessment(v_b.id, 'review.assess:' || p_job_id::text, v_job.correlation_id, v_b.is_synthetic);
  end if;

  perform private.refresh_review_indicators(v_b.id);
  if v_remaining = 0 and v_recorded > 0 then
    select * into v_ind from public.business_review_indicators i where i.business_id = v_b.id;
    perform private.publish_event(
      v_b.organisation_id, 'review.assessment_completed', 'business', v_b.id,
      jsonb_build_object('assessor_key', p_assessor_key, 'assessor_version', p_assessor_version,
                         'assessed', v_ind.assessed_count, 'flagged', v_ind.flagged_count,
                         'confirmed', v_ind.confirmed_count, 'needs_review', v_ind.needs_review_count),
      'review.assessment_completed:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_b.is_synthetic
    );
  end if;
  return jsonb_build_object('recorded', v_recorded, 'skipped', v_skipped, 'remaining', v_remaining);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.request_review_analysis(
  p_business_id uuid, p_provider_key text default null, p_ignore_freshness boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_user uuid;
  v_result jsonb;
begin
  select b.organisation_id into v_org from public.businesses b where b.id = p_business_id;
  if v_org is null then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_org, 'reviews.analyse');
  v_result := private.create_review_retrieval(p_business_id, p_provider_key, 'staff', v_user, p_ignore_freshness);
  if v_result ->> 'outcome' = 'unavailable' then
    raise exception '%', v_result ->> 'message' using errcode = '23514';
  end if;
  if v_result ->> 'outcome' = 'queued' then
    perform private.write_audit(
      v_org, 'user', v_user::text, 'review.analysis_requested', 'business', p_business_id::text, null, null,
      jsonb_build_object('retrieval_id', v_result ->> 'retrieval_id', 'provider_key', p_provider_key,
                         'ignore_freshness', coalesce(p_ignore_freshness, false)),
      null, 'reviews'
    );
  end if;
  return v_result;
end;
$$;

create function public.request_review_analysis_bulk(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'reviews.analyse');
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_only_new boolean;
  v_min int;
  v_business uuid;
  v_result jsonb;
  v_counts jsonb := jsonb_build_object('queued', 0, 'already_running', 0, 'fresh', 0, 'unavailable', 0);
  v_considered int := 0;
begin
  begin
    v_only_new := coalesce((v_filters ->> 'only_unanalysed')::boolean, true);
    v_min := coalesce((v_filters ->> 'min_reviews')::int, 1);
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Unknown analysis filter.' using errcode = '22023';
  end;
  if (v_state is not null and not exists (select 1 from public.au_states s where s.code = v_state))
     or (v_industry is not null and not exists (select 1 from public.industries i where i.key = v_industry))
     or v_min < 0 then
    raise exception 'Unknown analysis filter.' using errcode = '22023';
  end if;
  for v_business in
    select b.id from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active'
      and (v_state is null or b.state = v_state)
      and (v_industry is null or b.industry_key = v_industry)
      and exists (select 1 from public.business_identifiers i where i.business_id = b.id and i.kind = 'provider_id')
      and (not v_only_new or not exists (select 1 from public.review_retrievals r where r.business_id = b.id))
      and (v_min = 0 or exists (select 1 from public.external_business_snapshots x
                                where x.business_id = b.id and x.retain_until > now() and x.review_count >= v_min))
    order by b.created_at desc, b.id
    limit v_limit
  loop
    v_result := private.create_review_retrieval(v_business, null, 'bulk', v_user, false);
    v_counts := jsonb_set(v_counts, array[v_result ->> 'outcome'], to_jsonb((v_counts ->> (v_result ->> 'outcome'))::int + 1));
    v_considered := v_considered + 1;
  end loop;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'review.analysis_requested_bulk', 'organisation', p_organisation_id::text,
    null, null, jsonb_build_object('filters', v_filters, 'limit', v_limit, 'considered', v_considered) || v_counts,
    null, 'reviews'
  );
  return v_counts || jsonb_build_object('considered', v_considered);
end;
$$;

create function public.verify_review_assessment(
  p_assessment_id uuid, p_decision text, p_classification text default null, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_a public.review_assessments%rowtype;
  v_user uuid;
  v_current uuid;
  v_note text := nullif(trim(p_note), '');
  v_class text;
  v_status text;
  v_previous text;
begin
  select * into v_a from public.review_assessments a where a.id = p_assessment_id for update;
  if not found then
    raise exception 'Assessment not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_a.organisation_id, 'reviews.verify');
  select c.current_assessment_id into v_current from public.review_cache c where c.id = v_a.review_id;
  if v_current is distinct from v_a.id then
    raise exception 'This assessment has been replaced by a newer one. Reload the review and verify that instead.'
      using errcode = '23514';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'The note must be 1000 characters or fewer.' using errcode = '22023';
  end if;
  v_previous := coalesce(v_a.verified_classification, v_a.classification);

  if p_decision = 'confirm' then
    if v_a.verification_status <> 'unverified' then
      raise exception 'This assessment was already verified. Correct it instead if it is wrong.' using errcode = '23514';
    end if;
    v_class := v_a.classification;
    v_status := 'confirmed';
  elsif p_decision = 'correct' then
    if p_classification is null or not (p_classification = any (private.review_classifications())) then
      raise exception 'Choose the correct classification.' using errcode = '22023';
    end if;
    if v_note is null or char_length(v_note) < 10 then
      raise exception 'Explain the correction in at least 10 characters.' using errcode = '22023';
    end if;
    if p_classification = v_previous then
      raise exception 'That is already the classification. Confirm it instead.' using errcode = '22023';
    end if;
    v_class := p_classification;
    v_status := 'corrected';
  else
    raise exception 'Unknown decision "%".', p_decision using errcode = '22023';
  end if;

  update public.review_assessments set
    verification_status = v_status,
    verified_classification = v_class,
    verified_eligibility = private.classification_eligibility(v_class),
    verified_by = v_user,
    verified_at = now(),
    verification_note = v_note
  where id = v_a.id;

  perform private.refresh_review_indicators(v_a.business_id);
  perform private.write_audit(
    v_a.organisation_id, 'user', v_user::text, 'review.assessment_verified', 'review_assessment', v_a.id::text,
    v_note,
    jsonb_build_object('verification_status', v_a.verification_status, 'classification', v_previous),
    jsonb_build_object('verification_status', v_status, 'classification', v_class,
                       'eligibility', private.classification_eligibility(v_class)),
    null, 'reviews'
  );
  perform private.publish_event(
    v_a.organisation_id, 'review.assessment_verified', 'review_assessment', v_a.id,
    jsonb_build_object('business_id', v_a.business_id, 'decision', p_decision, 'classification', v_class,
                       'eligibility', private.classification_eligibility(v_class),
                       'previous_classification', v_previous),
    'review.assessment_verified:' || v_a.id::text || ':' || v_status || ':' || v_class,
    'user', v_user::text, 'reviews', null, null, null, null, v_a.is_synthetic
  );
  return jsonb_build_object('assessment_id', v_a.id, 'verification_status', v_status, 'classification', v_class,
                            'eligibility', private.classification_eligibility(v_class));
end;
$$;

create function private.assessment_json(p_a public.review_assessments)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_a.id is null then null else jsonb_build_object(
    'id', p_a.id, 'classification', p_a.classification,
    'secondary_classifications', to_jsonb(p_a.secondary_classifications), 'sentiment', p_a.sentiment,
    'complaint_category', p_a.complaint_category, 'potential_violation', p_a.potential_violation,
    'eligibility', p_a.eligibility, 'evidence_availability', p_a.evidence_availability, 'evidence', p_a.evidence,
    'confidence', p_a.confidence, 'required_verification', p_a.required_verification,
    'review_age_days', p_a.review_age_days, 'reasons', p_a.reasons, 'assessor_key', p_a.assessor_key,
    'assessor_version', p_a.assessor_version, 'assessed_at', p_a.assessed_at,
    'verification_status', p_a.verification_status, 'verified_classification', p_a.verified_classification,
    'verified_eligibility', p_a.verified_eligibility, 'verified_by', p_a.verified_by, 'verified_at', p_a.verified_at,
    'verification_note', p_a.verification_note,
    'effective_classification', coalesce(p_a.verified_classification, p_a.classification),
    'effective_eligibility', coalesce(p_a.verified_eligibility, p_a.eligibility)
  ) end;
$$;

create function public.get_business_review_intelligence(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_b.organisation_id, 'reviews.read');
  return jsonb_build_object(
    'indicators', (select to_jsonb(i) - 'organisation_id' from public.business_review_indicators i
                   where i.business_id = v_b.id),
    'retrievals', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', r.id, 'provider_key', r.provider_key, 'status', r.status, 'trigger', r.trigger,
                     'pages_fetched', r.pages_fetched, 'max_pages', r.max_pages, 'reviews_returned', r.reviews_returned,
                     'reviews_new', r.reviews_new, 'reviews_changed', r.reviews_changed,
                     'reported_review_count', r.reported_review_count, 'completeness', r.completeness,
                     'waiting_reason', r.waiting_reason, 'error', r.error, 'cost_micros', r.cost_micros,
                     'is_synthetic', r.is_synthetic, 'created_at', r.created_at, 'finished_at', r.finished_at
                   ) order by r.created_at desc), '[]'::jsonb)
                   from (select * from public.review_retrievals r where r.business_id = v_b.id
                         order by r.created_at desc limit 5) r),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', c.id, 'provider_key', c.provider_key, 'rating', c.rating, 'text', c.review_text,
                  'author_label', c.author_label, 'published_at', c.published_at,
                  'last_observation', c.last_observation, 'last_observed_at', c.last_observed_at,
                  'content_changed_at', c.content_changed_at, 'retain_until', c.retain_until,
                  'is_synthetic', c.is_synthetic, 'assessment', private.assessment_json(a)
                ) order by c.published_at desc, c.id), '[]'::jsonb)
                from (select * from public.review_cache c where c.business_id = v_b.id and c.retain_until > now()
                      order by c.published_at desc, c.id limit 100) c
                left join public.review_assessments a on a.id = c.current_assessment_id)
  );
end;
$$;

create function public.list_review_assessments(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_queue text := coalesce(nullif(v_filters ->> 'queue', ''), 'all');
  v_class text := nullif(v_filters ->> 'classification', '');
  v_elig text := nullif(v_filters ->> 'eligibility', '');
  v_verif text := coalesce(nullif(v_filters ->> 'verification', ''), 'all');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_business uuid := private.try_uuid(nullif(v_filters ->> 'business_id', ''));
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_rows jsonb;
begin
  perform private.require_permission(p_organisation_id, 'reviews.read');
  if v_queue not in ('all', 'verification')
     or v_verif not in ('all', 'unverified', 'confirmed', 'corrected')
     or v_synthetic not in ('all', 'synthetic', 'real')
     or (v_class is not null and not (v_class = any (private.review_classifications())))
     or (v_elig is not null and v_elig not in ('potentially_eligible', 'needs_review', 'not_eligible')) then
    raise exception 'Unknown assessment filter.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_at := (v_filters #>> '{cursor,assessed_at}')::timestamptz;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown assessment filter.' using errcode = '22023';
    end;
    if v_cursor_at is null or v_cursor_id is null then
      raise exception 'Unknown assessment filter.' using errcode = '22023';
    end if;
  end if;

  select coalesce(jsonb_agg(r order by (r ->> 'assessed_at')::timestamptz desc, r ->> 'id' desc), '[]'::jsonb)
  into v_rows
  from (
    select private.assessment_json(a) || jsonb_build_object(
      'review_id', c.id, 'rating', c.rating, 'text', c.review_text, 'published_at', c.published_at,
      'author_label', c.author_label, 'provider_key', c.provider_key, 'is_synthetic', a.is_synthetic,
      'business', private.business_summary(c.business_id)
    ) as r
    from public.review_assessments a
    join public.review_cache c on c.current_assessment_id = a.id
    where a.organisation_id = p_organisation_id and c.retain_until > now()
      -- The verification queue: flags awaiting a person, most actionable first.
      and (v_queue = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
      and (v_class is null or coalesce(a.verified_classification, a.classification) = v_class)
      and (v_elig is null or coalesce(a.verified_eligibility, a.eligibility) = v_elig)
      and (v_verif = 'all' or a.verification_status = v_verif)
      and (v_synthetic = 'all' or a.is_synthetic = (v_synthetic = 'synthetic'))
      and (v_business is null or a.business_id = v_business)
      and (v_cursor_at is null or (a.assessed_at, a.id) < (v_cursor_at, v_cursor_id))
    order by a.assessed_at desc, a.id desc
    limit v_limit + 1
  ) page;

  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality as t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then
                     jsonb_build_object('assessed_at', v_rows -> (v_limit - 1) ->> 'assessed_at',
                                        'id', v_rows -> (v_limit - 1) ->> 'id') end
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Retention, maintenance and schedule
-- -----------------------------------------------------------------------------
create or replace function private.run_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_outbox int;
  v_runs int;
  v_locks int;
  v_stale int;
  v_snapshots int;
  v_requests int;
  v_reviews int;
  v_affected uuid[] := '{}'::uuid[];
  v_ids uuid[];
  v_business uuid;
  v_queue text;
begin
  delete from public.outbox_events
  where id in (
    select o.id from public.outbox_events o
    where o.status = 'dispatched' and o.dispatched_at < now() - interval '7 days'
    limit 50000
  );
  get diagnostics v_outbox = row_count;

  update public.worker_runs
  set status = 'failed', finished_at = now(), error = 'Worker run never reported completion.'
  where status = 'running' and started_at < now() - interval '15 minutes';
  get diagnostics v_stale = row_count;

  delete from public.worker_runs where started_at < now() - interval '30 days';
  get diagnostics v_runs = row_count;

  delete from public.job_locks where expires_at < now() - interval '1 day';
  get diagnostics v_locks = row_count;

  -- Provider data is kept only as long as its licence allows.
  with d as (
    delete from public.external_business_snapshots
    where id in (select s.id from public.external_business_snapshots s where s.retain_until < now() limit 50000)
    returning business_id
  )
  select count(*), coalesce(array_agg(distinct business_id), '{}') into v_snapshots, v_ids from d;
  v_affected := v_affected || v_ids;

  -- Reviews too: their assessments and observations go with them.
  with d as (
    delete from public.review_cache
    where id in (select c.id from public.review_cache c where c.retain_until < now() limit 50000)
    returning business_id
  )
  select count(*), coalesce(array_agg(distinct business_id), '{}') into v_reviews, v_ids from d;
  v_affected := v_affected || v_ids;

  for v_business in select distinct x from unnest(v_affected) x limit 5000 loop
    perform private.refresh_review_indicators(v_business);
  end loop;

  -- Usage log: 180 days (costs stay in cost_events).
  delete from public.provider_requests
  where id in (
    select r.id from public.provider_requests r
    where r.requested_at < now() - interval '180 days' and r.status <> 'pending'
    limit 50000
  );
  get diagnostics v_requests = row_count;

  foreach v_queue in array array['jobs_critical', 'jobs_default', 'jobs_bulk'] loop
    if to_regclass('pgmq.a_' || v_queue) is not null then
      execute format('delete from pgmq.%I where archived_at < now() - interval ''30 days''', 'a_' || v_queue);
    end if;
  end loop;

  if to_regclass('cron.job_run_details') is not null then
    execute 'delete from cron.job_run_details where end_time < now() - interval ''7 days''';
  end if;

  return jsonb_build_object(
    'outbox_deleted', v_outbox, 'worker_runs_deleted', v_runs,
    'stale_worker_runs_failed', v_stale, 'locks_deleted', v_locks,
    'snapshots_expired', v_snapshots, 'reviews_expired', v_reviews, 'provider_requests_deleted', v_requests
  );
end;
$$;

select cron.schedule('riq-review-scheduler', '* * * * *', 'select private.schedule_review_analysis()');

-- -----------------------------------------------------------------------------
-- 9. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.review_retrievals enable row level security;
alter table public.review_cache enable row level security;
alter table public.review_observations enable row level security;
alter table public.review_assessments enable row level security;
alter table public.business_review_indicators enable row level security;

create policy review_retrievals_read on public.review_retrievals
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('reviews.read')));
create policy review_cache_read on public.review_cache
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('reviews.read')));
create policy review_observations_read on public.review_observations
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('reviews.read')));
create policy review_assessments_read on public.review_assessments
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('reviews.read')));
create policy business_review_indicators_read on public.business_review_indicators
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('reviews.read')));

grant select on public.review_retrievals, public.review_cache, public.review_observations,
  public.review_assessments, public.business_review_indicators to authenticated;
grant all on public.review_retrievals, public.review_cache, public.review_observations,
  public.review_assessments, public.business_review_indicators to service_role;

revoke execute on function
  public.review_fetch_begin(uuid, int, uuid, uuid),
  public.review_fetch_record(uuid, int, uuid, uuid, bigint, text, int, jsonb, text, text, boolean),
  public.review_fetch_fail(uuid, uuid, uuid, text),
  public.review_assessment_batch(uuid, uuid, uuid, int),
  public.record_review_assessments(uuid, uuid, uuid, text, text, jsonb),
  public.request_review_analysis(uuid, text, boolean),
  public.request_review_analysis_bulk(uuid, jsonb, int),
  public.verify_review_assessment(uuid, text, text, text),
  public.get_business_review_intelligence(uuid),
  public.list_review_assessments(uuid, jsonb, int)
from public, anon;

grant execute on function
  public.request_review_analysis(uuid, text, boolean),
  public.request_review_analysis_bulk(uuid, jsonb, int),
  public.verify_review_assessment(uuid, text, text, text),
  public.get_business_review_intelligence(uuid),
  public.list_review_assessments(uuid, jsonb, int)
to authenticated;

revoke execute on function
  public.review_fetch_begin(uuid, int, uuid, uuid),
  public.review_fetch_record(uuid, int, uuid, uuid, bigint, text, int, jsonb, text, text, boolean),
  public.review_fetch_fail(uuid, uuid, uuid, text),
  public.review_assessment_batch(uuid, uuid, uuid, int),
  public.record_review_assessments(uuid, uuid, uuid, text, text, jsonb)
from authenticated;

grant execute on function
  public.review_fetch_begin(uuid, int, uuid, uuid),
  public.review_fetch_record(uuid, int, uuid, uuid, bigint, text, int, jsonb, text, text, boolean),
  public.review_fetch_fail(uuid, uuid, uuid, text),
  public.review_assessment_batch(uuid, uuid, uuid, int),
  public.record_review_assessments(uuid, uuid, uuid, text, text, jsonb)
to service_role;
