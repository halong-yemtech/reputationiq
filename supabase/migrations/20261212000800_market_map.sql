-- =============================================================================
-- Market map (Perth data POC, step 4): counts of Google listings only
--
-- How many businesses with reviews could we serve? Counts of listings per
-- area x industry x rating band, from the provider's count_places
-- capability (Google's Places Aggregate API, INSIGHT_COUNT). No names, place
-- IDs, ratings or reviews are stored: one number per cell, kept only as long
-- as the capability's licence allows (retain_until), then purged.
--
-- Runs are serial job chains, one provider call per job. A cell counted
-- within the capability's freshness is skipped at no cost unless "recount"
-- is chosen, so starting again after a cancel or failure carries on.
-- Storage fails closed: a run starts only if count_places permits analysis
-- and may_store with a retention period, and each count re-checks it.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Areas and bands
-- -----------------------------------------------------------------------------
create table public.market_areas (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name text not null check (char_length(name) between 2 and 120),
  state text not null references public.au_states (code),
  latitude numeric(9, 6) not null check (latitude between -90 and 90),
  longitude numeric(9, 6) not null check (longitude between -180 and 180),
  radius_m int not null check (radius_m between 1000 and 50000),
  population_estimate int check (population_estimate is null or population_estimate > 0),
  sort_order int not null default 0
);

insert into public.market_areas (key, name, state, latitude, longitude, radius_m, population_estimate, sort_order) values
  ('perth', 'Perth (within 50 km of the CBD)', 'WA', -31.952300, 115.861300, 50000, 2300000, 1);

-- Band 0 is every rated listing; bands 1-4 partition it (mirrored in src/lib/market/bands.ts).
create function private.market_band_bounds(p_band int, out min_rating numeric, out max_rating numeric)
language sql
immutable
set search_path = ''
as $$
  select b.lo, b.hi from (values
    (0, 1.0, 5.0), (1, 1.0, 2.9), (2, 3.0, 3.9), (3, 4.0, 4.4), (4, 4.5, 5.0)
  ) as b(band, lo, hi)
  where b.band = p_band;
$$;

-- -----------------------------------------------------------------------------
-- 2. Runs, cells and counts
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'market_map_run',
  'A market-map counting run: one provider call per cell.',
  array['queued'],
  array['completed', 'failed', 'cancelled'],
  array[
    ['queued', 'running'], ['queued', 'completed'], ['queued', 'failed'], ['queued', 'cancelled'],
    ['running', 'completed'], ['running', 'failed'], ['running', 'cancelled']
  ]
);

create table public.market_map_runs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  provider_key text not null,
  status text not null default 'queued',
  area_keys text[] not null check (cardinality(area_keys) between 1 and 20),
  industry_keys text[] not null check (cardinality(industry_keys) between 1 and 50),
  recount boolean not null default false,
  cells_total int not null default 0 check (cells_total >= 0),
  cells_done int not null default 0 check (cells_done >= 0),
  cells_fresh int not null default 0 check (cells_fresh >= 0),
  cells_failed int not null default 0 check (cells_failed >= 0),
  budget_micros bigint not null check (budget_micros between 1 and 10000000000),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  seq int not null default 0 check (seq >= 0),
  current_job_id uuid,
  failure_reason text check (failure_reason is null or char_length(failure_reason) <= 500),
  requested_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  correlation_id uuid not null default gen_random_uuid(),
  started_at timestamptz,
  finished_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index market_map_runs_org_idx on public.market_map_runs (organisation_id, created_at desc);
create unique index market_map_runs_one_active_idx on public.market_map_runs (organisation_id)
  where status in ('queued', 'running');

create trigger market_map_runs_state_machine
  before insert or update of status on public.market_map_runs
  for each row execute function private.enforce_state_machine('market_map_run');

create trigger market_map_runs_set_updated_at
  before update on public.market_map_runs
  for each row execute function private.set_updated_at();

create table public.market_map_cells (
  run_id uuid not null references public.market_map_runs (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  area_key text not null references public.market_areas (key),
  industry_key text not null references public.industries (key),
  band smallint not null check (band between 0 and 4),
  status text not null default 'pending' check (status in ('pending', 'done', 'fresh', 'failed')),
  attempts int not null default 0 check (attempts >= 0),
  provider_request_id bigint,
  updated_at timestamptz not null default now(),
  primary key (run_id, area_key, industry_key, band)
);

create index market_map_cells_pending_idx on public.market_map_cells (run_id, area_key, industry_key, band)
  where status = 'pending';

-- Latest count only, per provider: no listing-level data at all.
create table public.market_counts (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_key text not null,
  area_key text not null references public.market_areas (key),
  industry_key text not null references public.industries (key),
  band smallint not null check (band between 0 and 4),
  place_count int not null check (place_count >= 0),
  run_id uuid references public.market_map_runs (id) on delete set null,
  observed_at timestamptz not null,
  retain_until timestamptz not null,
  is_synthetic boolean not null default false,
  primary key (organisation_id, provider_key, area_key, industry_key, band)
);

create index market_counts_retention_idx on public.market_counts (retain_until);

-- Run spend comes from its provider requests, retries included.
alter table public.provider_requests add column market_map_run_id uuid
  references public.market_map_runs (id) on delete set null;
create index provider_requests_market_run_idx on public.provider_requests (market_map_run_id)
  where market_map_run_id is not null;

insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('market_map.run_started', 1, 'market_map_run', 'Staff started a market-map counting run.', true),
  ('market_map.run_finished', 1, 'market_map_run', 'A market-map run completed, failed or was cancelled.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'market.count_cell',
  'Counts the provider''s listings for one market-map cell (area, industry and rating band) and queues the next cell.',
  'business', 'jobs_bulk', 5, 15, 900, 60, '{all_automation,provider_calls}', null
);

-- -----------------------------------------------------------------------------
-- 3. Internals
-- -----------------------------------------------------------------------------
-- Google place types (Places API (New), Table A) for each industry, checked
-- against Google's place-types page on 2026-12-12. The Places Aggregate API
-- includes subtypes automatically. Null where Table A has no type for the
-- industry (builders, cleaners and landscapers): a live count is then refused
-- rather than counting the wrong places. A provider's request parameter
-- types.<industry> overrides this. Documented in docs/DATA_IMPORTS.md §6.
create function private.default_place_types(p_industry_key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_industry_key
    when 'automotive' then 'car_repair,car_dealer,car_wash,tire_shop,auto_parts_store,truck_dealer'
    when 'restaurants' then 'restaurant,meal_takeaway,fast_food_restaurant'
    when 'cafes' then 'cafe,coffee_shop,bakery'
    when 'accommodation' then 'lodging,hotel,motel,bed_and_breakfast,guest_house,hostel,campground,rv_park'
    when 'real_estate' then 'real_estate_agency'
    when 'electrical' then 'electrician'
    when 'plumbing' then 'plumber'
    when 'dental' then 'dentist,dental_clinic'
    when 'medical' then 'doctor,medical_clinic,medical_center'
    when 'allied_health' then 'physiotherapist,chiropractor,foot_care'
    when 'beauty' then 'hair_salon,barber_shop,beauty_salon,nail_salon,hair_care,beautician'
    when 'fitness' then 'gym,fitness_center,yoga_studio'
    when 'legal' then 'lawyer'
    when 'accounting' then 'accounting'
    when 'veterinary' then 'veterinary_care,pet_care'
    when 'retail' then 'store'
    when 'removalists' then 'moving_company,storage,courier_service'
  end;
$$;

-- The place types for an industry: the provider's override when it is a
-- valid list, otherwise the default above (null when there is neither).
create function private.industry_place_types(p_request_params jsonb, p_industry_key text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(p_request_params ->> ('types.' || p_industry_key), '') ~ '^[a-z_]+(,[a-z_]+)*$'
      then p_request_params ->> ('types.' || p_industry_key)
    else private.default_place_types(p_industry_key)
  end;
$$;

-- Google allows a Places Aggregate POI count to be cached for at most 30
-- consecutive days (Service Specific Terms, Places Aggregate API,
-- "Caching"). Counts and anything derived from them are kept no longer than
-- that, whatever retention the capability allows.
create function private.aggregate_retention_days(p_retention_days int)
returns int
language sql
immutable
set search_path = ''
as $$
  select least(p_retention_days, 30);
$$;

create function private.market_map_spend(p_run_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(coalesce(r.cost_micros, r.estimated_cost_micros)), 0)::bigint
  from public.provider_requests r where r.market_map_run_id = p_run_id;
$$;

create function private.finish_market_map_run(p_run_id uuid, p_status text, p_reason text default null, p_actor uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.market_map_runs%rowtype;
begin
  update public.market_map_runs set
    status = p_status, finished_at = now(), failure_reason = left(p_reason, 500), current_job_id = null,
    cost_micros = private.market_map_spend(p_run_id)
  where id = p_run_id and status in ('queued', 'running')
  returning * into v_run;
  if not found then
    return;
  end if;
  perform private.publish_event(
    v_run.organisation_id, 'market_map.run_finished', 'market_map_run', v_run.id,
    jsonb_build_object('status', v_run.status, 'cells_done', v_run.cells_done, 'cells_fresh', v_run.cells_fresh,
                       'cells_failed', v_run.cells_failed, 'cost_micros', v_run.cost_micros, 'reason', v_run.failure_reason),
    'market_map.run_finished:' || v_run.id::text, case when p_actor is null then 'automation' else 'user' end,
    p_actor::text, 'discovery', v_run.correlation_id, null, null, null, v_run.is_synthetic
  );
end;
$$;

create function private.enqueue_market_cell(p_run_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.market_map_runs%rowtype;
  v_job uuid;
begin
  update public.market_map_runs set seq = seq + 1 where id = p_run_id returning * into v_run;
  v_job := private.create_job(
    v_run.organisation_id, 'market.count_cell', jsonb_build_object('run_id', v_run.id, 'seq', v_run.seq),
    'market_map:' || v_run.id::text || ':' || v_run.seq::text, v_run.correlation_id, null, 0, null, v_run.is_synthetic
  );
  update public.market_map_runs set current_job_id = v_job where id = p_run_id;
  return v_job;
end;
$$;

-- Fails runs whose job chain stopped (dead-lettered or cancelled job, or
-- no job for a day). Returns how many it failed.
create function private.fail_orphaned_market_map_runs(p_organisation_id uuid default null)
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
    select run.id, j.last_error from public.market_map_runs run
    left join public.background_jobs j on j.id = run.current_job_id
    where run.status in ('queued', 'running')
      and (p_organisation_id is null or run.organisation_id = p_organisation_id)
      and (j.status in ('dead_lettered', 'cancelled')
           or (j.id is null and run.updated_at < now() - interval '10 minutes')
           or run.updated_at < now() - interval '24 hours')
    limit 100
  loop
    perform private.finish_market_map_run(r.id, 'failed',
      'The counting job stopped: ' || coalesce(r.last_error, 'no job is running'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Staff RPCs (discovery.manage)
-- -----------------------------------------------------------------------------
create function public.start_market_map_run(
  p_organisation_id uuid, p_provider_config_id uuid, p_area_keys text[], p_industry_keys text[],
  p_budget_micros bigint, p_recount boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'discovery.manage');
  v_cfg public.provider_configs%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_areas text[];
  v_industries text[];
  v_run public.market_map_runs%rowtype;
  v_pending int;
  v_missing text[];
begin
  select coalesce(array_agg(distinct a), '{}') into v_areas from unnest(coalesce(p_area_keys, '{}')) a;
  select coalesce(array_agg(distinct i), '{}') into v_industries from unnest(coalesce(p_industry_keys, '{}')) i;
  if cardinality(v_areas) = 0 or cardinality(v_areas) > 20
     or exists (select 1 from unnest(v_areas) a where not exists (select 1 from public.market_areas m where m.key = a)) then
    raise exception 'Choose at least one known area.' using errcode = '22023';
  end if;
  if cardinality(v_industries) = 0
     or exists (select 1 from unnest(v_industries) i where not exists (select 1 from public.industries x where x.key = i)) then
    raise exception 'Choose at least one known industry.' using errcode = '22023';
  end if;
  if p_budget_micros is null or p_budget_micros < 1 or p_budget_micros > 10000000000 then
    raise exception 'Set a budget between A$0.000001 and A$10,000.' using errcode = '22023';
  end if;

  select * into v_cfg from public.provider_configs c
  where c.id = p_provider_config_id and c.organisation_id = p_organisation_id;
  if not found then
    raise exception 'Provider configuration not found.' using errcode = 'P0002';
  end if;
  if v_cfg.status <> 'approved' then
    raise exception 'Provider "%" is %; it must be approved first.', v_cfg.name, v_cfg.status using errcode = '23514';
  end if;
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = 'count_places';
  if not found or not v_cap.is_enabled then
    raise exception 'Provider "%" does not offer place counts (or they are disabled).', v_cfg.name using errcode = '23514';
  end if;
  if not ('analysis' = any (v_cap.permitted_uses)) or not v_cap.may_store or v_cap.retention_days is null then
    raise exception 'The licence configured for "%" must permit analysis and storing counts for a set period before a market map can run.',
      v_cfg.name using errcode = '23514';
  end if;
  if v_cfg.kind = 'http' then
    select coalesce(array_agg(i order by i), '{}') into v_missing from unnest(v_industries) i
    where private.industry_place_types(v_cap.request_params, i) is null;
    if cardinality(v_missing) > 0 then
      raise exception 'Google has no place type for: %. Leave them out, or set request parameter types.<industry>.',
        array_to_string(v_missing, ', ') using errcode = '23514';
    end if;
  end if;

  perform private.fail_orphaned_market_map_runs(p_organisation_id);
  if exists (select 1 from public.market_map_runs r where r.organisation_id = p_organisation_id and r.status in ('queued', 'running')) then
    raise exception 'A market-map run is already in progress. Wait for it or cancel it first.' using errcode = '23505';
  end if;

  insert into public.market_map_runs (
    organisation_id, provider_config_id, provider_key, area_keys, industry_keys, recount, budget_micros,
    requested_by, is_synthetic
  ) values (
    p_organisation_id, v_cfg.id, v_cfg.key, v_areas, v_industries, coalesce(p_recount, false), p_budget_micros,
    v_user, v_cfg.is_synthetic
  )
  returning * into v_run;

  insert into public.market_map_cells (run_id, organisation_id, area_key, industry_key, band, status)
  select v_run.id, p_organisation_id, a, i, b,
         case when not v_run.recount and exists (
           select 1 from public.market_counts mc
           where mc.organisation_id = p_organisation_id and mc.provider_key = v_cfg.key and mc.area_key = a
             and mc.industry_key = i and mc.band = b and mc.retain_until > now()
             and mc.observed_at > now() - make_interval(secs => v_cap.freshness_seconds)
         ) then 'fresh' else 'pending' end
  from unnest(v_areas) a cross join unnest(v_industries) i cross join generate_series(0, 4) b;

  select count(*) filter (where c.status = 'pending') into v_pending from public.market_map_cells c where c.run_id = v_run.id;
  update public.market_map_runs set
    cells_total = cardinality(v_areas) * cardinality(v_industries) * 5,
    cells_fresh = cardinality(v_areas) * cardinality(v_industries) * 5 - v_pending
  where id = v_run.id
  returning * into v_run;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'market_map.run_started', 'market_map_run', v_run.id::text, null, null,
    jsonb_build_object('provider_key', v_cfg.key, 'areas', v_areas, 'industries', cardinality(v_industries),
                       'budget_micros', p_budget_micros, 'recount', v_run.recount, 'cells_total', v_run.cells_total,
                       'cells_fresh', v_run.cells_fresh),
    v_run.correlation_id, 'discovery'
  );
  perform private.publish_event(
    p_organisation_id, 'market_map.run_started', 'market_map_run', v_run.id,
    jsonb_build_object('provider_key', v_cfg.key, 'cells_total', v_run.cells_total, 'cells_fresh', v_run.cells_fresh,
                       'recount', v_run.recount),
    'market_map.run_started:' || v_run.id::text, 'user', v_user::text, 'discovery', v_run.correlation_id,
    null, null, null, v_run.is_synthetic
  );

  if v_pending = 0 then
    perform private.finish_market_map_run(v_run.id, 'completed', null, v_user);
  else
    perform private.enqueue_market_cell(v_run.id);
  end if;
  return jsonb_build_object('run_id', v_run.id, 'cells_total', v_run.cells_total, 'cells_fresh', v_run.cells_fresh,
                            'cells_pending', v_pending);
end;
$$;

create function public.cancel_market_map_run(p_run_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.market_map_runs%rowtype;
  v_user uuid;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
begin
  select * into v_run from public.market_map_runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'Market-map run not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_run.organisation_id, 'discovery.manage');
  if v_reason is null then
    raise exception 'Give a reason for cancelling the run.' using errcode = '22023';
  end if;
  if v_run.status not in ('queued', 'running') then
    raise exception 'This run is already %.', v_run.status using errcode = '23514';
  end if;
  perform private.finish_market_map_run(v_run.id, 'cancelled', v_reason, v_user);
  perform private.write_audit(
    v_run.organisation_id, 'user', v_user::text, 'market_map.run_cancelled', 'market_map_run', v_run.id::text, v_reason,
    jsonb_build_object('status', v_run.status), jsonb_build_object('status', 'cancelled'), v_run.correlation_id, 'discovery'
  );
  return jsonb_build_object('run_id', v_run.id, 'status', 'cancelled');
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Worker RPCs (service only). Lock order: run -> cell -> request.
-- -----------------------------------------------------------------------------
create function public.market_map_begin(p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.market_map_runs%rowtype;
  v_cell public.market_map_cells%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_area public.market_areas%rowtype;
  v_bounds record;
  v_estimate bigint;
  v_spent bigint;
  v_types text;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_run from public.market_map_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'run_not_found');
  end if;
  if v_run.status not in ('queued', 'running') then
    return jsonb_build_object('action', 'skip', 'reason', 'run_' || v_run.status);
  end if;
  if p_seq <> v_run.seq then
    return jsonb_build_object('action', 'skip', 'reason', 'out_of_order');
  end if;
  if v_run.status = 'queued' then
    update public.market_map_runs set status = 'running', started_at = coalesce(started_at, now())
    where id = v_run.id returning * into v_run;
  end if;

  select * into v_cell from public.market_map_cells c
  where c.run_id = v_run.id and c.status = 'pending'
  order by c.area_key, c.industry_key, c.band
  limit 1
  for update;
  if not found then
    perform private.finish_market_map_run(v_run.id, 'completed');
    return jsonb_build_object('action', 'skip', 'reason', 'no_cells_left');
  end if;

  select * into v_cfg from public.provider_configs c where c.id = v_run.provider_config_id;
  if not found then
    perform private.finish_market_map_run(v_run.id, 'failed', 'The provider configuration no longer exists.');
    return jsonb_build_object('action', 'stop', 'reason', 'provider_missing', 'message', 'The provider configuration no longer exists.');
  end if;

  -- Budget: what is spent or reserved, plus this call.
  v_spent := private.market_map_spend(v_run.id);
  select round(pc.cost_micros_per_request * v_cfg.fx_rate_to_aud)::bigint into v_estimate
  from public.provider_capabilities pc where pc.provider_config_id = v_cfg.id and pc.capability = 'count_places';
  update public.market_map_runs set cost_micros = v_spent where id = v_run.id;
  if v_spent + coalesce(v_estimate, 0) > v_run.budget_micros then
    perform private.finish_market_map_run(v_run.id, 'failed',
      'budget_exhausted: the run budget is used up. Start the run again with more budget; counted cells are kept.');
    return jsonb_build_object('action', 'stop', 'reason', 'budget_exhausted', 'message', 'The run budget is used up.');
  end if;

  -- Live providers need a place-type list per industry: the override or the
  -- researched default (fail closed when there is neither).
  if v_cfg.kind = 'http' then
    select private.industry_place_types(pc.request_params, v_cell.industry_key) into v_types
    from public.provider_capabilities pc where pc.provider_config_id = v_cfg.id and pc.capability = 'count_places';
    if v_types is null then
      perform private.finish_market_map_run(v_run.id, 'failed',
        format('Google has no place type for %s, so it cannot be counted. Leave it out, or set request parameter types.%s.',
               v_cell.industry_key, v_cell.industry_key));
      return jsonb_build_object('action', 'stop', 'reason', 'types_missing', 'message', 'No place types are configured.');
    end if;
  end if;

  v_decision := private.provider_call_begin(
    v_run.organisation_id, v_cfg.id, 'count_places', 'analysis', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':market:' || v_cell.area_key || ':' || v_cell.industry_key
      || ':' || v_cell.band::text, null, null
  );
  if v_decision ->> 'decision' = 'reject' then
    perform private.finish_market_map_run(v_run.id, 'failed', v_decision ->> 'message');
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

  update public.provider_requests set market_map_run_id = v_run.id where id = (v_decision ->> 'request_id')::bigint;
  update public.market_map_cells set attempts = attempts + 1, provider_request_id = (v_decision ->> 'request_id')::bigint,
    updated_at = now()
  where run_id = v_cell.run_id and area_key = v_cell.area_key and industry_key = v_cell.industry_key and band = v_cell.band;

  select * into v_area from public.market_areas a where a.key = v_cell.area_key;
  select * into v_bounds from private.market_band_bounds(v_cell.band);
  select o.execution_mode into v_mode from public.organisations o where o.id = v_run.organisation_id;
  return jsonb_build_object(
    'action', 'count',
    'run_id', v_run.id,
    'seq', v_run.seq,
    'request_id', (v_decision ->> 'request_id')::bigint,
    'cell', jsonb_build_object('area_key', v_cell.area_key, 'industry_key', v_cell.industry_key, 'band', v_cell.band),
    'bounds', jsonb_build_object('min_rating', v_bounds.min_rating, 'max_rating', v_bounds.max_rating),
    'area', jsonb_build_object('key', v_area.key, 'latitude', v_area.latitude, 'longitude', v_area.longitude,
                               'radius_m', v_area.radius_m, 'population_estimate', v_area.population_estimate),
    'included_types', case when v_types is null then '[]'::jsonb else to_jsonb(string_to_array(v_types, ',')) end,
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', v_run.is_synthetic
  );
end;
$$;

create function public.market_map_record(
  p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid, p_request_id bigint, p_latency_ms int,
  p_count bigint, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.market_map_runs%rowtype;
  v_cell public.market_map_cells%rowtype;
  v_req public.provider_requests%rowtype;
  v_cap public.provider_capabilities%rowtype;
begin
  select * into v_run from public.market_map_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_run.status not in ('queued', 'running') or p_seq <> v_run.seq then
    return jsonb_build_object('duplicate', true, 'run_status', coalesce(v_run.status, 'missing'));
  end if;
  select * into v_cell from public.market_map_cells c
  where c.run_id = p_run_id and c.provider_request_id = p_request_id and c.status = 'pending'
  for update;
  if not found then
    return jsonb_build_object('duplicate', true, 'run_status', v_run.status);
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  if p_count is null or p_count < 0 or p_count > 2147483647 then
    raise exception 'A place count must be a whole number of zero or more.' using errcode = '22023';
  end if;
  perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, 1, 'complete', null, p_is_synthetic);

  -- Storage is re-checked at write time: if it was withdrawn, keep nothing.
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_req.provider_config_id and pc.capability = 'count_places';
  if not found or not v_cap.may_store or v_cap.retention_days is null or not ('analysis' = any (v_cap.permitted_uses)) then
    perform private.finish_market_map_run(p_run_id, 'failed',
      'The provider''s licence no longer permits storing counts; nothing was stored.');
    return jsonb_build_object('duplicate', false, 'run_status', 'failed', 'stored', false);
  end if;

  insert into public.market_counts (
    organisation_id, provider_key, area_key, industry_key, band, place_count, run_id, observed_at, retain_until, is_synthetic
  ) values (
    v_run.organisation_id, v_run.provider_key, v_cell.area_key, v_cell.industry_key, v_cell.band, p_count::int, v_run.id,
    now(), now() + make_interval(days => private.aggregate_retention_days(v_cap.retention_days)),
    v_run.is_synthetic or coalesce(p_is_synthetic, false)
  )
  on conflict (organisation_id, provider_key, area_key, industry_key, band) do update set
    place_count = excluded.place_count, run_id = excluded.run_id, observed_at = excluded.observed_at,
    retain_until = excluded.retain_until, is_synthetic = excluded.is_synthetic;

  update public.market_map_cells set status = 'done', updated_at = now()
  where run_id = v_cell.run_id and area_key = v_cell.area_key and industry_key = v_cell.industry_key and band = v_cell.band;
  update public.market_map_runs set cells_done = cells_done + 1, cost_micros = private.market_map_spend(p_run_id)
  where id = p_run_id
  returning * into v_run;

  if not exists (select 1 from public.market_map_cells c where c.run_id = p_run_id and c.status = 'pending') then
    perform private.finish_market_map_run(p_run_id, 'completed');
    return jsonb_build_object('duplicate', false, 'run_status', 'completed', 'stored', true);
  end if;
  perform private.enqueue_market_cell(p_run_id);
  return jsonb_build_object('duplicate', false, 'run_status', v_run.status, 'stored', true, 'next_seq', v_run.seq + 1);
end;
$$;

-- A cell the provider could not count. Systemic errors (bad credential, no
-- adapter) end the run; otherwise the cell is marked failed and the chain
-- moves on, unless more than 20 cells have failed.
create function public.market_map_fail_cell(
  p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid, p_reason text, p_systemic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.market_map_runs%rowtype;
  v_cell public.market_map_cells%rowtype;
  v_reason text := coalesce(left(nullif(trim(p_reason), ''), 400), 'The provider could not count this cell.');
begin
  select * into v_run from public.market_map_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_run.status not in ('queued', 'running') or p_seq <> v_run.seq then
    return jsonb_build_object('run_status', coalesce(v_run.status, 'missing'));
  end if;
  if coalesce(p_systemic, false) then
    perform private.finish_market_map_run(p_run_id, 'failed', v_reason);
    return jsonb_build_object('run_status', 'failed');
  end if;
  select * into v_cell from public.market_map_cells c
  where c.run_id = p_run_id and c.status = 'pending'
  order by c.area_key, c.industry_key, c.band
  limit 1
  for update;
  if found then
    update public.market_map_cells set status = 'failed', updated_at = now()
    where run_id = v_cell.run_id and area_key = v_cell.area_key and industry_key = v_cell.industry_key and band = v_cell.band;
  end if;
  update public.market_map_runs set cells_failed = cells_failed + 1, cost_micros = private.market_map_spend(p_run_id)
  where id = p_run_id
  returning * into v_run;
  if v_run.cells_failed > 20 then
    perform private.finish_market_map_run(p_run_id, 'failed', 'More than 20 cells failed. Last error: ' || v_reason);
    return jsonb_build_object('run_status', 'failed');
  end if;
  if not exists (select 1 from public.market_map_cells c where c.run_id = p_run_id and c.status = 'pending') then
    perform private.finish_market_map_run(p_run_id, 'completed');
    return jsonb_build_object('run_status', 'completed');
  end if;
  perform private.enqueue_market_cell(p_run_id);
  return jsonb_build_object('run_status', v_run.status);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Maintenance (latest body from 20261211000900, plus the POC tables)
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
  v_counts int;
  v_cells int;
  v_market_runs int;
  v_imports int;
  v_links int;
  v_affected uuid[] := '{}'::uuid[];
  v_ids uuid[];
  v_business uuid;
  v_queue text;
  r record;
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

  -- Market counts: licence retention too.
  delete from public.market_counts where retain_until < now();
  get diagnostics v_counts = row_count;

  -- Cells of finished market-map runs are only progress bookkeeping.
  delete from public.market_map_cells c
  using public.market_map_runs run
  where run.id = c.run_id and run.status in ('completed', 'failed', 'cancelled')
    and run.finished_at < now() - interval '30 days';
  get diagnostics v_cells = row_count;

  v_market_runs := private.fail_orphaned_market_map_runs();

  -- Imports abandoned mid-upload (browser closed) stop after a day.
  v_imports := 0;
  for r in
    select i.id from public.business_imports i
    where i.status = 'running' and i.updated_at < now() - interval '24 hours'
    limit 100
  loop
    perform private.finish_business_import(r.id, 'failed', 'No batch arrived for 24 hours; the upload was abandoned.', null);
    v_imports := v_imports + 1;
  end loop;

  -- Place lookups whose job stopped permanently.
  v_links := 0;
  for r in
    select l.business_id, j.last_error from public.business_place_links l
    left join public.background_jobs j on j.id = l.current_job_id
    where l.status = 'queued'
      and (j.status in ('dead_lettered', 'cancelled') or (j.id is null and l.updated_at < now() - interval '1 hour'))
    limit 500
  loop
    perform private.finish_place_link(r.business_id, 'failed', null, null,
      left('The lookup job stopped: ' || coalesce(r.last_error, 'no job is running'), 500));
    v_links := v_links + 1;
  end loop;

  -- Usage log: 180 days (costs stay in cost_events).
  delete from public.provider_requests
  where id in (
    select pr.id from public.provider_requests pr
    where pr.requested_at < now() - interval '180 days' and pr.status <> 'pending'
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
    'snapshots_expired', v_snapshots, 'reviews_expired', v_reviews, 'provider_requests_deleted', v_requests,
    'market_counts_expired', v_counts, 'market_cells_deleted', v_cells, 'market_runs_failed', v_market_runs,
    'imports_abandoned', v_imports, 'place_links_failed', v_links
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.market_areas enable row level security;
alter table public.market_map_runs enable row level security;
alter table public.market_map_cells enable row level security;
alter table public.market_counts enable row level security;

create policy market_areas_read on public.market_areas for select to authenticated using (true);
create policy market_map_runs_read on public.market_map_runs
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy market_map_cells_read on public.market_map_cells
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy market_counts_read on public.market_counts
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));

grant select on public.market_areas, public.market_map_runs, public.market_map_cells, public.market_counts to authenticated;
grant all on public.market_areas, public.market_map_runs, public.market_map_cells, public.market_counts to service_role;

revoke execute on function
  public.start_market_map_run(uuid, uuid, text[], text[], bigint, boolean),
  public.cancel_market_map_run(uuid, text),
  public.market_map_begin(uuid, int, uuid, uuid),
  public.market_map_record(uuid, int, uuid, uuid, bigint, int, bigint, boolean),
  public.market_map_fail_cell(uuid, int, uuid, uuid, text, boolean)
from public, anon;

grant execute on function
  public.start_market_map_run(uuid, uuid, text[], text[], bigint, boolean),
  public.cancel_market_map_run(uuid, text)
to authenticated;

revoke execute on function
  public.market_map_begin(uuid, int, uuid, uuid),
  public.market_map_record(uuid, int, uuid, uuid, bigint, int, bigint, boolean),
  public.market_map_fail_cell(uuid, int, uuid, uuid, text, boolean)
from authenticated;

grant execute on function
  public.market_map_begin(uuid, int, uuid, uuid),
  public.market_map_record(uuid, int, uuid, uuid, bigint, int, bigint, boolean),
  public.market_map_fail_cell(uuid, int, uuid, uuid, text, boolean)
to service_role;
