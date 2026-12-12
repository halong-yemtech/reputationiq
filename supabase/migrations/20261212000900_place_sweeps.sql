-- =============================================================================
-- Place-ID sweeps and the low-rated finder (Perth data POC, options 1 and 2)
--
-- Two ways to learn which Google places exist in an area without storing
-- Google content:
--
--   sweep_place_ids    ID-only Text Search for an industry inside a box
--                      (Google's free "IDs Only" SKU). A search returns at
--                      most 60 results, so a box that hits 60 is split into
--                      four and searched again, down to a depth limit.
--   find_rated_places  Places Aggregate API: counts the places of an industry
--                      in a box whose rating is within bounds and, when 100
--                      or fewer match (Google returns IDs only then), lists
--                      their place IDs. A box with more is split.
--
-- What is kept: place IDs, indefinitely (Google's terms allow this), in
-- known_places; and, for the finder, that a place matched a rating filter
-- on a date, in place_rating_flags, only when the capability's licence
-- permits analysis and storage, until retain_until. Nothing else: no names,
-- addresses, ratings or reviews. Staff see those live, on request.
--
-- Runs are serial job chains, one cell per job (a cell is up to three
-- provider calls: three result pages, or a count and a list). Budgets,
-- licences and synthetic/real separation fail closed, as for the market map.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Capabilities
-- -----------------------------------------------------------------------------
alter table public.provider_capabilities drop constraint provider_capabilities_capability_check;
alter table public.provider_capabilities add constraint provider_capabilities_capability_check check (capability in (
  'search_businesses', 'get_business_details', 'get_business_locations', 'get_business_contacts',
  'get_business_reviews', 'get_review_status', 'get_business_rating', 'get_review_count',
  'refresh_business', 'get_provider_usage', 'get_provider_health',
  'find_place_ids', 'check_place_match', 'get_live_listing', 'count_places',
  'sweep_place_ids', 'find_rated_places'
));

-- Capability -> cost category (mirrored in src/lib/providers/capabilities.ts).
create or replace function private.capability_cost_category(p_capability text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'search_businesses' then 'discovery_api'
    when 'get_business_details' then 'business_details_api'
    when 'get_business_locations' then 'business_details_api'
    when 'get_business_rating' then 'business_details_api'
    when 'get_review_count' then 'business_details_api'
    when 'refresh_business' then 'business_details_api'
    when 'get_business_contacts' then 'contact_data_api'
    when 'get_business_reviews' then 'review_retrieval_api'
    when 'get_review_status' then 'review_monitoring_api'
    when 'find_place_ids' then 'discovery_api'
    when 'check_place_match' then 'business_details_api'
    when 'get_live_listing' then 'review_retrieval_api'
    when 'count_places' then 'discovery_api'
    when 'sweep_place_ids' then 'discovery_api'
    when 'find_rated_places' then 'discovery_api'
  end;
$$;

create or replace function private.default_provider_capabilities(p_kind text)
returns table (
  capability text, is_enabled boolean, cost_micros_per_request bigint, permitted_uses text[],
  may_store boolean, retention_days int, freshness_seconds int
)
language sql
immutable
set search_path = ''
as $$
  select c.capability,
         p_kind = 'mock',
         case when p_kind = 'mock' then c.mock_cost else 0 end,
         case when p_kind = 'mock' then array['discovery', 'display', 'analysis', 'monitoring'] else '{}'::text[] end,
         p_kind = 'mock',
         case when p_kind = 'mock' then 30 end,
         c.freshness
  from (values
    ('search_businesses', 32000::bigint, 21600),
    ('get_business_details', 17000::bigint, 86400),
    ('get_business_locations', 5000::bigint, 86400),
    ('get_business_contacts', 10000::bigint, 604800),
    ('get_business_reviews', 25000::bigint, 86400),
    ('get_review_status', 5000::bigint, 3600),
    ('get_business_rating', 5000::bigint, 86400),
    ('get_review_count', 5000::bigint, 86400),
    ('refresh_business', 17000::bigint, 86400),
    ('get_provider_usage', 0::bigint, 300),
    ('get_provider_health', 0::bigint, 60),
    -- Synthetic prices shaped like Google's: ID-only search is free, an
    -- address check is cheap, a listing with reviews is the dearest.
    ('find_place_ids', 0::bigint, 2592000),
    ('check_place_match', 5000::bigint, 2592000),
    ('get_live_listing', 40000::bigint, 0),
    ('count_places', 15000::bigint, 2592000),
    ('sweep_place_ids', 0::bigint, 2592000),
    ('find_rated_places', 15000::bigint, 2592000)
  ) as c(capability, mock_cost, freshness);
$$;

insert into public.provider_capabilities (
  provider_config_id, organisation_id, capability, is_enabled, cost_micros_per_request,
  permitted_uses, may_store, retention_days, freshness_seconds
)
select c.id, c.organisation_id, d.capability, d.is_enabled, d.cost_micros_per_request,
       d.permitted_uses, d.may_store, d.retention_days, d.freshness_seconds
from public.provider_configs c
cross join lateral private.default_provider_capabilities(c.kind) d
where d.capability in ('sweep_place_ids', 'find_rated_places')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- 2. Runs, cells, places and flags
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'place_sweep_run',
  'A place-ID sweep or low-rated search over an area: one job per cell.',
  array['queued'],
  array['completed', 'failed', 'cancelled'],
  array[
    ['queued', 'running'], ['queued', 'completed'], ['queued', 'failed'], ['queued', 'cancelled'],
    ['running', 'completed'], ['running', 'failed'], ['running', 'cancelled']
  ]
);

create table public.place_sweep_runs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  provider_key text not null,
  kind text not null check (kind in ('ids', 'rated')),
  status text not null default 'queued',
  area_key text not null references public.market_areas (key),
  industry_keys text[] not null check (cardinality(industry_keys) between 1 and 50),
  min_rating numeric(2, 1) check (min_rating is null or min_rating between 1.0 and 5.0),
  max_rating numeric(2, 1) check (max_rating is null or max_rating between 1.0 and 5.0),
  max_depth smallint not null default 8 check (max_depth between 0 and 10),
  cells_total int not null default 0 check (cells_total >= 0),
  cells_done int not null default 0 check (cells_done >= 0),
  cells_split int not null default 0 check (cells_split >= 0),
  cells_capped int not null default 0 check (cells_capped >= 0),
  cells_failed int not null default 0 check (cells_failed >= 0),
  places_found int not null default 0 check (places_found >= 0),
  places_flagged int not null default 0 check (places_flagged >= 0),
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
  updated_at timestamptz not null default now(),
  check ((kind = 'rated') = (max_rating is not null and min_rating is not null)),
  check (min_rating is null or min_rating <= max_rating)
);

create index place_sweep_runs_org_idx on public.place_sweep_runs (organisation_id, created_at desc);
create unique index place_sweep_runs_one_active_idx on public.place_sweep_runs (organisation_id)
  where status in ('queued', 'running');

create trigger place_sweep_runs_state_machine
  before insert or update of status on public.place_sweep_runs
  for each row execute function private.enforce_state_machine('place_sweep_run');

create trigger place_sweep_runs_set_updated_at
  before update on public.place_sweep_runs
  for each row execute function private.set_updated_at();

-- One box for one industry. Children are the four quarters of a box that
-- hit the provider's limit.
create table public.place_sweep_cells (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.place_sweep_runs (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  industry_key text not null references public.industries (key),
  depth smallint not null check (depth between 0 and 10),
  south double precision not null check (south between -90 and 90),
  west double precision not null check (west between -180 and 180),
  north double precision not null check (north between -90 and 90),
  east double precision not null check (east between -180 and 180),
  -- ID sweeps: the search text for this box (an industry may have several searches).
  search_text text check (search_text is null or search_text ~ '^[A-Za-z0-9 &''.,-]{1,100}$'),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'split', 'capped', 'failed')),
  step text check (step is null or step in ('page', 'count', 'list')),
  pages smallint not null default 0 check (pages between 0 and 3),
  result_count int not null default 0 check (result_count >= 0),
  attempts int not null default 0 check (attempts >= 0),
  job_id uuid,
  provider_request_id bigint,
  updated_at timestamptz not null default now(),
  check (south < north and west < east)
);

create index place_sweep_cells_open_idx on public.place_sweep_cells (run_id, id) where status in ('pending', 'running');

-- Place IDs only: Google's terms allow keeping them indefinitely.
create table public.known_places (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_key text not null,
  place_id text not null check (place_id ~ '^[A-Za-z0-9_-]+$' and char_length(place_id) <= 300),
  industry_keys text[] not null default '{}' check (cardinality(industry_keys) <= 50),
  -- The CRM business linked to this place, kept in step by a trigger on business_identifiers.
  business_id uuid references public.businesses (id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_run_id uuid references public.place_sweep_runs (id) on delete set null,
  is_synthetic boolean not null default false,
  primary key (organisation_id, provider_key, place_id)
);

create index known_places_place_idx on public.known_places (organisation_id, place_id);
create index known_places_business_idx on public.known_places (business_id) where business_id is not null;

-- "Matched rating <= max_rating on observed_at": derived from the provider's
-- data, so kept only under the capability's licence, until retain_until.
create table public.place_rating_flags (
  organisation_id uuid not null,
  provider_key text not null,
  place_id text not null,
  industry_key text not null references public.industries (key),
  min_rating numeric(2, 1) not null check (min_rating between 1.0 and 5.0),
  max_rating numeric(2, 1) not null check (max_rating between 1.0 and 5.0),
  run_id uuid references public.place_sweep_runs (id) on delete set null,
  observed_at timestamptz not null,
  retain_until timestamptz not null,
  is_synthetic boolean not null default false,
  primary key (organisation_id, provider_key, place_id),
  foreign key (organisation_id, provider_key, place_id)
    references public.known_places (organisation_id, provider_key, place_id) on delete cascade
);

create index place_rating_flags_retention_idx on public.place_rating_flags (retain_until);
create index place_rating_flags_org_idx on public.place_rating_flags (organisation_id, observed_at desc);

alter table public.provider_requests add column place_sweep_run_id uuid
  references public.place_sweep_runs (id) on delete set null;
create index provider_requests_place_sweep_idx on public.provider_requests (place_sweep_run_id)
  where place_sweep_run_id is not null;

-- Keeps known_places.business_id in step with place links.
create function private.sync_known_place_business()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.kind = 'place_id' then
    update public.known_places k set business_id = new.business_id
    where k.organisation_id = new.organisation_id and k.place_id = new.value
      and k.is_synthetic = (select b.is_synthetic from public.businesses b where b.id = new.business_id);
  elsif tg_op = 'DELETE' and old.kind = 'place_id' then
    update public.known_places k set business_id = null
    where k.organisation_id = old.organisation_id and k.place_id = old.value and k.business_id = old.business_id;
  end if;
  return null;
end;
$$;

create trigger business_identifiers_known_places
  after insert or delete on public.business_identifiers
  for each row execute function private.sync_known_place_business();

insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('place_sweep.run_started', 1, 'place_sweep_run', 'Staff started a place-ID sweep or a low-rated search.', true),
  ('place_sweep.run_finished', 1, 'place_sweep_run', 'A place sweep completed, failed or was cancelled.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'place.sweep_cell',
  'Searches one box of a place sweep (ID pages, or a rated count and list), splits it if the provider''s limit is hit, and queues the next box.',
  'business', 'jobs_bulk', 5, 15, 900, 90, '{all_automation,provider_calls}', null
);

-- -----------------------------------------------------------------------------
-- 3. Internals
-- -----------------------------------------------------------------------------
-- Whether a box touches a circle (equirectangular distance; fine at city scale).
create function private.rect_meets_circle(
  p_south double precision, p_west double precision, p_north double precision, p_east double precision,
  p_lat double precision, p_lng double precision, p_radius_m double precision
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select sqrt(
    power((greatest(p_south, least(p_lat, p_north)) - p_lat) * 111320.0, 2)
    + power((greatest(p_west, least(p_lng, p_east)) - p_lng) * 111320.0 * cos(radians(p_lat)), 2)
  ) <= p_radius_m;
$$;

-- Searches for an ID sweep, per industry: Google returns what matches the
-- search text, so broad industries use several searches (deduplicated by
-- place ID). A provider's request parameter query.<industry> overrides them:
-- up to five searches separated by "|". Documented in docs/DATA_IMPORTS.md §6.
create function private.default_place_queries(p_industry_key text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_industry_key
    when 'automotive' then array['mechanic', 'smash repair', 'car dealer', 'tyre shop', 'car detailing']
    when 'restaurants' then array['restaurant', 'takeaway']
    when 'cafes' then array['cafe', 'bakery']
    when 'accommodation' then array['hotel', 'motel', 'bed and breakfast', 'holiday park']
    when 'real_estate' then array['real estate agency']
    when 'electrical' then array['electrician', 'solar installer']
    when 'plumbing' then array['plumber', 'gas fitter']
    when 'building' then array['builder', 'renovations', 'carpenter']
    when 'cleaning' then array['cleaning service', 'commercial cleaning']
    when 'dental' then array['dentist', 'orthodontist']
    when 'medical' then array['medical centre', 'general practitioner', 'specialist clinic']
    when 'allied_health' then array['physiotherapist', 'chiropractor', 'podiatrist', 'psychologist']
    when 'beauty' then array['hair salon', 'barber', 'beauty salon', 'nail salon']
    when 'fitness' then array['gym', 'personal trainer', 'yoga studio', 'pilates studio']
    when 'legal' then array['lawyer', 'conveyancer', 'migration agent']
    when 'accounting' then array['accountant', 'bookkeeper', 'tax agent']
    when 'veterinary' then array['vet', 'dog groomer', 'pet care']
    when 'retail' then array['shop']
    when 'removalists' then array['removalist', 'storage', 'courier']
    when 'landscaping' then array['landscaper', 'gardener', 'arborist', 'pool service']
  end;
$$;

-- The searches for an industry: the provider's override when every part is
-- valid, otherwise the defaults, otherwise the industry's name.
create function private.industry_sweep_queries(p_request_params jsonb, p_industry_key text)
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_parts text[];
begin
  select array_agg(distinct lower(trim(x))) into v_parts
  from unnest(string_to_array(coalesce(p_request_params ->> ('query.' || p_industry_key), ''), '|')) x
  where trim(x) <> '';
  if cardinality(v_parts) between 1 and 5
     and not exists (select 1 from unnest(v_parts) x where x !~ '^[a-z0-9 &''.,-]{1,100}$') then
    return v_parts;
  end if;
  return coalesce(
    private.default_place_queries(p_industry_key),
    (select array[left(lower(i.name), 100)] from public.industries i where i.key = p_industry_key)
  );
end;
$$;

create function private.place_sweep_spend(p_run_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(coalesce(r.cost_micros, r.estimated_cost_micros)), 0)::bigint
  from public.provider_requests r where r.place_sweep_run_id = p_run_id;
$$;

create function private.finish_place_sweep_run(p_run_id uuid, p_status text, p_reason text default null, p_actor uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.place_sweep_runs%rowtype;
begin
  update public.place_sweep_runs set
    status = p_status, finished_at = now(), failure_reason = left(p_reason, 500), current_job_id = null,
    cost_micros = private.place_sweep_spend(p_run_id)
  where id = p_run_id and status in ('queued', 'running')
  returning * into v_run;
  if not found then
    return;
  end if;
  update public.place_sweep_cells set status = 'failed', updated_at = now()
  where run_id = p_run_id and status = 'running';
  perform private.publish_event(
    v_run.organisation_id, 'place_sweep.run_finished', 'place_sweep_run', v_run.id,
    jsonb_build_object('status', v_run.status, 'kind', v_run.kind, 'cells_done', v_run.cells_done,
                       'cells_split', v_run.cells_split, 'cells_capped', v_run.cells_capped, 'cells_failed', v_run.cells_failed,
                       'places_found', v_run.places_found, 'places_flagged', v_run.places_flagged,
                       'cost_micros', v_run.cost_micros, 'reason', v_run.failure_reason),
    'place_sweep.run_finished:' || v_run.id::text, case when p_actor is null then 'automation' else 'user' end,
    p_actor::text, 'discovery', v_run.correlation_id, null, null, null, v_run.is_synthetic
  );
end;
$$;

create function private.enqueue_place_sweep(p_run_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.place_sweep_runs%rowtype;
  v_job uuid;
begin
  update public.place_sweep_runs set seq = seq + 1 where id = p_run_id returning * into v_run;
  v_job := private.create_job(
    v_run.organisation_id, 'place.sweep_cell', jsonb_build_object('run_id', v_run.id, 'seq', v_run.seq),
    'place_sweep:' || v_run.id::text || ':' || v_run.seq::text, v_run.correlation_id, null, 0, null, v_run.is_synthetic
  );
  update public.place_sweep_runs set current_job_id = v_job where id = p_run_id;
  return v_job;
end;
$$;

create function private.fail_orphaned_place_sweeps(p_organisation_id uuid default null)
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
    select run.id, j.last_error from public.place_sweep_runs run
    left join public.background_jobs j on j.id = run.current_job_id
    where run.status in ('queued', 'running')
      and (p_organisation_id is null or run.organisation_id = p_organisation_id)
      and (j.status in ('dead_lettered', 'cancelled')
           or (j.id is null and run.updated_at < now() - interval '10 minutes')
           or run.updated_at < now() - interval '24 hours')
    limit 100
  loop
    perform private.finish_place_sweep_run(r.id, 'failed',
      'The sweep job stopped: ' || coalesce(r.last_error, 'no job is running'));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Adds place IDs to known_places (resolving any CRM business already
-- linked to them); returns how many were new.
create function private.remember_places(p_run public.place_sweep_runs, p_industry_key text, p_ids text[])
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new int;
begin
  with ins as (
    insert into public.known_places (
      organisation_id, provider_key, place_id, industry_keys, business_id, last_run_id, is_synthetic
    )
    select p_run.organisation_id, p_run.provider_key, x, array[p_industry_key],
           (select i.business_id from public.business_identifiers i
            join public.businesses b on b.id = i.business_id
            where i.organisation_id = p_run.organisation_id and i.kind = 'place_id' and i.namespace = ''
              and i.value = x and b.is_synthetic = p_run.is_synthetic
            limit 1),
           p_run.id, p_run.is_synthetic
    from unnest(p_ids) x
    on conflict (organisation_id, provider_key, place_id) do nothing
    returning 1
  )
  select count(*) into v_new from ins;

  update public.known_places k set
    last_seen_at = now(), last_run_id = p_run.id,
    industry_keys = case when p_industry_key = any (k.industry_keys) or cardinality(k.industry_keys) >= 50
                         then k.industry_keys else k.industry_keys || p_industry_key end
  where k.organisation_id = p_run.organisation_id and k.provider_key = p_run.provider_key and k.place_id = any (p_ids);
  return v_new;
end;
$$;

-- Opens the provider request for one step of a cell and returns what the
-- worker needs to make the call (or stop/defer). Budget and live request
-- parameters are checked here, before every call.
create function private.place_sweep_call(
  p_run public.place_sweep_runs, p_cell public.place_sweep_cells, p_step text, p_page int, p_job_id uuid, p_lease_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.provider_configs%rowtype;
  v_area public.market_areas%rowtype;
  v_capability text;
  v_use text;
  v_params jsonb;
  v_estimate bigint;
  v_spent bigint;
  v_text text;
  v_type text;
  v_types text;
  v_decision jsonb;
  v_request bigint;
  v_mode text;
begin
  if p_run.kind = 'ids' then
    v_capability := 'sweep_place_ids';
    v_use := 'discovery';
  else
    v_capability := 'find_rated_places';
    v_use := 'analysis';
  end if;

  select * into v_cfg from public.provider_configs c where c.id = p_run.provider_config_id;
  if not found then
    perform private.finish_place_sweep_run(p_run.id, 'failed', 'The provider configuration no longer exists.');
    return jsonb_build_object('action', 'stop', 'reason', 'provider_missing', 'message', 'The provider configuration no longer exists.');
  end if;
  select pc.request_params, round(pc.cost_micros_per_request * v_cfg.fx_rate_to_aud)::bigint into v_params, v_estimate
  from public.provider_capabilities pc where pc.provider_config_id = v_cfg.id and pc.capability = v_capability;

  -- Budget: what is spent or reserved, plus this call.
  v_spent := private.place_sweep_spend(p_run.id);
  update public.place_sweep_runs set cost_micros = v_spent where id = p_run.id;
  if v_spent + coalesce(v_estimate, 0) > p_run.budget_micros then
    perform private.finish_place_sweep_run(p_run.id, 'failed',
      'budget_exhausted: the run budget is used up. Start again with more budget; places already found are kept.');
    return jsonb_build_object('action', 'stop', 'reason', 'budget_exhausted', 'message', 'The run budget is used up.');
  end if;

  -- ID sweeps: the box's search text, and an optional strict type (override
  -- only). The finder: the industry's place types, overridden or default
  -- (fail closed when there are none).
  v_text := coalesce(p_cell.search_text, (private.industry_sweep_queries(v_params, p_cell.industry_key))[1]);
  v_type := v_params ->> ('type.' || p_cell.industry_key);
  if v_type is not null and v_type !~ '^[a-z_]{1,60}$' then
    v_type := null;
  end if;
  v_types := private.industry_place_types(v_params, p_cell.industry_key);
  if p_run.kind = 'rated' and v_cfg.kind = 'http' and v_types is null then
    perform private.finish_place_sweep_run(p_run.id, 'failed',
      format('Google has no place type for %s, so it cannot be searched by rating. Leave it out, or set request parameter types.%s.',
             p_cell.industry_key, p_cell.industry_key));
    return jsonb_build_object('action', 'stop', 'reason', 'types_missing', 'message', 'No place types are configured.');
  end if;

  v_decision := private.provider_call_begin(
    p_run.organisation_id, v_cfg.id, v_capability, v_use, p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':sweep:' || p_cell.id::text || ':' || p_step || ':' || p_page::text,
    null, null
  );
  if v_decision ->> 'decision' = 'reject' then
    perform private.finish_place_sweep_run(p_run.id, 'failed', v_decision ->> 'message');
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

  v_request := (v_decision ->> 'request_id')::bigint;
  update public.provider_requests set place_sweep_run_id = p_run.id where id = v_request;
  update public.place_sweep_cells set step = p_step, provider_request_id = v_request, updated_at = now() where id = p_cell.id;

  select * into v_area from public.market_areas a where a.key = p_run.area_key;
  select o.execution_mode into v_mode from public.organisations o where o.id = p_run.organisation_id;
  return jsonb_build_object(
    'action', 'call',
    'run_id', p_run.id,
    'seq', p_run.seq,
    'kind', p_run.kind,
    'request_id', v_request,
    'step', p_step,
    'page', p_page,
    'cell', jsonb_build_object('id', p_cell.id, 'industry_key', p_cell.industry_key, 'depth', p_cell.depth,
                               'rect', jsonb_build_object('south', p_cell.south, 'west', p_cell.west,
                                                          'north', p_cell.north, 'east', p_cell.east)),
    'area', jsonb_build_object('key', v_area.key, 'latitude', v_area.latitude, 'longitude', v_area.longitude,
                               'radius_m', v_area.radius_m, 'population_estimate', v_area.population_estimate),
    'text_query', v_text,
    'included_type', v_type,
    'included_types', case when v_types is null then '[]'::jsonb else to_jsonb(string_to_array(v_types, ',')) end,
    'min_rating', p_run.min_rating,
    'max_rating', p_run.max_rating,
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', p_run.is_synthetic
  );
end;
$$;

-- Closes a cell: done, or (when the provider's limit was hit) split into
-- the quarters that touch the area, or capped at the depth limit. Then
-- queues the next cell or completes the run.
create function private.place_sweep_close_cell(p_run_id uuid, p_cell_id bigint, p_dense boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.place_sweep_runs%rowtype;
  v_cell public.place_sweep_cells%rowtype;
  v_area public.market_areas%rowtype;
  v_mid_lat double precision;
  v_mid_lng double precision;
  v_children int := 0;
begin
  select * into v_run from public.place_sweep_runs r where r.id = p_run_id;
  select * into v_cell from public.place_sweep_cells c where c.id = p_cell_id;
  if p_dense and v_cell.depth < v_run.max_depth and v_run.cells_total < 20000 then
    select * into v_area from public.market_areas a where a.key = v_run.area_key;
    v_mid_lat := (v_cell.south + v_cell.north) / 2;
    v_mid_lng := (v_cell.west + v_cell.east) / 2;
    insert into public.place_sweep_cells (run_id, organisation_id, industry_key, search_text, depth, south, west, north, east)
    select v_cell.run_id, v_cell.organisation_id, v_cell.industry_key, v_cell.search_text, v_cell.depth + 1, q.s, q.w, q.n, q.e
    from (values
      (v_cell.south, v_cell.west, v_mid_lat, v_mid_lng),
      (v_cell.south, v_mid_lng, v_mid_lat, v_cell.east),
      (v_mid_lat, v_cell.west, v_cell.north, v_mid_lng),
      (v_mid_lat, v_mid_lng, v_cell.north, v_cell.east)
    ) as q(s, w, n, e)
    where private.rect_meets_circle(q.s, q.w, q.n, q.e, v_area.latitude::double precision,
                                    v_area.longitude::double precision, v_area.radius_m::double precision);
    get diagnostics v_children = row_count;
    update public.place_sweep_cells set status = 'split', updated_at = now() where id = p_cell_id;
    update public.place_sweep_runs set cells_split = cells_split + 1, cells_total = cells_total + v_children,
      cost_micros = private.place_sweep_spend(p_run_id)
    where id = p_run_id;
  elsif p_dense then
    update public.place_sweep_cells set status = 'capped', updated_at = now() where id = p_cell_id;
    update public.place_sweep_runs set cells_capped = cells_capped + 1, cost_micros = private.place_sweep_spend(p_run_id)
    where id = p_run_id;
  else
    update public.place_sweep_cells set status = 'done', updated_at = now() where id = p_cell_id;
    update public.place_sweep_runs set cells_done = cells_done + 1, cost_micros = private.place_sweep_spend(p_run_id)
    where id = p_run_id;
  end if;

  if not exists (select 1 from public.place_sweep_cells c where c.run_id = p_run_id and c.status = 'pending') then
    perform private.finish_place_sweep_run(p_run_id, 'completed');
    return jsonb_build_object('action', 'done', 'run_status', 'completed', 'children', v_children);
  end if;
  perform private.enqueue_place_sweep(p_run_id);
  return jsonb_build_object('action', 'done', 'run_status', 'running', 'children', v_children);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.start_place_sweep(
  p_organisation_id uuid, p_provider_config_id uuid, p_kind text, p_area_key text, p_industry_keys text[],
  p_max_rating numeric, p_budget_micros bigint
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
  v_area public.market_areas%rowtype;
  v_industries text[];
  v_missing text[];
  v_roots int;
  v_run public.place_sweep_runs%rowtype;
  v_dlat double precision;
  v_dlng double precision;
  v_capability text;
begin
  if p_kind is null or p_kind not in ('ids', 'rated') then
    raise exception 'Choose a sweep of every place, or a search for low-rated places.' using errcode = '22023';
  end if;
  select * into v_area from public.market_areas a where a.key = p_area_key;
  if not found then
    raise exception 'Choose a known area.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct i), '{}') into v_industries from unnest(coalesce(p_industry_keys, '{}')) i;
  if cardinality(v_industries) = 0
     or exists (select 1 from unnest(v_industries) i where not exists (select 1 from public.industries x where x.key = i)) then
    raise exception 'Choose at least one known industry.' using errcode = '22023';
  end if;
  if p_kind = 'rated' and (p_max_rating is null or p_max_rating < 1.0 or p_max_rating > 4.9 or p_max_rating <> round(p_max_rating, 1)) then
    raise exception 'Choose a rating threshold between 1.0 and 4.9.' using errcode = '22023';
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
  if not v_cfg.store_place_ids then
    raise exception 'The licence configured for "%" does not allow storing place IDs.', v_cfg.name using errcode = '23514';
  end if;
  if p_kind = 'ids' then
    v_capability := 'sweep_place_ids';
  else
    v_capability := 'find_rated_places';
  end if;
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = v_capability;
  if not found or not v_cap.is_enabled then
    raise exception 'Provider "%" does not offer this search (or it is disabled).', v_cfg.name using errcode = '23514';
  end if;
  if p_kind = 'ids' and not ('discovery' = any (v_cap.permitted_uses)) then
    raise exception 'The licence configured for "%" does not permit discovery.', v_cfg.name using errcode = '23514';
  end if;
  if p_kind = 'rated' and (not ('analysis' = any (v_cap.permitted_uses)) or not v_cap.may_store or v_cap.retention_days is null) then
    raise exception 'The licence configured for "%" must permit analysis and storing results for a set period before a low-rated search can run.',
      v_cfg.name using errcode = '23514';
  end if;
  if p_kind = 'rated' and v_cfg.kind = 'http' then
    select coalesce(array_agg(i order by i), '{}') into v_missing from unnest(v_industries) i
    where private.industry_place_types(v_cap.request_params, i) is null;
    if cardinality(v_missing) > 0 then
      raise exception 'Google has no place type for: %. Leave them out, or set request parameter types.<industry>.',
        array_to_string(v_missing, ', ') using errcode = '23514';
    end if;
  end if;

  perform private.fail_orphaned_place_sweeps(p_organisation_id);
  if exists (select 1 from public.place_sweep_runs r where r.organisation_id = p_organisation_id and r.status in ('queued', 'running')) then
    raise exception 'A place sweep is already in progress. Wait for it or cancel it first.' using errcode = '23505';
  end if;

  insert into public.place_sweep_runs (
    organisation_id, provider_config_id, provider_key, kind, area_key, industry_keys, min_rating, max_rating,
    budget_micros, requested_by, is_synthetic
  ) values (
    p_organisation_id, v_cfg.id, v_cfg.key, p_kind, v_area.key, v_industries,
    case when p_kind = 'rated' then 1.0 end, case when p_kind = 'rated' then p_max_rating end,
    p_budget_micros, v_user, v_cfg.is_synthetic
  )
  returning * into v_run;

  -- Starting boxes, each the square around the area's circle: one per
  -- industry for the finder, one per industry and search for an ID sweep.
  v_dlat := v_area.radius_m / 111320.0;
  v_dlng := v_area.radius_m / (111320.0 * cos(radians(v_area.latitude::double precision)));
  insert into public.place_sweep_cells (run_id, organisation_id, industry_key, search_text, depth, south, west, north, east)
  select v_run.id, p_organisation_id, i, q, 0,
         v_area.latitude - v_dlat, v_area.longitude - v_dlng, v_area.latitude + v_dlat, v_area.longitude + v_dlng
  from unnest(v_industries) i
  cross join lateral unnest(case when p_kind = 'ids' then private.industry_sweep_queries(v_cap.request_params, i)
                                 else array[null::text] end) q
  order by i, q;
  get diagnostics v_roots = row_count;
  update public.place_sweep_runs set cells_total = v_roots where id = v_run.id returning * into v_run;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'place_sweep.run_started', 'place_sweep_run', v_run.id::text, null, null,
    jsonb_build_object('kind', p_kind, 'provider_key', v_cfg.key, 'area_key', v_area.key, 'industries', cardinality(v_industries),
                       'max_rating', v_run.max_rating, 'budget_micros', p_budget_micros),
    v_run.correlation_id, 'discovery'
  );
  perform private.publish_event(
    p_organisation_id, 'place_sweep.run_started', 'place_sweep_run', v_run.id,
    jsonb_build_object('kind', p_kind, 'provider_key', v_cfg.key, 'area_key', v_area.key,
                       'industries', cardinality(v_industries), 'max_rating', v_run.max_rating, 'budget_micros', p_budget_micros),
    'place_sweep.run_started:' || v_run.id::text, 'user', v_user::text, 'discovery', v_run.correlation_id,
    null, null, null, v_run.is_synthetic
  );
  perform private.enqueue_place_sweep(v_run.id);
  return jsonb_build_object('run_id', v_run.id, 'cells_total', v_run.cells_total);
end;
$$;

create function public.cancel_place_sweep(p_run_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.place_sweep_runs%rowtype;
  v_user uuid;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
begin
  select * into v_run from public.place_sweep_runs r where r.id = p_run_id for update;
  if not found then
    raise exception 'Place sweep not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_run.organisation_id, 'discovery.manage');
  if v_reason is null then
    raise exception 'Give a reason for cancelling the sweep.' using errcode = '22023';
  end if;
  if v_run.status not in ('queued', 'running') then
    raise exception 'This sweep is already %.', v_run.status using errcode = '23514';
  end if;
  perform private.finish_place_sweep_run(v_run.id, 'cancelled', v_reason, v_user);
  perform private.write_audit(
    v_run.organisation_id, 'user', v_user::text, 'place_sweep.run_cancelled', 'place_sweep_run', v_run.id::text, v_reason,
    jsonb_build_object('status', v_run.status), jsonb_build_object('status', 'cancelled'), v_run.correlation_id, 'discovery'
  );
  return jsonb_build_object('run_id', v_run.id, 'status', 'cancelled');
end;
$$;

-- A live listing for a swept place (rating, count, up to 5 reviews, never
-- stored). Same flow as live_listing_begin, for places not yet in the CRM;
-- finish with live_listing_finish.
create function public.place_live_begin(p_organisation_id uuid, p_place_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'reviews.read');
  v_place public.known_places%rowtype;
  v_b public.businesses%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_decision jsonb;
  v_mode text;
begin
  if p_place_id is null or p_place_id !~ '^[A-Za-z0-9_-]+$' or char_length(p_place_id) > 300 then
    raise exception 'That is not a place ID.' using errcode = '22023';
  end if;
  select * into v_place from public.known_places k
  where k.organisation_id = p_organisation_id and k.place_id = p_place_id
  order by k.last_seen_at desc limit 1;
  if not found then
    raise exception 'This place is not in your sweeps.' using errcode = 'P0002';
  end if;
  select c.* into v_cfg from public.provider_configs c
  where c.organisation_id = p_organisation_id and c.status = 'approved' and c.is_synthetic = v_place.is_synthetic
    and exists (select 1 from public.provider_capabilities pc
                where pc.provider_config_id = c.id and pc.capability = 'get_live_listing' and pc.is_enabled
                  and 'display' = any (pc.permitted_uses))
  order by c.priority, c.key
  limit 1;
  if v_cfg.id is null then
    raise exception 'No approved provider can show live listings for this place.' using errcode = '23514';
  end if;
  v_decision := private.provider_call_begin(
    p_organisation_id, v_cfg.id, 'get_live_listing', 'display', null,
    'live_place:' || p_place_id || ':' || gen_random_uuid()::text, null, v_place.business_id
  );
  if v_decision ->> 'decision' = 'reject' then
    raise exception '%', v_decision ->> 'message' using errcode = '23514';
  end if;
  if v_decision ->> 'decision' = 'defer' then
    return jsonb_build_object('action', 'wait', 'message', v_decision ->> 'message',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int);
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    raise exception 'The live listing could not be requested. Try again.' using errcode = '23514';
  end if;
  if v_place.business_id is not null then
    select * into v_b from public.businesses b where b.id = v_place.business_id;
  end if;
  select o.execution_mode into v_mode from public.organisations o where o.id = p_organisation_id;
  return jsonb_build_object(
    'action', 'call',
    'request_id', (v_decision ->> 'request_id')::bigint,
    'place_id', p_place_id,
    'business', case when v_b.id is null then null
                     else jsonb_build_object('name', v_b.display_name, 'suburb', v_b.suburb, 'postcode', v_b.postcode) end,
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', v_place.is_synthetic or v_cfg.is_synthetic
  );
end;
$$;

-- Totals for the sweeps page: places known, linked to the CRM and flagged
-- low-rated (unexpired), by industry. Counts only.
create function public.get_place_sweep_summary(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'discovery.read');
  return jsonb_build_object(
    'places', (select count(*) from public.known_places k where k.organisation_id = p_organisation_id),
    'linked', (select count(*) from public.known_places k where k.organisation_id = p_organisation_id and k.business_id is not null),
    'flagged', (select count(*) from public.place_rating_flags f
                where f.organisation_id = p_organisation_id and f.retain_until > now()),
    'by_industry', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.industry_key, t.is_synthetic)
      from (
        select ik as industry_key, k.is_synthetic, count(*)::int as places, count(k.business_id)::int as linked,
               (count(f.place_id) filter (where f.retain_until > now() and f.industry_key = ik))::int as flagged
        from public.known_places k
        cross join lateral unnest(k.industry_keys) ik
        left join public.place_rating_flags f
          on f.organisation_id = k.organisation_id and f.provider_key = k.provider_key and f.place_id = k.place_id
        where k.organisation_id = p_organisation_id
        group by ik, k.is_synthetic
      ) t
    ), '[]'::jsonb)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Worker RPCs (service only). Lock order: run -> cell -> request.
-- -----------------------------------------------------------------------------
create function public.place_sweep_begin(p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.place_sweep_runs%rowtype;
  v_cell public.place_sweep_cells%rowtype;
  v_step text;
begin
  select * into v_run from public.place_sweep_runs r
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
    update public.place_sweep_runs set status = 'running', started_at = coalesce(started_at, now())
    where id = v_run.id returning * into v_run;
  end if;

  -- A retried job resumes its own cell (from the first page); otherwise the next pending one.
  select * into v_cell from public.place_sweep_cells c
  where c.run_id = v_run.id and c.status = 'running' and c.job_id = p_job_id
  for update;
  if not found then
    select * into v_cell from public.place_sweep_cells c
    where c.run_id = v_run.id and c.status = 'pending'
    order by c.id
    limit 1
    for update;
  end if;
  if not found then
    perform private.finish_place_sweep_run(v_run.id, 'completed');
    return jsonb_build_object('action', 'skip', 'reason', 'no_cells_left');
  end if;
  update public.place_sweep_cells set status = 'running', job_id = p_job_id, attempts = attempts + 1,
    pages = 0, result_count = 0, step = null, updated_at = now()
  where id = v_cell.id
  returning * into v_cell;

  if v_run.kind = 'ids' then
    v_step := 'page';
  else
    v_step := 'count';
  end if;
  return private.place_sweep_call(v_run, v_cell, v_step, 1, p_job_id, p_lease_token);
end;
$$;

-- Records one step's answer. Returns the next call for the same cell
-- (another page, or the list after a count), or that the cell is closed.
create function public.place_sweep_record(
  p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid, p_request_id bigint, p_latency_ms int,
  p_result jsonb, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.place_sweep_runs%rowtype;
  v_cell public.place_sweep_cells%rowtype;
  v_req public.provider_requests%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_ids text[] := '{}';
  v_max int;
  v_new int;
  v_flagged int;
  v_count bigint;
  v_has_more boolean;
begin
  select * into v_run from public.place_sweep_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_run.status not in ('queued', 'running') or p_seq <> v_run.seq then
    return jsonb_build_object('action', 'done', 'duplicate', true, 'run_status', coalesce(v_run.status, 'missing'));
  end if;
  select * into v_cell from public.place_sweep_cells c
  where c.run_id = p_run_id and c.provider_request_id = p_request_id and c.status = 'running' and c.job_id = p_job_id
  for update;
  if not found then
    return jsonb_build_object('action', 'done', 'duplicate', true, 'run_status', v_run.status);
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;

  if v_cell.step in ('page', 'list') then
    if jsonb_typeof(p_result -> 'place_ids') is distinct from 'array' then
      raise exception 'The answer must list place IDs.' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x), '{}') into v_ids
    from jsonb_array_elements_text(p_result -> 'place_ids') x
    where x ~ '^[A-Za-z0-9_-]+$' and char_length(x) <= 300;
    if v_cell.step = 'page' then
      v_max := 20;
    else
      v_max := 100;
    end if;
    if cardinality(v_ids) > v_max then
      raise exception 'Too many place IDs in one answer (at most %).', v_max using errcode = '22023';
    end if;
    perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, cardinality(v_ids), 'complete', null, p_is_synthetic);
  else
    if jsonb_typeof(p_result -> 'count') is distinct from 'number' then
      raise exception 'The answer must be a count.' using errcode = '22023';
    end if;
    v_count := (p_result ->> 'count')::numeric::bigint;
    if v_count < 0 then
      raise exception 'A count cannot be negative.' using errcode = '22023';
    end if;
    perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, 1, 'complete', null, p_is_synthetic);
  end if;

  if v_cell.step = 'page' then
    v_new := private.remember_places(v_run, v_cell.industry_key, v_ids);
    update public.place_sweep_runs set places_found = places_found + v_new where id = p_run_id returning * into v_run;
    update public.place_sweep_cells set pages = pages + 1, result_count = result_count + cardinality(v_ids), updated_at = now()
    where id = v_cell.id
    returning * into v_cell;
    v_has_more := coalesce((p_result ->> 'has_more')::boolean, false);
    if v_has_more and v_cell.pages < 3 then
      return private.place_sweep_call(v_run, v_cell, 'page', v_cell.pages + 1, p_job_id, p_lease_token);
    end if;
    -- Google returns at most 60 results for one search: a full answer means there may be more.
    return private.place_sweep_close_cell(p_run_id, v_cell.id, v_cell.result_count >= 60);
  end if;

  if v_cell.step = 'count' then
    update public.place_sweep_cells set result_count = least(v_count, 2147483647)::int, updated_at = now()
    where id = v_cell.id
    returning * into v_cell;
    if v_count = 0 then
      return private.place_sweep_close_cell(p_run_id, v_cell.id, false);
    end if;
    -- Google returns place IDs only when 100 or fewer places match.
    if v_count > 100 then
      return private.place_sweep_close_cell(p_run_id, v_cell.id, true);
    end if;
    return private.place_sweep_call(v_run, v_cell, 'list', 1, p_job_id, p_lease_token);
  end if;

  -- List: the flags are stored only while the licence allows (re-checked now).
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_req.provider_config_id and pc.capability = 'find_rated_places';
  if not found or not v_cap.may_store or v_cap.retention_days is null or not ('analysis' = any (v_cap.permitted_uses)) then
    perform private.finish_place_sweep_run(p_run_id, 'failed',
      'The provider''s licence no longer permits storing results; nothing more was stored.');
    return jsonb_build_object('action', 'done', 'run_status', 'failed');
  end if;
  v_new := private.remember_places(v_run, v_cell.industry_key, v_ids);
  insert into public.place_rating_flags (
    organisation_id, provider_key, place_id, industry_key, min_rating, max_rating, run_id, observed_at, retain_until, is_synthetic
  )
  select v_run.organisation_id, v_run.provider_key, x, v_cell.industry_key, v_run.min_rating, v_run.max_rating, v_run.id,
         now(), now() + make_interval(days => private.aggregate_retention_days(v_cap.retention_days)),
         v_run.is_synthetic or coalesce(p_is_synthetic, false)
  from unnest(v_ids) x
  on conflict (organisation_id, provider_key, place_id) do update set
    industry_key = excluded.industry_key, min_rating = excluded.min_rating, max_rating = excluded.max_rating,
    run_id = excluded.run_id, observed_at = excluded.observed_at, retain_until = excluded.retain_until,
    is_synthetic = excluded.is_synthetic;
  get diagnostics v_flagged = row_count;
  update public.place_sweep_runs set places_found = places_found + v_new, places_flagged = places_flagged + v_flagged
  where id = p_run_id;
  return private.place_sweep_close_cell(p_run_id, v_cell.id, false);
end;
$$;

-- A cell the provider could not answer. Systemic errors (bad credential, no
-- adapter) end the run; otherwise the cell is marked failed and the chain
-- moves on, unless more than 20 cells have failed.
create function public.place_sweep_fail_cell(
  p_run_id uuid, p_seq int, p_job_id uuid, p_lease_token uuid, p_reason text, p_systemic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_run public.place_sweep_runs%rowtype;
  v_cell public.place_sweep_cells%rowtype;
  v_reason text := coalesce(left(nullif(trim(p_reason), ''), 400), 'The provider could not answer for this box.');
begin
  select * into v_run from public.place_sweep_runs r
  where r.id = p_run_id and r.organisation_id = v_job.organisation_id
  for update;
  if not found or v_run.status not in ('queued', 'running') or p_seq <> v_run.seq then
    return jsonb_build_object('run_status', coalesce(v_run.status, 'missing'));
  end if;
  if coalesce(p_systemic, false) then
    perform private.finish_place_sweep_run(p_run_id, 'failed', v_reason);
    return jsonb_build_object('run_status', 'failed');
  end if;
  select * into v_cell from public.place_sweep_cells c
  where c.run_id = p_run_id and c.status = 'running' and c.job_id = p_job_id
  for update;
  if not found then
    select * into v_cell from public.place_sweep_cells c
    where c.run_id = p_run_id and c.status = 'pending'
    order by c.id limit 1
    for update;
  end if;
  if found then
    update public.place_sweep_cells set status = 'failed', updated_at = now() where id = v_cell.id;
  end if;
  update public.place_sweep_runs set cells_failed = cells_failed + 1, cost_micros = private.place_sweep_spend(p_run_id)
  where id = p_run_id
  returning * into v_run;
  if v_run.cells_failed > 20 then
    perform private.finish_place_sweep_run(p_run_id, 'failed', 'More than 20 boxes failed. Last error: ' || v_reason);
    return jsonb_build_object('run_status', 'failed');
  end if;
  if not exists (select 1 from public.place_sweep_cells c where c.run_id = p_run_id and c.status = 'pending') then
    perform private.finish_place_sweep_run(p_run_id, 'completed');
    return jsonb_build_object('run_status', 'completed');
  end if;
  perform private.enqueue_place_sweep(p_run_id);
  return jsonb_build_object('run_status', v_run.status);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Maintenance: flag retention, old sweep cells, orphaned sweeps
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
  v_flags int;
  v_sweep_cells int;
  v_sweeps int;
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

  -- Low-rated flags: licence retention. Place IDs themselves are kept.
  delete from public.place_rating_flags where retain_until < now();
  get diagnostics v_flags = row_count;

  delete from public.place_sweep_cells c
  using public.place_sweep_runs run
  where run.id = c.run_id and run.status in ('completed', 'failed', 'cancelled')
    and run.finished_at < now() - interval '30 days';
  get diagnostics v_sweep_cells = row_count;

  v_sweeps := private.fail_orphaned_place_sweeps();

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
    'imports_abandoned', v_imports, 'place_links_failed', v_links,
    'rating_flags_expired', v_flags, 'sweep_cells_deleted', v_sweep_cells, 'place_sweeps_failed', v_sweeps
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.place_sweep_runs enable row level security;
alter table public.place_sweep_cells enable row level security;
alter table public.known_places enable row level security;
alter table public.place_rating_flags enable row level security;

create policy place_sweep_runs_read on public.place_sweep_runs
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy place_sweep_cells_read on public.place_sweep_cells
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy known_places_read on public.known_places
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));
create policy place_rating_flags_read on public.place_rating_flags
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('discovery.read')));

grant select on public.place_sweep_runs, public.place_sweep_cells, public.known_places, public.place_rating_flags to authenticated;
grant all on public.place_sweep_runs, public.place_sweep_cells, public.known_places, public.place_rating_flags to service_role;

revoke execute on function
  public.start_place_sweep(uuid, uuid, text, text, text[], numeric, bigint),
  public.cancel_place_sweep(uuid, text),
  public.place_live_begin(uuid, text),
  public.get_place_sweep_summary(uuid),
  public.place_sweep_begin(uuid, int, uuid, uuid),
  public.place_sweep_record(uuid, int, uuid, uuid, bigint, int, jsonb, boolean),
  public.place_sweep_fail_cell(uuid, int, uuid, uuid, text, boolean)
from public, anon;

grant execute on function
  public.start_place_sweep(uuid, uuid, text, text, text[], numeric, bigint),
  public.cancel_place_sweep(uuid, text),
  public.place_live_begin(uuid, text),
  public.get_place_sweep_summary(uuid)
to authenticated;

revoke execute on function
  public.place_sweep_begin(uuid, int, uuid, uuid),
  public.place_sweep_record(uuid, int, uuid, uuid, bigint, int, jsonb, boolean),
  public.place_sweep_fail_cell(uuid, int, uuid, uuid, text, boolean)
from authenticated;

grant execute on function
  public.place_sweep_begin(uuid, int, uuid, uuid),
  public.place_sweep_record(uuid, int, uuid, uuid, bigint, int, jsonb, boolean),
  public.place_sweep_fail_cell(uuid, int, uuid, uuid, text, boolean)
to service_role;
