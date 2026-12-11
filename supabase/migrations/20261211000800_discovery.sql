-- =============================================================================
-- Phase 2 (3 of 3): the discovery engine.
--
-- A campaign targets states x industries (each pair is a segment) plus
-- optional location, keyword, rating and review-volume criteria. A run walks
-- its segments one provider page per job, so no request ever does unbounded
-- work:
--
--   start_discovery_run / scheduler -> discovery_runs + segments
--     -> job discovery.fetch_page {run_id, page_seq}
--        -> discovery_begin_page   (run budget, guarded provider call, failover)
--        -> provider adapter       (mock in simulation)
--        -> discovery_record_page  (dedup ingest, checkpoint, next page job)
--
-- Checkpoints: each segment stores the provider's next-page token. An
-- incremental campaign's next run continues segments that stopped at the page
-- limit and ends a segment early after two pages with nothing new.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Criteria
-- -----------------------------------------------------------------------------
create function private.validate_discovery_criteria(p_criteria jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb := coalesce(p_criteria, '{}'::jsonb);
  v_unknown text;
  v_states text[];
  v_industries text[];
  v_postcodes text[];
  v_categories text[];
  v_city text;
  v_suburb text;
  v_keyword text;
  v_geo jsonb;
  v_lat numeric;
  v_lng numeric;
  v_radius numeric;
  v_min_rating numeric;
  v_max_rating numeric;
  v_min_reviews bigint;
  v_max_reviews bigint;
  v_bad text;
begin
  if jsonb_typeof(v) <> 'object' then
    raise exception 'Discovery criteria must be an object.' using errcode = '22023';
  end if;
  select k into v_unknown from jsonb_object_keys(v) k
  where k not in ('country', 'states', 'industry_keys', 'city', 'suburb', 'postcodes', 'categories', 'keyword',
                  'geo', 'min_rating', 'max_rating', 'min_reviews', 'max_reviews')
  limit 1;
  if v_unknown is not null then
    raise exception 'Unknown discovery criterion "%".', v_unknown using errcode = '22023';
  end if;
  if coalesce(v ->> 'country', 'AU') <> 'AU' then
    raise exception 'Discovery covers Australia only.' using errcode = '22023';
  end if;

  v_states := array(select upper(x) from unnest(private.cfg_text_array(v, 'states', 'States and territories', 8, 3)) x);
  if cardinality(v_states) = 0 then
    raise exception 'Choose at least one state or territory.' using errcode = '22023';
  end if;
  select x into v_bad from unnest(v_states) x where not exists (select 1 from public.au_states s where s.code = x) limit 1;
  if v_bad is not null then
    raise exception 'Unknown state or territory "%".', v_bad using errcode = '22023';
  end if;

  v_industries := private.cfg_text_array(v, 'industry_keys', 'Industries', 20, 40);
  if cardinality(v_industries) = 0 then
    raise exception 'Choose at least one industry.' using errcode = '22023';
  end if;
  select x into v_bad from unnest(v_industries) x where not exists (select 1 from public.industries i where i.key = x) limit 1;
  if v_bad is not null then
    raise exception 'Unknown industry "%".', v_bad using errcode = '22023';
  end if;
  if cardinality(v_states) * cardinality(v_industries) > 60 then
    raise exception 'A campaign can cover at most 60 state and industry segments (this one has %).',
      cardinality(v_states) * cardinality(v_industries) using errcode = '22023';
  end if;

  v_city := private.cfg_text(v, 'city', 'City', 80);
  v_suburb := private.cfg_text(v, 'suburb', 'Suburb', 80);
  if (v_city is not null or v_suburb is not null) and cardinality(v_states) > 1 then
    raise exception 'Choose a single state when targeting a city or suburb.' using errcode = '22023';
  end if;
  v_postcodes := private.cfg_text_array(v, 'postcodes', 'Postcodes', 50, 4);
  select x into v_bad from unnest(v_postcodes) x where x !~ '^[0-9]{4}$' limit 1;
  if v_bad is not null then
    raise exception 'Postcode "%" must be four digits.', v_bad using errcode = '22023';
  end if;
  v_categories := private.cfg_text_array(v, 'categories', 'Categories', 20, 80);
  v_keyword := private.cfg_text(v, 'keyword', 'Keyword', 80);

  if v ? 'geo' and jsonb_typeof(v -> 'geo') <> 'null' then
    v_geo := v -> 'geo';
    if jsonb_typeof(v_geo) <> 'object' then
      raise exception 'Geographic area must have a latitude, longitude and radius.' using errcode = '22023';
    end if;
    v_lat := private.cfg_num(v_geo, 'latitude', 'Latitude', -44, -9, true);
    v_lng := private.cfg_num(v_geo, 'longitude', 'Longitude', 112, 154, true);
    v_radius := private.cfg_num(v_geo, 'radius_km', 'Radius', 1, 500, true);
  end if;

  v_min_rating := private.cfg_num(v, 'min_rating', 'Minimum rating', 1, 5);
  v_max_rating := private.cfg_num(v, 'max_rating', 'Maximum rating', 1, 5);
  if v_min_rating > v_max_rating then
    raise exception 'The minimum rating cannot be above the maximum.' using errcode = '22023';
  end if;
  if v ? 'min_reviews' and jsonb_typeof(v -> 'min_reviews') <> 'null' then
    v_min_reviews := private.cfg_int(v, 'min_reviews', 'Minimum reviews', 0, 1000000);
  end if;
  if v ? 'max_reviews' and jsonb_typeof(v -> 'max_reviews') <> 'null' then
    v_max_reviews := private.cfg_int(v, 'max_reviews', 'Maximum reviews', 0, 1000000);
  end if;
  if v_min_reviews > v_max_reviews then
    raise exception 'The minimum review count cannot be above the maximum.' using errcode = '22023';
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'country', 'AU',
    'states', to_jsonb(v_states),
    'industry_keys', to_jsonb(v_industries),
    'city', v_city,
    'suburb', v_suburb,
    'postcodes', case when cardinality(v_postcodes) > 0 then to_jsonb(v_postcodes) end,
    'categories', case when cardinality(v_categories) > 0 then to_jsonb(v_categories) end,
    'keyword', v_keyword,
    'geo', case when v_geo is not null then jsonb_build_object('latitude', v_lat, 'longitude', v_lng, 'radius_km', v_radius) end,
    'min_rating', v_min_rating,
    'max_rating', v_max_rating,
    'min_reviews', v_min_reviews,
    'max_reviews', v_max_reviews
  ));
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Tables
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'discovery_campaign',
  'Lifecycle of a discovery campaign. Only active campaigns run.',
  array['draft'],
  array['archived'],
  array[
    ['draft', 'active'], ['draft', 'archived'],
    ['active', 'paused'], ['active', 'archived'],
    ['paused', 'active'], ['paused', 'archived']
  ]
);

create table public.discovery_campaigns (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 120),
  description text check (description is null or char_length(description) <= 1000),
  status text not null default 'draft',
  provider_config_id uuid not null references public.provider_configs (id),
  fallback_provider_config_id uuid references public.provider_configs (id),
  criteria jsonb not null check (jsonb_typeof(criteria) = 'object'),
  states text[] not null check (cardinality(states) between 1 and 8),
  industry_keys text[] not null check (cardinality(industry_keys) between 1 and 20),
  schedule_mode text not null default 'on_demand' check (schedule_mode in ('on_demand', 'scheduled', 'continuous')),
  schedule_interval_minutes int check (schedule_interval_minutes is null or schedule_interval_minutes between 15 and 43200),
  next_run_at timestamptz,
  page_size int not null default 20 check (page_size between 1 and 50),
  max_pages_per_segment int not null default 5 check (max_pages_per_segment between 1 and 100),
  run_budget_micros bigint not null check (run_budget_micros between 1 and 1000000000000),
  incremental boolean not null default true,
  is_synthetic boolean not null default false,
  last_run_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  updated_by uuid references public.profiles (id) on delete set null,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name),
  check (fallback_provider_config_id is distinct from provider_config_id),
  check ((schedule_mode = 'on_demand') = (schedule_interval_minutes is null)),
  check (schedule_mode <> 'scheduled' or schedule_interval_minutes >= 60)
);

create index discovery_campaigns_org_idx on public.discovery_campaigns (organisation_id, created_at desc);
create index discovery_campaigns_due_idx on public.discovery_campaigns (next_run_at)
  where status = 'active' and schedule_mode <> 'on_demand';

create trigger discovery_campaigns_state_machine
  before insert or update of status on public.discovery_campaigns
  for each row execute function private.enforce_state_machine('discovery_campaign');

create trigger discovery_campaigns_set_updated_at
  before update on public.discovery_campaigns
  for each row execute function private.set_updated_at();

select private.define_state_machine(
  'discovery_run',
  'One execution of a discovery campaign, processed one provider page per job. A failed run can be resumed from its checkpoint.',
  array['queued'],
  array['completed', 'cancelled'],
  array[
    ['queued', 'running'], ['queued', 'paused'], ['queued', 'failed'], ['queued', 'cancelled'],
    ['running', 'paused'], ['running', 'completed'], ['running', 'failed'], ['running', 'cancelled'],
    ['paused', 'running'], ['paused', 'cancelled'],
    ['failed', 'running'], ['failed', 'cancelled']
  ]
);

create table public.discovery_runs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  campaign_id uuid not null references public.discovery_campaigns (id) on delete cascade,
  run_number int not null check (run_number >= 1),
  status text not null default 'queued',
  trigger text not null check (trigger in ('on_demand', 'scheduled', 'continuous')),
  provider_config_id uuid not null references public.provider_configs (id),
  fallback_provider_config_id uuid references public.provider_configs (id),
  criteria jsonb not null,
  page_size int not null,
  max_pages_per_segment int not null,
  incremental boolean not null,
  budget_micros bigint not null check (budget_micros > 0),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  segments_total int not null check (segments_total >= 1),
  segments_completed int not null default 0,
  pages_fetched int not null default 0,
  businesses_seen int not null default 0,
  businesses_new int not null default 0,
  businesses_matched int not null default 0,
  businesses_filtered int not null default 0,
  candidates_created int not null default 0,
  failover_count int not null default 0,
  resume_count int not null default 0,
  current_job_id uuid references public.background_jobs (id) on delete set null,
  waiting_reason text check (waiting_reason is null or char_length(waiting_reason) <= 300),
  pause_reason text check (pause_reason is null or char_length(pause_reason) <= 500),
  failure_reason text check (failure_reason is null or char_length(failure_reason) <= 500),
  requested_by uuid references public.profiles (id) on delete set null,
  correlation_id uuid not null default gen_random_uuid(),
  is_synthetic boolean not null default false,
  queued_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  state_entered_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, run_number)
);

-- At most one unfinished run per campaign.
create unique index discovery_runs_active_idx on public.discovery_runs (campaign_id)
  where status in ('queued', 'running', 'paused');
create index discovery_runs_org_idx on public.discovery_runs (organisation_id, queued_at desc);
create index discovery_runs_unfinished_idx on public.discovery_runs (status) where status in ('queued', 'running');

create trigger discovery_runs_state_machine
  before insert or update of status on public.discovery_runs
  for each row execute function private.enforce_state_machine('discovery_run');

create trigger discovery_runs_set_updated_at
  before update on public.discovery_runs
  for each row execute function private.set_updated_at();

create table public.discovery_run_segments (
  run_id uuid not null references public.discovery_runs (id) on delete cascade,
  segment_index int not null check (segment_index >= 0),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  state text not null references public.au_states (code),
  industry_key text not null references public.industries (key),
  status text not null default 'pending' check (status in ('pending', 'running', 'completed')),
  provider_config_id uuid references public.provider_configs (id),
  -- Pagination checkpoint: the provider's opaque next-page token.
  page_token text check (page_token is null or char_length(page_token) <= 2000),
  resumed_from_checkpoint boolean not null default false,
  pages_fetched int not null default 0,
  consecutive_empty_pages int not null default 0,
  businesses_new int not null default 0,
  businesses_matched int not null default 0,
  businesses_filtered int not null default 0,
  stop_reason text check (stop_reason is null or stop_reason in ('exhausted', 'max_pages', 'no_new_results')),
  completed_at timestamptz,
  primary key (run_id, segment_index)
);

create table public.discovery_pages (
  run_id uuid not null references public.discovery_runs (id) on delete cascade,
  page_seq int not null check (page_seq >= 1),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  segment_index int not null,
  provider_key text not null,
  provider_request_id bigint references public.provider_requests (id) on delete set null,
  items_returned int not null,
  businesses_new int not null,
  businesses_matched int not null,
  businesses_filtered int not null,
  candidates_created int not null,
  completeness text,
  has_next_page boolean not null,
  cost_micros bigint not null default 0,
  recorded_at timestamptz not null default now(),
  primary key (run_id, page_seq)
);

create table public.discovery_coverage (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  state text not null references public.au_states (code),
  industry_key text not null references public.industries (key),
  sweeps int not null default 0,
  last_swept_at timestamptz,
  last_run_id uuid references public.discovery_runs (id) on delete set null,
  last_stop_reason text,
  businesses_new_total int not null default 0,
  primary key (organisation_id, state, industry_key)
);

alter table public.provider_requests
  add constraint provider_requests_discovery_run_fk foreign key (discovery_run_id)
  references public.discovery_runs (id) on delete set null;
alter table public.businesses
  add constraint businesses_first_discovered_run_fk foreign key (first_discovered_run_id)
  references public.discovery_runs (id) on delete set null;
alter table public.business_match_candidates
  add constraint business_match_candidates_run_fk foreign key (discovery_run_id)
  references public.discovery_runs (id) on delete set null;
-- A run's spend: what its finished provider calls cost, plus the estimate for
-- calls still in flight (so the budget check never overshoots).
create function private.discovery_run_spend(p_run_id uuid, out spent bigint, out committed bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(r.cost_micros) filter (where r.status <> 'pending'), 0)::bigint,
         coalesce(sum(case when r.status = 'pending' then r.estimated_cost_micros else r.cost_micros end), 0)::bigint
  from public.provider_requests r
  where r.discovery_run_id = p_run_id;
$$;

-- -----------------------------------------------------------------------------
-- 3. Events and the page handler
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description) values
  ('discovery.campaign_changed', 1, 'discovery_campaign', 'A discovery campaign was created, changed, activated, paused or archived.'),
  ('discovery.run_started', 1, 'discovery_run', 'A discovery run was queued.'),
  ('discovery.run_paused', 1, 'discovery_run', 'A discovery run paused (by staff or because its budget ran out).'),
  ('discovery.run_resumed', 1, 'discovery_run', 'A paused or failed discovery run resumed from its checkpoint.'),
  ('discovery.run_finished', 1, 'discovery_run', 'A discovery run completed, failed or was cancelled.'),
  ('discovery.provider_failover', 1, 'discovery_run', 'A discovery run switched to its fallback provider because the primary was failing.');

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'discovery.fetch_page',
  'Fetches one page of discovery results from a data provider, deduplicates and records it, then queues the next page.',
  'business', 'jobs_default', 5, 15, 900, 120, '{all_automation,provider_calls}', null
);

-- -----------------------------------------------------------------------------
-- 4. Run internals
-- -----------------------------------------------------------------------------
create function private.enqueue_discovery_page(p_run_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.discovery_runs%rowtype;
  v_job uuid;
  v_seq int;
begin
  select * into v_run from public.discovery_runs r where r.id = p_run_id;
  v_seq := v_run.pages_fetched + 1;
  v_job := private.create_job(
    v_run.organisation_id, 'discovery.fetch_page',
    jsonb_build_object('run_id', v_run.id, 'page_seq', v_seq),
    'discovery:' || v_run.id::text || ':' || v_seq::text || ':r' || v_run.resume_count::text,
    v_run.correlation_id, null, 0, null, v_run.is_synthetic
  );
  update public.discovery_runs set current_job_id = v_job where id = v_run.id;
  return v_job;
end;
$$;

create function private.finish_discovery_run(p_run_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.discovery_runs%rowtype;
  v_campaign public.discovery_campaigns%rowtype;
begin
  update public.discovery_runs
  set status = p_status, finished_at = now(), waiting_reason = null,
      cost_micros = (select s.spent from private.discovery_run_spend(p_run_id) s),
      failure_reason = case when p_status = 'failed' then left(p_reason, 500) else failure_reason end
  where id = p_run_id and status not in ('completed', 'cancelled') and status <> p_status
  returning * into v_run;
  if not found then
    return;
  end if;

  update public.discovery_campaigns c
  set last_run_at = now(),
      next_run_at = case when c.status = 'active' and c.schedule_mode <> 'on_demand'
                         then now() + make_interval(mins => c.schedule_interval_minutes) end
  where c.id = v_run.campaign_id
  returning * into v_campaign;

  perform private.publish_event(
    v_run.organisation_id, 'discovery.run_finished', 'discovery_run', v_run.id,
    jsonb_build_object('status', p_status, 'pages', v_run.pages_fetched, 'businesses_new', v_run.businesses_new,
                       'businesses_matched', v_run.businesses_matched, 'cost_micros', v_run.cost_micros),
    'discovery.run_finished:' || v_run.id::text || ':' || p_status || ':' || v_run.resume_count::text,
    'automation', null, 'discovery', v_run.correlation_id, null, null, null, v_run.is_synthetic
  );
  if p_status = 'failed' then
    perform private.raise_exception_record(
      v_run.organisation_id, 'discovery.run_failed', 'error',
      'Discovery run failed: ' || coalesce(v_campaign.name, 'campaign'), p_reason,
      jsonb_build_object('run_id', v_run.id, 'campaign_id', v_run.campaign_id, 'pages', v_run.pages_fetched),
      'discovery_run', v_run.id, 'discovery_run_failed:' || v_run.id::text, v_run.correlation_id
    );
  end if;
end;
$$;

create function private.pause_discovery_run(p_run_id uuid, p_reason_code text, p_reason text, p_actor uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.discovery_runs%rowtype;
begin
  update public.discovery_runs
  set status = 'paused', pause_reason = left(p_reason, 500), waiting_reason = null
  where id = p_run_id and status in ('queued', 'running')
  returning * into v_run;
  if not found then
    return;
  end if;
  perform private.publish_event(
    v_run.organisation_id, 'discovery.run_paused', 'discovery_run', v_run.id,
    jsonb_build_object('reason', p_reason_code),
    'discovery.run_paused:' || v_run.id::text || ':' || v_run.resume_count::text,
    case when p_actor is null then 'automation' else 'user' end, p_actor::text, 'discovery',
    v_run.correlation_id, null, null, null, v_run.is_synthetic
  );
  if p_reason_code = 'budget_exhausted' then
    perform private.raise_exception_record(
      v_run.organisation_id, 'discovery.budget_exhausted', 'warning',
      'Discovery run paused: its budget is used up', p_reason,
      jsonb_build_object('run_id', v_run.id, 'budget_micros', v_run.budget_micros, 'cost_micros', v_run.cost_micros),
      'discovery_run', v_run.id, 'discovery_budget:' || v_run.id::text, v_run.correlation_id
    );
  end if;
end;
$$;

-- Last completed sweep with the same criteria that covered every segment
-- (none stopped at the page limit), if still within the provider's freshness.
create function private.discovery_fresh_until(p_campaign public.discovery_campaigns)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select r.finished_at + make_interval(secs => pc.freshness_seconds)
  from public.discovery_runs r
  join public.provider_capabilities pc
    on pc.provider_config_id = p_campaign.provider_config_id and pc.capability = 'search_businesses'
  where r.campaign_id = p_campaign.id and r.status = 'completed' and r.criteria = p_campaign.criteria
    and not exists (select 1 from public.discovery_run_segments s where s.run_id = r.id and s.stop_reason = 'max_pages')
    and r.finished_at + make_interval(secs => pc.freshness_seconds) > now()
  order by r.finished_at desc
  limit 1;
$$;

create function private.create_discovery_run(p_campaign_id uuid, p_trigger text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.discovery_campaigns%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_mode text;
  v_synthetic boolean;
  v_prev uuid;
  v_run public.discovery_runs%rowtype;
  v_number int;
begin
  select * into v_c from public.discovery_campaigns c where c.id = p_campaign_id for update;
  if exists (select 1 from public.discovery_runs r
             where r.campaign_id = v_c.id and r.status in ('queued', 'running', 'paused')) then
    raise exception 'A run of this campaign is already in progress.' using errcode = '23505';
  end if;
  select * into v_cfg from public.provider_configs c where c.id = v_c.provider_config_id;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_c.organisation_id;
  -- In simulation every provider resolves to the mock, so the data is synthetic.
  v_synthetic := v_cfg.is_synthetic or v_mode <> 'live';

  select coalesce(max(r.run_number), 0) + 1 into v_number from public.discovery_runs r where r.campaign_id = v_c.id;
  select r.id into v_prev from public.discovery_runs r
  where r.campaign_id = v_c.id and r.status in ('completed', 'failed', 'cancelled')
  order by r.run_number desc limit 1;

  insert into public.discovery_runs (
    organisation_id, campaign_id, run_number, trigger, provider_config_id, fallback_provider_config_id,
    criteria, page_size, max_pages_per_segment, incremental, budget_micros, segments_total,
    requested_by, is_synthetic
  ) values (
    v_c.organisation_id, v_c.id, v_number, p_trigger, v_c.provider_config_id, v_c.fallback_provider_config_id,
    v_c.criteria, v_c.page_size, v_c.max_pages_per_segment, v_c.incremental, v_c.run_budget_micros,
    cardinality(v_c.states) * cardinality(v_c.industry_keys), p_actor, v_synthetic
  )
  returning * into v_run;

  -- Incremental campaigns continue segments that stopped at the page limit.
  insert into public.discovery_run_segments (
    run_id, segment_index, organisation_id, state, industry_key, provider_config_id, page_token, resumed_from_checkpoint
  )
  select v_run.id, (row_number() over (order by s.ord, i.ord))::int - 1, v_c.organisation_id, s.code, i.key,
         case when resume then prev.provider_config_id end,
         case when resume then prev.page_token end,
         coalesce(resume, false)
  from unnest(v_c.states) with ordinality as s(code, ord)
  cross join unnest(v_c.industry_keys) with ordinality as i(key, ord)
  left join public.discovery_run_segments prev
    on prev.run_id = v_prev and prev.state = s.code and prev.industry_key = i.key
  cross join lateral (
    select v_c.incremental and prev.stop_reason = 'max_pages' and prev.page_token is not null
           and prev.provider_config_id = v_c.provider_config_id as resume
  ) x;

  perform private.enqueue_discovery_page(v_run.id);
  update public.discovery_campaigns set last_run_at = now(), next_run_at = null where id = v_c.id;

  perform private.publish_event(
    v_c.organisation_id, 'discovery.run_started', 'discovery_run', v_run.id,
    jsonb_build_object('campaign_id', v_c.id, 'trigger', p_trigger, 'provider_key', v_cfg.key,
                       'segments', v_run.segments_total),
    'discovery.run_started:' || v_run.id::text,
    case when p_actor is null then 'automation' else 'user' end, p_actor::text, 'discovery',
    v_run.correlation_id, null, null, null, v_synthetic
  );
  return v_run.id;
end;
$$;

-- Runs whose page job died for good (dead-lettered outside the handler, for
-- example after repeated lease expiry) are marked failed so they can resume.
create function private.fail_orphaned_discovery_runs()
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
    select run.id, j.last_error from public.discovery_runs run
    join public.background_jobs j on j.id = run.current_job_id
    where run.status in ('queued', 'running') and j.status in ('dead_lettered', 'cancelled')
    limit 100
  loop
    perform private.finish_discovery_run(r.id, 'failed',
      'The page job stopped permanently: ' || coalesce(r.last_error, 'unknown error'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Cron: starts due scheduled and continuous runs, and tidies up.
create function private.schedule_due_discovery_runs()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.discovery_campaigns%rowtype;
  v_count int := 0;
  v_fresh timestamptz;
  v_status text;
begin
  perform private.abandon_stale_provider_requests(null);
  perform private.fail_orphaned_discovery_runs();

  for c in
    select * from public.discovery_campaigns dc
    where dc.status = 'active' and dc.schedule_mode <> 'on_demand' and dc.next_run_at <= now()
    order by dc.next_run_at
    limit 50
    for update skip locked
  loop
    if exists (select 1 from public.discovery_runs r
               where r.campaign_id = c.id and r.status in ('queued', 'running', 'paused')) then
      update public.discovery_campaigns set next_run_at = now() + interval '5 minutes' where id = c.id;
      continue;
    end if;
    select p.status into v_status from public.provider_configs p where p.id = c.provider_config_id;
    if v_status <> 'approved' then
      update public.discovery_campaigns
      set next_run_at = now() + make_interval(mins => c.schedule_interval_minutes) where id = c.id;
      perform private.raise_exception_record(
        c.organisation_id, 'discovery.provider_unavailable', 'warning',
        'Scheduled discovery skipped: ' || c.name,
        'The campaign''s provider is ' || coalesce(v_status, 'missing') || ', not approved.',
        jsonb_build_object('campaign_id', c.id), null, null, 'discovery_provider:' || c.id::text, null
      );
      continue;
    end if;
    v_fresh := private.discovery_fresh_until(c);
    if v_fresh is not null then
      update public.discovery_campaigns set next_run_at = v_fresh where id = c.id;
      continue;
    end if;
    perform private.create_discovery_run(c.id, c.schedule_mode, null);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Worker RPCs (service role only)
-- -----------------------------------------------------------------------------
create function public.discovery_begin_page(p_run_id uuid, p_page_seq int, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.discovery_runs%rowtype;
  v_seg public.discovery_run_segments%rowtype;
  v_provider_id uuid;
  v_estimate bigint;
  v_decision jsonb;
  v_from_key text;
  v_to_key text;
  v_mode text;
  v_spent bigint;
  v_committed bigint;
begin
  select * into v_run from public.discovery_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'run_not_found');
  end if;
  if v_run.status not in ('queued', 'running') then
    return jsonb_build_object('action', 'skip', 'reason', 'run_' || v_run.status);
  end if;
  if p_page_seq <= v_run.pages_fetched then
    return jsonb_build_object('action', 'skip', 'reason', 'already_recorded');
  end if;
  if p_page_seq <> v_run.pages_fetched + 1 then
    return jsonb_build_object('action', 'skip', 'reason', 'out_of_order');
  end if;
  if v_run.status = 'queued' then
    update public.discovery_runs set status = 'running', started_at = coalesce(started_at, now())
    where id = v_run.id returning * into v_run;
  end if;

  select * into v_seg from public.discovery_run_segments s
  where s.run_id = v_run.id and s.status in ('pending', 'running')
  order by s.segment_index limit 1
  for update;
  if not found then
    perform private.finish_discovery_run(v_run.id, 'completed');
    return jsonb_build_object('action', 'skip', 'reason', 'no_segments_left');
  end if;

  v_provider_id := coalesce(v_seg.provider_config_id, v_run.provider_config_id);
  select s.spent, s.committed into v_spent, v_committed from private.discovery_run_spend(v_run.id) s;
  update public.discovery_runs set cost_micros = v_spent where id = v_run.id returning * into v_run;
  for v_try in 1..2 loop
    select round(pc.cost_micros_per_request * c.fx_rate_to_aud)::bigint into v_estimate
    from public.provider_capabilities pc join public.provider_configs c on c.id = pc.provider_config_id
    where pc.provider_config_id = v_provider_id and pc.capability = 'search_businesses';
    if v_committed + coalesce(v_estimate, 0) > v_run.budget_micros then
      perform private.pause_discovery_run(v_run.id, 'budget_exhausted',
        'The run budget is used up. Resume it with extra budget to continue from the checkpoint.');
      return jsonb_build_object('action', 'skip', 'reason', 'run_budget_exhausted');
    end if;

    v_decision := private.provider_call_begin(
      v_run.organisation_id, v_provider_id, 'search_businesses', 'discovery', p_job_id,
      -- Keyed by the lease: unique per claim (a deferred job keeps its attempt number).
      'job:' || p_job_id::text || ':' || p_lease_token::text || ':search:' || v_try::text, v_run.id, null
    );

    -- Failover: only when the primary's circuit is open and an approved
    -- fallback exists. Page tokens are provider-specific, so the segment
    -- restarts on the fallback (deduplication absorbs any overlap).
    exit when v_decision ->> 'reason_code' is distinct from 'circuit_open'
           or v_run.fallback_provider_config_id is null
           or v_provider_id = v_run.fallback_provider_config_id
           or not exists (select 1 from public.provider_configs c
                          where c.id = v_run.fallback_provider_config_id and c.status = 'approved');
    select c.key into v_from_key from public.provider_configs c where c.id = v_provider_id;
    v_provider_id := v_run.fallback_provider_config_id;
    select c.key into v_to_key from public.provider_configs c where c.id = v_provider_id;
    update public.discovery_run_segments set provider_config_id = v_provider_id, page_token = null,
      resumed_from_checkpoint = false
    where run_id = v_run.id and segment_index = v_seg.segment_index
    returning * into v_seg;
    update public.discovery_runs set provider_config_id = v_provider_id, failover_count = failover_count + 1
    where id = v_run.id returning * into v_run;
    perform private.publish_event(
      v_run.organisation_id, 'discovery.provider_failover', 'discovery_run', v_run.id,
      jsonb_build_object('from_provider_key', v_from_key, 'to_provider_key', v_to_key, 'segment_index', v_seg.segment_index),
      'discovery.provider_failover:' || v_run.id::text || ':' || v_run.failover_count::text,
      'automation', null, 'discovery', v_run.correlation_id, null, null, null, v_run.is_synthetic
    );
  end loop;

  if v_decision ->> 'decision' = 'reject' then
    perform private.finish_discovery_run(v_run.id, 'failed', v_decision ->> 'message');
    return jsonb_build_object('action', 'stop', 'reason', v_decision ->> 'reason_code', 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' = 'defer' then
    update public.discovery_runs set waiting_reason = left(v_decision ->> 'message', 300) where id = v_run.id;
    return jsonb_build_object('action', 'defer', 'reason', v_decision ->> 'reason',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int, 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    -- Never end the page chain on an unexpected answer: try again shortly.
    return jsonb_build_object('action', 'defer', 'reason', 'provider_request_conflict', 'delay_seconds', 5,
                              'message', 'The provider request was already used; retrying.');
  end if;

  update public.discovery_run_segments set status = 'running', provider_config_id = v_provider_id
  where run_id = v_run.id and segment_index = v_seg.segment_index;
  update public.discovery_runs set waiting_reason = null where id = v_run.id;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_run.organisation_id;

  return jsonb_build_object(
    'action', 'fetch',
    'run_id', v_run.id,
    'page_seq', p_page_seq,
    'request_id', (v_decision ->> 'request_id')::bigint,
    'segment', jsonb_build_object('index', v_seg.segment_index, 'state', v_seg.state,
                                  'industry_key', v_seg.industry_key, 'page_token', v_seg.page_token),
    'criteria', v_run.criteria,
    'page_size', v_run.page_size,
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', v_run.is_synthetic
  );
end;
$$;

create function public.discovery_record_page(
  p_run_id uuid,
  p_page_seq int,
  p_segment_index int,
  p_job_id uuid,
  p_lease_token uuid,
  p_request_id bigint,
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
  v_run public.discovery_runs%rowtype;
  v_seg public.discovery_run_segments%rowtype;
  v_req public.provider_requests%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_finish jsonb;
  v_item jsonb;
  v_result jsonb;
  v_new int := 0;
  v_matched int := 0;
  v_filtered int := 0;
  v_invalid int := 0;
  v_candidates int := 0;
  v_items int;
  v_has_next boolean := nullif(p_next_page_token, '') is not null;
  v_stop text;
  v_synthetic boolean;
  v_next_seq int;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 100 then
    raise exception 'A page must be a list of at most 100 businesses.' using errcode = '22023';
  end if;
  if p_next_page_token is not null and char_length(p_next_page_token) > 2000 then
    raise exception 'The next-page token is too long.' using errcode = '22023';
  end if;
  select * into v_run from public.discovery_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found then
    raise exception 'Discovery run not found.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.discovery_pages p where p.run_id = p_run_id and p.page_seq = p_page_seq) then
    return jsonb_build_object('duplicate', true, 'run_status', v_run.status);
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.discovery_run_id = p_run_id;
  if not found then
    raise exception 'Provider request % does not belong to this page.', p_request_id using errcode = 'P0002';
  end if;
  select * into v_seg from public.discovery_run_segments s
  where s.run_id = p_run_id and s.segment_index = p_segment_index
  for update;
  if not found or v_seg.status = 'completed' then
    raise exception 'Segment % is not open in this run.', p_segment_index using errcode = '23514';
  end if;

  v_items := jsonb_array_length(p_items);
  v_finish := private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, v_items, p_completeness, null, p_is_synthetic);
  select * into v_cfg from public.provider_configs c where c.id = v_req.provider_config_id;
  v_synthetic := v_run.is_synthetic or coalesce(p_is_synthetic, false);

  for v_item in select e from jsonb_array_elements(p_items) e loop
    v_result := private.ingest_business(v_cfg, v_item, v_run.criteria, v_seg.state, v_seg.industry_key,
                                        v_run.id, v_run.correlation_id, v_synthetic);
    case v_result ->> 'outcome'
      when 'new' then v_new := v_new + 1;
      when 'matched' then v_matched := v_matched + 1;
      when 'filtered' then v_filtered := v_filtered + 1;
      else v_invalid := v_invalid + 1;
    end case;
    if v_result ->> 'candidate_id' is not null then
      v_candidates := v_candidates + 1;
    end if;
  end loop;

  v_seg.pages_fetched := v_seg.pages_fetched + 1;
  v_seg.consecutive_empty_pages := case when v_new = 0 then v_seg.consecutive_empty_pages + 1 else 0 end;
  v_stop := case
    when not v_has_next then 'exhausted'
    when v_seg.pages_fetched >= v_run.max_pages_per_segment then 'max_pages'
    when v_run.incremental and v_seg.consecutive_empty_pages >= 2 then 'no_new_results'
  end;

  update public.discovery_run_segments set
    status = case when v_stop is null then 'running' else 'completed' end,
    provider_config_id = coalesce(provider_config_id, v_cfg.id),
    page_token = case when v_has_next then p_next_page_token end,
    pages_fetched = v_seg.pages_fetched,
    consecutive_empty_pages = v_seg.consecutive_empty_pages,
    businesses_new = businesses_new + v_new,
    businesses_matched = businesses_matched + v_matched,
    businesses_filtered = businesses_filtered + v_filtered,
    stop_reason = v_stop,
    completed_at = case when v_stop is not null then now() end
  where run_id = p_run_id and segment_index = p_segment_index
  returning * into v_seg;

  insert into public.discovery_pages (
    run_id, page_seq, organisation_id, segment_index, provider_key, provider_request_id, items_returned,
    businesses_new, businesses_matched, businesses_filtered, candidates_created, completeness, has_next_page, cost_micros
  ) values (
    p_run_id, p_page_seq, v_run.organisation_id, p_segment_index, v_cfg.key, p_request_id, v_items,
    v_new, v_matched, v_filtered, v_candidates, p_completeness, v_has_next, coalesce((v_finish ->> 'cost_micros')::bigint, 0)
  );

  if v_stop is not null then
    insert into public.discovery_coverage (
      organisation_id, state, industry_key, sweeps, last_swept_at, last_run_id, last_stop_reason, businesses_new_total
    ) values (v_run.organisation_id, v_seg.state, v_seg.industry_key, 1, now(), v_run.id, v_stop, v_seg.businesses_new)
    on conflict (organisation_id, state, industry_key) do update set
      sweeps = public.discovery_coverage.sweeps + 1,
      last_swept_at = excluded.last_swept_at,
      last_run_id = excluded.last_run_id,
      last_stop_reason = excluded.last_stop_reason,
      businesses_new_total = public.discovery_coverage.businesses_new_total + excluded.businesses_new_total;
  end if;

  update public.discovery_runs set
    pages_fetched = pages_fetched + 1,
    segments_completed = segments_completed + case when v_stop is not null then 1 else 0 end,
    businesses_seen = businesses_seen + v_items,
    businesses_new = businesses_new + v_new,
    businesses_matched = businesses_matched + v_matched,
    businesses_filtered = businesses_filtered + v_filtered + v_invalid,
    candidates_created = candidates_created + v_candidates,
    cost_micros = (select s.spent from private.discovery_run_spend(p_run_id) s),
    waiting_reason = null
  where id = p_run_id
  returning * into v_run;

  if not exists (select 1 from public.discovery_run_segments s where s.run_id = p_run_id and s.status <> 'completed') then
    perform private.finish_discovery_run(p_run_id, 'completed');
    select * into v_run from public.discovery_runs r where r.id = p_run_id;
  elsif v_run.status = 'running' then
    perform private.enqueue_discovery_page(p_run_id);
    v_next_seq := v_run.pages_fetched + 1;
  end if;

  return jsonb_build_object(
    'duplicate', false, 'page_seq', p_page_seq, 'items', v_items, 'businesses_new', v_new,
    'businesses_matched', v_matched, 'businesses_filtered', v_filtered + v_invalid, 'candidates_created', v_candidates,
    'segment_stop_reason', v_stop, 'run_status', v_run.status, 'next_page_seq', v_next_seq
  );
end;
$$;

-- Records a failed or unsent provider call (the handler then retries, defers
-- or stops). Successful calls are recorded by discovery_record_page and
-- business_refresh_record.
create function public.finish_provider_request(
  p_request_id bigint,
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_http_status int,
  p_latency_ms int,
  p_error text,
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
  v_result jsonb;
begin
  if p_outcome not in ('rate_limited', 'error', 'timeout', 'auth_failed', 'invalid_response', 'not_sent') then
    raise exception 'finish_provider_request records failures only, not "%".', p_outcome using errcode = '22023';
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_result := private.provider_call_finish(p_request_id, p_outcome, p_http_status, p_latency_ms, 0, null, p_error, p_is_synthetic);
  if v_req.discovery_run_id is not null then
    update public.discovery_runs
    set cost_micros = (select s.spent from private.discovery_run_spend(v_req.discovery_run_id) s),
        waiting_reason = case when status = 'running'
          then left('Last provider call: ' || replace(p_outcome, '_', ' ')
                    || coalesce(' (' || left(p_error, 200) || ')', ''), 300)
          else waiting_reason end
    where id = v_req.discovery_run_id;
  end if;
  return v_result;
end;
$$;

-- Called by the handler before it gives up on a page (permanent error or
-- last attempt), so the run shows as failed and can be resumed later.
create function public.discovery_fail_run(p_run_id uuid, p_job_id uuid, p_lease_token uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
begin
  if exists (select 1 from public.discovery_runs r
             where r.id = p_run_id and r.organisation_id = v_job.organisation_id and r.status in ('queued', 'running')) then
    perform private.finish_discovery_run(p_run_id, 'failed', coalesce(nullif(trim(p_reason), ''), 'The page could not be fetched.'));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.upsert_discovery_campaign(p_organisation_id uuid, p_campaign_id uuid, p_campaign jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'discovery.manage');
  v_existing public.discovery_campaigns%rowtype;
  v_name text;
  v_provider public.provider_configs%rowtype;
  v_fallback public.provider_configs%rowtype;
  v_fallback_id uuid;
  v_criteria jsonb;
  v_mode text;
  v_interval int;
  v_id uuid;
  v_before jsonb;
begin
  if p_campaign is null or jsonb_typeof(p_campaign) <> 'object' then
    raise exception 'Campaign settings are required.' using errcode = '22023';
  end if;
  if p_campaign_id is not null then
    select * into v_existing from public.discovery_campaigns c
    where c.id = p_campaign_id and c.organisation_id = p_organisation_id
    for update;
    if not found then
      raise exception 'Campaign not found.' using errcode = 'P0002';
    end if;
    if v_existing.status = 'archived' then
      raise exception 'An archived campaign cannot be changed.' using errcode = '23514';
    end if;
    v_before := to_jsonb(v_existing);
  end if;

  v_name := private.cfg_text(p_campaign, 'name', 'Name', 120, true);
  if char_length(v_name) < 3 then
    raise exception 'Name must be at least 3 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from public.discovery_campaigns c
             where c.organisation_id = p_organisation_id and c.name = v_name and c.id is distinct from p_campaign_id) then
    raise exception 'A campaign called "%" already exists.', v_name using errcode = '23505';
  end if;

  select * into v_provider from public.provider_configs c
  where c.id = private.try_uuid(p_campaign ->> 'provider_config_id') and c.organisation_id = p_organisation_id;
  if not found or v_provider.status = 'retired' then
    raise exception 'Choose a data provider.' using errcode = '22023';
  end if;
  v_fallback_id := private.try_uuid(p_campaign ->> 'fallback_provider_config_id');
  if v_fallback_id is not null then
    select * into v_fallback from public.provider_configs c
    where c.id = v_fallback_id and c.organisation_id = p_organisation_id;
    if not found or v_fallback.status = 'retired' then
      raise exception 'The fallback provider is not available.' using errcode = '22023';
    end if;
    if v_fallback_id = v_provider.id then
      raise exception 'The fallback provider must differ from the primary provider.' using errcode = '22023';
    end if;
  end if;

  v_criteria := private.validate_discovery_criteria(p_campaign -> 'criteria');
  v_mode := coalesce(private.cfg_text(p_campaign, 'schedule_mode', 'Schedule', 20), 'on_demand');
  if v_mode not in ('on_demand', 'scheduled', 'continuous') then
    raise exception 'Schedule must be on demand, scheduled or continuous.' using errcode = '22023';
  end if;
  v_interval := case
    when v_mode = 'scheduled' then private.cfg_int(p_campaign, 'schedule_interval_minutes', 'Schedule interval (minutes)', 60, 43200)
    when v_mode = 'continuous' then private.cfg_int(p_campaign, 'schedule_interval_minutes', 'Pause between sweeps (minutes)', 15, 43200)
  end;

  if p_campaign_id is null then
    insert into public.discovery_campaigns (
      organisation_id, name, description, provider_config_id, fallback_provider_config_id, criteria, states,
      industry_keys, schedule_mode, schedule_interval_minutes, page_size, max_pages_per_segment,
      run_budget_micros, incremental, is_synthetic, created_by, updated_by
    ) values (
      p_organisation_id, v_name, private.cfg_text(p_campaign, 'description', 'Description', 1000),
      v_provider.id, v_fallback_id, v_criteria,
      array(select jsonb_array_elements_text(v_criteria -> 'states')),
      array(select jsonb_array_elements_text(v_criteria -> 'industry_keys')),
      v_mode, v_interval,
      private.cfg_int(p_campaign, 'page_size', 'Results per page', 1, 50, 20),
      private.cfg_int(p_campaign, 'max_pages_per_segment', 'Pages per segment', 1, 100, 5),
      private.cfg_int(p_campaign, 'run_budget_micros', 'Budget per run', 1, 1000000000000),
      private.cfg_bool(p_campaign, 'incremental', 'Incremental', true),
      v_provider.is_synthetic, v_user, v_user
    )
    returning id into v_id;
  else
    update public.discovery_campaigns set
      name = v_name,
      description = private.cfg_text(p_campaign, 'description', 'Description', 1000),
      provider_config_id = v_provider.id,
      fallback_provider_config_id = v_fallback_id,
      criteria = v_criteria,
      states = array(select jsonb_array_elements_text(v_criteria -> 'states')),
      industry_keys = array(select jsonb_array_elements_text(v_criteria -> 'industry_keys')),
      schedule_mode = v_mode,
      schedule_interval_minutes = v_interval,
      next_run_at = case when status = 'active' and v_mode <> 'on_demand' then coalesce(next_run_at, now()) end,
      page_size = private.cfg_int(p_campaign, 'page_size', 'Results per page', 1, 50, 20),
      max_pages_per_segment = private.cfg_int(p_campaign, 'max_pages_per_segment', 'Pages per segment', 1, 100, 5),
      run_budget_micros = private.cfg_int(p_campaign, 'run_budget_micros', 'Budget per run', 1, 1000000000000),
      incremental = private.cfg_bool(p_campaign, 'incremental', 'Incremental', true),
      is_synthetic = v_provider.is_synthetic,
      updated_by = v_user
    where id = p_campaign_id;
    v_id := p_campaign_id;
  end if;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_campaign_id is null then 'discovery_campaign.created' else 'discovery_campaign.updated' end,
    'discovery_campaign', v_id::text, null, v_before,
    (select to_jsonb(c) from public.discovery_campaigns c where c.id = v_id), null, 'discovery'
  );
  perform private.publish_event(
    p_organisation_id, 'discovery.campaign_changed', 'discovery_campaign', v_id,
    jsonb_build_object('change', case when p_campaign_id is null then 'created' else 'updated' end,
                       'status', (select c.status from public.discovery_campaigns c where c.id = v_id)),
    'discovery.campaign_changed:' || v_id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'discovery'
  );
  return v_id;
end;
$$;

create function public.set_discovery_campaign_status(p_campaign_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.discovery_campaigns%rowtype;
  v_user uuid;
  v_run uuid;
  v_change text;
begin
  select * into v_c from public.discovery_campaigns c where c.id = p_campaign_id for update;
  if not found then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'discovery.manage');
  if p_status not in ('active', 'paused', 'archived') then
    raise exception 'Campaign status must be active, paused or archived.' using errcode = '22023';
  end if;
  if p_status = v_c.status then
    return;
  end if;
  if p_status = 'active' and not exists (
    select 1 from public.provider_configs p where p.id = v_c.provider_config_id and p.status = 'approved'
  ) then
    raise exception 'The campaign''s provider must be approved before the campaign can be activated.' using errcode = '23514';
  end if;

  update public.discovery_campaigns
  set status = p_status,
      next_run_at = case when p_status = 'active' and schedule_mode <> 'on_demand' then now() end,
      updated_by = v_user
  where id = v_c.id;

  if p_status = 'archived' then
    select r.id into v_run from public.discovery_runs r
    where r.campaign_id = v_c.id and r.status in ('queued', 'running', 'paused', 'failed');
    if v_run is not null then
      perform private.finish_discovery_run(v_run, 'cancelled');
    end if;
  end if;

  v_change := case p_status when 'active' then 'activated' when 'paused' then 'paused' else 'archived' end;
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'discovery_campaign.' || v_change, 'discovery_campaign', v_c.id::text,
    nullif(trim(p_reason), ''), jsonb_build_object('status', v_c.status), jsonb_build_object('status', p_status),
    null, 'discovery'
  );
  perform private.publish_event(
    v_c.organisation_id, 'discovery.campaign_changed', 'discovery_campaign', v_c.id,
    jsonb_build_object('change', v_change, 'status', p_status),
    'discovery.campaign_changed:' || v_c.id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'discovery'
  );
end;
$$;

create function public.start_discovery_run(p_campaign_id uuid, p_ignore_freshness boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.discovery_campaigns%rowtype;
  v_user uuid;
  v_fresh timestamptz;
  v_run uuid;
begin
  select * into v_c from public.discovery_campaigns c where c.id = p_campaign_id for update;
  if not found then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'discovery.manage');
  if v_c.status <> 'active' then
    raise exception 'Activate the campaign before running it.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.provider_configs p where p.id = v_c.provider_config_id and p.status = 'approved') then
    raise exception 'The campaign''s provider is not approved.' using errcode = '23514';
  end if;
  v_fresh := private.discovery_fresh_until(v_c);
  if v_fresh is not null and not coalesce(p_ignore_freshness, false) then
    raise exception 'The last full sweep is still fresh until % (provider freshness rule). Choose "ignore freshness" to pay for a new sweep now.',
      to_char(v_fresh at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') using errcode = '23514';
  end if;

  v_run := private.create_discovery_run(v_c.id, 'on_demand', v_user);
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'discovery_run.started', 'discovery_run', v_run::text,
    case when v_fresh is not null then 'Started while results were still fresh.' end,
    null, jsonb_build_object('campaign_id', v_c.id, 'budget_micros', v_c.run_budget_micros), null, 'discovery'
  );
  return v_run;
end;
$$;

-- pause | resume | cancel. Resuming may add budget; spending is never raised
-- without a person doing it here.
create function public.control_discovery_run(
  p_run_id uuid, p_action text, p_reason text default null, p_additional_budget_micros bigint default 0
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.discovery_runs%rowtype;
  v_user uuid;
  v_reason text := nullif(trim(p_reason), '');
  v_add bigint := coalesce(p_additional_budget_micros, 0);
begin
  select * into v_run from public.discovery_runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'Discovery run not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_run.organisation_id, 'discovery.manage');
  if v_add < 0 or v_add > 1000000000000 then
    raise exception 'Additional budget must be between 0 and 1,000,000 AUD.' using errcode = '22023';
  end if;

  if p_action = 'pause' then
    if v_run.status not in ('queued', 'running') then
      raise exception 'Only a queued or running run can be paused.' using errcode = '23514';
    end if;
    perform private.pause_discovery_run(v_run.id, 'staff', coalesce(v_reason, 'Paused by staff.'), v_user);
  elsif p_action = 'resume' then
    if v_run.status not in ('paused', 'failed') then
      raise exception 'Only a paused or failed run can be resumed.' using errcode = '23514';
    end if;
    if exists (select 1 from public.discovery_campaigns c where c.id = v_run.campaign_id and c.status = 'archived') then
      raise exception 'The campaign is archived.' using errcode = '23514';
    end if;
    update public.discovery_runs
    set status = 'running', resume_count = resume_count + 1, budget_micros = budget_micros + v_add,
        pause_reason = null, failure_reason = null, finished_at = null, waiting_reason = null
    where id = v_run.id
    returning * into v_run;
    perform private.enqueue_discovery_page(v_run.id);
    perform private.publish_event(
      v_run.organisation_id, 'discovery.run_resumed', 'discovery_run', v_run.id,
      jsonb_build_object('resume_count', v_run.resume_count, 'added_budget_micros', v_add),
      'discovery.run_resumed:' || v_run.id::text || ':' || v_run.resume_count::text,
      'user', v_user::text, 'discovery', v_run.correlation_id, null, null, null, v_run.is_synthetic
    );
  elsif p_action = 'cancel' then
    if v_run.status in ('completed', 'cancelled') then
      raise exception 'This run has already finished.' using errcode = '23514';
    end if;
    if v_reason is null or char_length(v_reason) < 5 then
      raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
    end if;
    perform private.finish_discovery_run(v_run.id, 'cancelled');
  else
    raise exception 'Action must be pause, resume or cancel.' using errcode = '22023';
  end if;

  perform private.write_audit(
    v_run.organisation_id, 'user', v_user::text, 'discovery_run.' || p_action, 'discovery_run', v_run.id::text, v_reason,
    jsonb_build_object('status', v_run.status),
    jsonb_build_object('action', p_action, 'added_budget_micros', v_add), null, 'discovery'
  );
end;
$$;

create function public.get_discovery_coverage(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'discovery.read');
  return jsonb_build_object(
    'cells', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'state', x.state, 'industry_key', x.industry_key, 'businesses', x.businesses,
        'synthetic_businesses', x.synthetic_businesses, 'sweeps', x.sweeps, 'last_swept_at', x.last_swept_at,
        'last_stop_reason', x.last_stop_reason
      ) order by x.state, x.industry_key), '[]'::jsonb)
      from (
        select coalesce(bc.state, cov.state) as state, coalesce(bc.industry_key, cov.industry_key) as industry_key,
               coalesce(bc.real_count, 0) as businesses, coalesce(bc.synthetic_count, 0) as synthetic_businesses,
               coalesce(cov.sweeps, 0) as sweeps, cov.last_swept_at, cov.last_stop_reason
        from (
          select b.state, b.industry_key,
                 count(*) filter (where not b.is_synthetic) as real_count,
                 count(*) filter (where b.is_synthetic) as synthetic_count
          from public.businesses b
          where b.organisation_id = p_organisation_id and b.status = 'active'
            and b.state is not null and b.industry_key is not null
          group by b.state, b.industry_key
        ) bc
        full join (select * from public.discovery_coverage c where c.organisation_id = p_organisation_id) cov
          on cov.state = bc.state and cov.industry_key = bc.industry_key
      ) x
    ),
    'unassigned', (
      select count(*) from public.businesses b
      where b.organisation_id = p_organisation_id and b.status = 'active' and (b.state is null or b.industry_key is null)
    )
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Maintenance and schedule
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
  delete from public.external_business_snapshots
  where id in (
    select s.id from public.external_business_snapshots s where s.retain_until < now() limit 50000
  );
  get diagnostics v_snapshots = row_count;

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
    'snapshots_expired', v_snapshots, 'provider_requests_deleted', v_requests
  );
end;
$$;

select cron.schedule('riq-discovery-scheduler', '* * * * *', 'select private.schedule_due_discovery_runs()');

-- -----------------------------------------------------------------------------
-- 8. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.discovery_campaigns enable row level security;
alter table public.discovery_runs enable row level security;
alter table public.discovery_run_segments enable row level security;
alter table public.discovery_pages enable row level security;
alter table public.discovery_coverage enable row level security;

create policy discovery_campaigns_read on public.discovery_campaigns
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy discovery_runs_read on public.discovery_runs
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy discovery_run_segments_read on public.discovery_run_segments
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy discovery_pages_read on public.discovery_pages
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy discovery_coverage_read on public.discovery_coverage
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));

grant select on public.discovery_campaigns, public.discovery_runs, public.discovery_run_segments,
  public.discovery_pages, public.discovery_coverage to authenticated;
grant all on public.discovery_campaigns, public.discovery_runs, public.discovery_run_segments,
  public.discovery_pages, public.discovery_coverage to service_role;

revoke execute on function
  public.discovery_begin_page(uuid, int, uuid, uuid),
  public.discovery_record_page(uuid, int, int, uuid, uuid, bigint, int, jsonb, text, text, boolean),
  public.finish_provider_request(bigint, uuid, uuid, text, int, int, text, boolean),
  public.discovery_fail_run(uuid, uuid, uuid, text),
  public.upsert_discovery_campaign(uuid, uuid, jsonb),
  public.set_discovery_campaign_status(uuid, text, text),
  public.start_discovery_run(uuid, boolean),
  public.control_discovery_run(uuid, text, text, bigint),
  public.get_discovery_coverage(uuid)
from public, anon;

grant execute on function
  public.upsert_discovery_campaign(uuid, uuid, jsonb),
  public.set_discovery_campaign_status(uuid, text, text),
  public.start_discovery_run(uuid, boolean),
  public.control_discovery_run(uuid, text, text, bigint),
  public.get_discovery_coverage(uuid)
to authenticated;

revoke execute on function
  public.discovery_begin_page(uuid, int, uuid, uuid),
  public.discovery_record_page(uuid, int, int, uuid, uuid, bigint, int, jsonb, text, text, boolean),
  public.finish_provider_request(bigint, uuid, uuid, text, int, int, text, boolean),
  public.discovery_fail_run(uuid, uuid, uuid, text)
from authenticated;

grant execute on function
  public.discovery_begin_page(uuid, int, uuid, uuid),
  public.discovery_record_page(uuid, int, int, uuid, uuid, bigint, int, jsonb, text, text, boolean),
  public.finish_provider_request(bigint, uuid, uuid, text, int, int, text, boolean),
  public.discovery_fail_run(uuid, uuid, uuid, text)
to service_role;
