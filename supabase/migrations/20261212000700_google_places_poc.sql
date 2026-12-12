-- =============================================================================
-- Google place IDs and live listings (Perth data POC, steps 2, 3 and 5)
--
-- What Google's terms allow us to keep is narrow: place IDs may be stored
-- indefinitely; everything else (names, ratings, reviews, addresses) may be
-- shown to staff with attribution but not stored. So:
--
--   find_place_ids     Text Search returning place IDs only (Google's free
--                      "IDs Only" SKU). Candidates for a CRM business.
--   check_place_match  Checks one candidate against the business's own
--                      address. The adapter compares in memory and returns
--                      only a verdict and derived yes/no checks; Google's
--                      address and location never reach the database.
--   get_live_listing   Rating, review count and up to 5 reviews, fetched when
--                      a person asks, shown with attribution, never stored.
--   count_places       Counts of listings for the market map (next migration).
--
-- Linking runs one job per business. A provider whose licence does not let
-- us store place IDs cannot link (fail closed), and a synthetic provider
-- links only synthetic businesses (and a real one only real businesses), so
-- invented IDs never attach to real records.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Capabilities
-- -----------------------------------------------------------------------------
alter table public.provider_capabilities drop constraint provider_capabilities_capability_check;
alter table public.provider_capabilities add constraint provider_capabilities_capability_check check (capability in (
  'search_businesses', 'get_business_details', 'get_business_locations', 'get_business_contacts',
  'get_business_reviews', 'get_review_status', 'get_business_rating', 'get_review_count',
  'refresh_business', 'get_provider_usage', 'get_provider_health',
  'find_place_ids', 'check_place_match', 'get_live_listing', 'count_places'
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
    ('count_places', 15000::bigint, 2592000)
  ) as c(capability, mock_cost, freshness);
$$;

-- Existing configurations get the new capabilities (disabled unless mock);
-- upsert_provider_config rejects capabilities a configuration lacks.
insert into public.provider_capabilities (
  provider_config_id, organisation_id, capability, is_enabled, cost_micros_per_request,
  permitted_uses, may_store, retention_days, freshness_seconds
)
select c.id, c.organisation_id, d.capability, d.is_enabled, d.cost_micros_per_request,
       d.permitted_uses, d.may_store, d.retention_days, d.freshness_seconds
from public.provider_configs c
cross join lateral private.default_provider_capabilities(c.kind) d
where d.capability in ('find_place_ids', 'check_place_match', 'get_live_listing', 'count_places')
on conflict do nothing;

-- The adapter needs the endpoint and how to authenticate (never the secret).
create or replace function private.provider_runtime(p_cfg public.provider_configs)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_cfg.id, 'key', p_cfg.key, 'name', p_cfg.name, 'kind', p_cfg.kind,
    'timeout_ms', p_cfg.timeout_ms, 'mock_settings', p_cfg.mock_settings,
    'is_synthetic', p_cfg.is_synthetic, 'store_place_ids', p_cfg.store_place_ids,
    'base_url', p_cfg.base_url, 'auth_type', p_cfg.auth_type, 'auth_param_name', p_cfg.auth_param_name
  );
$$;

-- -----------------------------------------------------------------------------
-- 2. Live credentials (service only)
-- -----------------------------------------------------------------------------
-- Hands a live adapter its credential for one provider request that is
-- pending right now, only when the organisation runs live and the
-- configuration is an approved HTTP provider. Simulation never reaches it.
create function public.provider_live_credential(p_request_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.provider_requests%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_mode text;
  v_secret text;
begin
  select * into v_req from public.provider_requests r where r.id = p_request_id;
  if not found or v_req.status <> 'pending' or v_req.requested_at < now() - interval '2 minutes' then
    raise exception 'No pending provider request %.', p_request_id using errcode = 'P0002';
  end if;
  select * into v_cfg from public.provider_configs c where c.id = v_req.provider_config_id;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_req.organisation_id;
  if v_mode is distinct from 'live' then
    raise exception 'Credentials are only released in live mode.' using errcode = '42501';
  end if;
  if v_cfg.kind <> 'http' or v_cfg.status <> 'approved' or v_cfg.credential_secret_id is null then
    raise exception 'Provider "%" is not an approved HTTP provider with a credential.', v_cfg.name using errcode = '42501';
  end if;
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.id = v_cfg.credential_secret_id;
  if v_secret is null then
    raise exception 'The credential for "%" could not be read.', v_cfg.name using errcode = 'P0002';
  end if;
  return jsonb_build_object('secret', v_secret, 'auth_type', v_cfg.auth_type, 'auth_param_name', v_cfg.auth_param_name);
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Place links
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'place_link',
  'Linking a CRM business to its Google place ID.',
  array['queued'],
  array[]::text[],
  array[
    ['queued', 'linked'], ['queued', 'uncertain'], ['queued', 'no_match'], ['queued', 'failed'],
    ['uncertain', 'linked'], ['uncertain', 'rejected'], ['uncertain', 'queued'],
    ['linked', 'rejected'], ['linked', 'queued'],
    ['no_match', 'queued'], ['failed', 'queued'], ['rejected', 'queued']
  ]
);

create table public.business_place_links (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  provider_key text,
  status text not null default 'queued',
  -- The linked place (linked) or the suggested one (uncertain). Place IDs
  -- are the one Google value that may be stored indefinitely.
  place_id text check (place_id is null or char_length(place_id) between 1 and 300),
  candidate_place_ids text[] not null default '{}'::text[] check (cardinality(candidate_place_ids) <= 5),
  candidates_checked int not null default 0 check (candidates_checked between 0 and 5),
  -- Our own derived checks only: {verdict, same_postcode, same_street_number, distance_band}.
  match_checks jsonb check (match_checks is null or jsonb_typeof(match_checks) = 'object'),
  note text check (note is null or char_length(note) <= 500),
  current_job_id uuid,
  run_count int not null default 0,
  is_synthetic boolean not null default false,
  requested_by uuid references public.profiles (id) on delete set null,
  resolved_by uuid references public.profiles (id) on delete set null,
  correlation_id uuid not null default gen_random_uuid(),
  checked_at timestamptz,
  resolved_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('linked', 'uncertain') or place_id is not null)
);

create index business_place_links_org_idx on public.business_place_links (organisation_id, status);

create trigger business_place_links_state_machine
  before insert or update of status on public.business_place_links
  for each row execute function private.enforce_state_machine('place_link');

create trigger business_place_links_set_updated_at
  before update on public.business_place_links
  for each row execute function private.set_updated_at();

insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('business.place_links_requested', 1, 'organisation', 'Staff asked for businesses to be linked to their Google place IDs.', true),
  ('business.place_link_finished', 1, 'business', 'A place-ID lookup for a business finished (linked, uncertain, no match or failed).', false),
  ('business.place_link_resolved', 1, 'business', 'A person confirmed or rejected a business''s Google place link.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'place.link_business',
  'Finds a business''s Google place ID: an ID-only text search, then an address check of the top candidates.',
  'business', 'jobs_bulk', 5, 15, 900, 90, '{all_automation,provider_calls}', null
);

-- The provider used to link: approved, both linking capabilities enabled
-- with discovery permitted, place IDs storable, and synthetic exactly when
-- the business is.
create function private.place_link_provider(p_organisation_id uuid, p_is_synthetic boolean)
returns public.provider_configs
language sql
stable
security definer
set search_path = ''
as $$
  select c.* from public.provider_configs c
  where c.organisation_id = p_organisation_id and c.status = 'approved' and c.store_place_ids
    and c.is_synthetic = coalesce(p_is_synthetic, false)
    and (select count(*) from public.provider_capabilities pc
         where pc.provider_config_id = c.id and pc.capability in ('find_place_ids', 'check_place_match')
           and pc.is_enabled and 'discovery' = any (pc.permitted_uses)) = 2
  order by c.priority, c.key
  limit 1;
$$;

-- Queues one business. Returns queued | already_queued | already_linked | not_eligible.
create function private.queue_place_link(
  p_business_id uuid, p_cfg public.provider_configs, p_actor uuid, p_relink boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_link public.business_place_links%rowtype;
  v_job uuid;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found or v_b.status <> 'active' or v_b.is_synthetic <> p_cfg.is_synthetic then
    return 'not_eligible';
  end if;
  select * into v_link from public.business_place_links l where l.business_id = p_business_id for update;
  if found then
    if v_link.status = 'queued' then
      return 'already_queued';
    end if;
    if v_link.status = 'linked' and not coalesce(p_relink, false) then
      return 'already_linked';
    end if;
    update public.business_place_links set
      status = 'queued', provider_config_id = p_cfg.id, provider_key = p_cfg.key, place_id = null,
      candidate_place_ids = '{}', candidates_checked = 0, match_checks = null, note = null,
      run_count = run_count + 1, requested_by = p_actor, is_synthetic = v_b.is_synthetic
    where business_id = p_business_id
    returning * into v_link;
  else
    insert into public.business_place_links (
      business_id, organisation_id, provider_config_id, provider_key, status, run_count, is_synthetic, requested_by
    ) values (
      p_business_id, v_b.organisation_id, p_cfg.id, p_cfg.key, 'queued', 1, v_b.is_synthetic, p_actor
    )
    returning * into v_link;
  end if;
  v_job := private.create_job(
    v_b.organisation_id, 'place.link_business', jsonb_build_object('business_id', p_business_id),
    'place_link:' || p_business_id::text || ':' || v_link.run_count::text, v_link.correlation_id,
    null, 0, null, v_b.is_synthetic
  );
  update public.business_place_links set current_job_id = v_job where business_id = p_business_id;
  return 'queued';
end;
$$;

create function private.finish_place_link(
  p_business_id uuid, p_status text, p_place_id text, p_checks jsonb, p_note text
)
returns public.business_place_links
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.business_place_links%rowtype;
  v_status text := p_status;
  v_note text := p_note;
  v_holder uuid;
begin
  select * into v_link from public.business_place_links l where l.business_id = p_business_id for update;
  -- A place already linked to another record is a likely duplicate: a person decides.
  if v_status = 'linked' then
    select i.business_id into v_holder from public.business_identifiers i
    where i.organisation_id = v_link.organisation_id and i.kind = 'place_id' and i.namespace = '' and i.value = p_place_id;
    if v_holder is not null and v_holder <> p_business_id then
      v_status := 'uncertain';
      v_note := 'This Google listing is already linked to another business; the two may be duplicates.';
    elsif v_holder is null then
      perform private.add_business_identifier(v_link.organisation_id, p_business_id, 'place_id', '', p_place_id,
                                              'discovery', 'place_text_search', 1);
    end if;
  end if;
  update public.business_place_links set
    status = v_status, place_id = case when v_status in ('linked', 'uncertain') then p_place_id end,
    match_checks = p_checks, note = left(v_note, 500), checked_at = now(), current_job_id = null
  where business_id = p_business_id
  returning * into v_link;
  perform private.publish_event(
    v_link.organisation_id, 'business.place_link_finished', 'business', p_business_id,
    jsonb_build_object('status', v_link.status, 'provider_key', v_link.provider_key,
                       'candidates', cardinality(v_link.candidate_place_ids)),
    'business.place_link_finished:' || p_business_id::text || ':' || v_link.run_count::text, 'automation', null,
    'discovery', v_link.correlation_id, null, null, null, v_link.is_synthetic
  );
  return v_link;
end;
$$;

-- Opens the provider request for the link's next step: an ID-only search,
-- or the address check of the next candidate.
create function private.place_link_next_call(
  p_link public.business_place_links, p_job_id uuid, p_lease_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_step text;
  v_capability text;
  v_place text;
  v_decision jsonb;
  v_mode text;
  v_row public.business_place_links%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_link.business_id;
  if cardinality(p_link.candidate_place_ids) = 0 then
    v_step := 'find';
    v_capability := 'find_place_ids';
  else
    v_step := 'check';
    v_capability := 'check_place_match';
    v_place := p_link.candidate_place_ids[p_link.candidates_checked + 1];
  end if;
  v_decision := private.provider_call_begin(
    p_link.organisation_id, p_link.provider_config_id, v_capability, 'discovery', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':place_' || v_step || ':' || p_link.candidates_checked::text,
    null, p_link.business_id
  );
  if v_decision ->> 'decision' = 'reject' then
    v_row := private.finish_place_link(p_link.business_id, 'failed', null, null, v_decision ->> 'message');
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
  select o.execution_mode into v_mode from public.organisations o where o.id = p_link.organisation_id;
  return jsonb_build_object(
    'action', 'call',
    'step', v_step,
    'request_id', (v_decision ->> 'request_id')::bigint,
    'place_id', v_place,
    'business', jsonb_build_object(
      'name', v_b.display_name, 'street', v_b.street, 'suburb', v_b.suburb, 'state', v_b.state,
      'postcode', v_b.postcode, 'latitude', v_b.latitude, 'longitude', v_b.longitude
    ),
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', p_link.is_synthetic
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Worker RPCs (service only)
-- -----------------------------------------------------------------------------
create function public.place_link_begin(p_business_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_link public.business_place_links%rowtype;
  v_b public.businesses%rowtype;
  v_existing text;
begin
  select * into v_link from public.business_place_links l
  where l.business_id = p_business_id and l.organisation_id = v_job.organisation_id
  for update;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'link_not_found');
  end if;
  if v_link.status <> 'queued' then
    return jsonb_build_object('action', 'skip', 'reason', 'link_' || v_link.status);
  end if;
  select * into v_b from public.businesses b where b.id = p_business_id;
  if v_b.status is distinct from 'active' then
    perform private.finish_place_link(p_business_id, 'failed', null, null, 'The business is no longer active.');
    return jsonb_build_object('action', 'skip', 'reason', 'business_not_active');
  end if;
  -- Already known (for example from a provider that returned it): no call needed.
  select i.value into v_existing from public.business_identifiers i
  where i.business_id = p_business_id and i.kind = 'place_id' and i.namespace = ''
  order by i.id limit 1;
  if v_existing is not null then
    perform private.finish_place_link(p_business_id, 'linked', v_existing, jsonb_build_object('verdict', 'existing'), null);
    return jsonb_build_object('action', 'skip', 'reason', 'already_known');
  end if;
  if v_link.provider_config_id is null then
    perform private.finish_place_link(p_business_id, 'failed', null, null, 'The provider configuration no longer exists.');
    return jsonb_build_object('action', 'stop', 'reason', 'provider_missing', 'message', 'The provider configuration no longer exists.');
  end if;
  return private.place_link_next_call(v_link, p_job_id, p_lease_token);
end;
$$;

-- Records a successful step and returns the next one ({action: call|done|defer|stop}).
create function public.place_link_record(
  p_business_id uuid, p_job_id uuid, p_lease_token uuid, p_request_id bigint, p_step text,
  p_latency_ms int, p_result jsonb, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_link public.business_place_links%rowtype;
  v_req public.provider_requests%rowtype;
  v_ids text[];
  v_verdict text;
  v_checks jsonb;
  v_place text;
  v_expected text;
begin
  select * into v_link from public.business_place_links l
  where l.business_id = p_business_id and l.organisation_id = v_job.organisation_id
  for update;
  if not found or v_link.status <> 'queued' then
    return jsonb_build_object('action', 'done', 'status', coalesce(v_link.status, 'missing'), 'duplicate', true);
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.job_id = p_job_id and r.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_expected := case p_step when 'find' then 'find_place_ids' when 'check' then 'check_place_match' end;
  if v_expected is null or v_req.capability <> v_expected then
    raise exception 'Step "%" does not match provider request %.', p_step, p_request_id using errcode = '22023';
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('action', 'done', 'status', v_link.status, 'duplicate', true);
  end if;

  if p_step = 'find' then
    if jsonb_typeof(p_result -> 'place_ids') <> 'array' then
      raise exception 'The search result must list place IDs.' using errcode = '22023';
    end if;
    select coalesce(array_agg(x order by ord), '{}') into v_ids
    from (select distinct on (x) x, ord
          from jsonb_array_elements_text(p_result -> 'place_ids') with ordinality as e(x, ord)
          where x ~ '^[A-Za-z0-9_-]+$' and length(x) <= 300
          order by x, ord) ids;
    v_ids := v_ids[1:5];
    perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, cardinality(v_ids), 'complete', null, p_is_synthetic);
    if cardinality(v_ids) = 0 then
      perform private.finish_place_link(p_business_id, 'no_match', null, jsonb_build_object('verdict', 'no_candidates'), null);
      return jsonb_build_object('action', 'done', 'status', 'no_match');
    end if;
    update public.business_place_links set candidate_place_ids = v_ids, candidates_checked = 0
    where business_id = p_business_id
    returning * into v_link;
    return private.place_link_next_call(v_link, p_job_id, p_lease_token);
  end if;

  if p_step <> 'check' then
    raise exception 'Unknown place-link step "%".', p_step using errcode = '22023';
  end if;
  v_verdict := p_result ->> 'verdict';
  if v_verdict is null or v_verdict not in ('match', 'mismatch', 'unsure') then
    raise exception 'The address check must return match, mismatch or unsure.' using errcode = '22023';
  end if;
  perform private.provider_call_finish(p_request_id, 'ok', null, p_latency_ms, 1, 'complete', null, p_is_synthetic);
  v_place := v_link.candidate_place_ids[v_link.candidates_checked + 1];
  -- Only our own yes/no checks are kept, never the provider's address.
  v_checks := jsonb_strip_nulls(jsonb_build_object(
    'verdict', v_verdict,
    'candidate', v_link.candidates_checked + 1,
    'same_postcode', case when jsonb_typeof(p_result -> 'same_postcode') = 'boolean' then p_result -> 'same_postcode' end,
    'same_street_number', case when jsonb_typeof(p_result -> 'same_street_number') = 'boolean' then p_result -> 'same_street_number' end,
    'same_street', case when jsonb_typeof(p_result -> 'same_street') = 'boolean' then p_result -> 'same_street' end,
    'distance_band', case when p_result ->> 'distance_band' in ('under_100m', 'under_500m', 'over_500m')
                          then p_result -> 'distance_band' end
  ));
  -- Every check counts, whatever its verdict.
  update public.business_place_links set candidates_checked = candidates_checked + 1, match_checks = v_checks
  where business_id = p_business_id
  returning * into v_link;
  if v_verdict = 'match' then
    perform private.finish_place_link(p_business_id, 'linked', v_place, v_checks, null);
    return jsonb_build_object('action', 'done', 'status', 'linked');
  end if;
  if v_verdict = 'unsure' then
    perform private.finish_place_link(p_business_id, 'uncertain', v_place, v_checks,
      'The best Google candidate only partly matches the address on record. Check it on Google Maps.');
    return jsonb_build_object('action', 'done', 'status', 'uncertain');
  end if;
  -- Mismatch: try the next candidate (at most two are checked).
  if v_link.candidates_checked >= least(2, cardinality(v_link.candidate_place_ids)) then
    perform private.finish_place_link(p_business_id, 'no_match', null, v_checks, null);
    return jsonb_build_object('action', 'done', 'status', 'no_match');
  end if;
  return private.place_link_next_call(v_link, p_job_id, p_lease_token);
end;
$$;

create function public.place_link_fail(p_business_id uuid, p_job_id uuid, p_lease_token uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
begin
  if exists (select 1 from public.business_place_links l
             where l.business_id = p_business_id and l.organisation_id = v_job.organisation_id and l.status = 'queued') then
    perform private.finish_place_link(p_business_id, 'failed', null, null,
                                      coalesce(left(nullif(trim(p_reason), ''), 400), 'The lookup failed.'));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Staff RPCs
-- -----------------------------------------------------------------------------
-- Bulk: active businesses matching the filters, not linked yet (or, with
-- retry, also those that found no match or failed). At most 500 per request.
create function public.request_place_links(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'businesses.manage');
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_from text := nullif(v_filters ->> 'postcode_from', '');
  v_to text := nullif(v_filters ->> 'postcode_to', '');
  v_synthetic boolean;
  v_retry boolean;
  v_cfg public.provider_configs%rowtype;
  v_business uuid;
  v_outcome text;
  v_counts jsonb := jsonb_build_object('queued', 0, 'already_queued', 0, 'already_linked', 0, 'not_eligible', 0);
  v_considered int := 0;
begin
  begin
    v_synthetic := coalesce((v_filters ->> 'synthetic')::boolean, false);
    v_retry := coalesce((v_filters ->> 'retry_unmatched')::boolean, false);
  exception when invalid_text_representation then
    raise exception 'Unknown place-link filter.' using errcode = '22023';
  end;
  if (v_state is not null and not exists (select 1 from public.au_states s where s.code = v_state))
     or (v_industry is not null and not exists (select 1 from public.industries i where i.key = v_industry))
     or (v_from is not null and v_from !~ '^[0-9]{4}$') or (v_to is not null and v_to !~ '^[0-9]{4}$') then
    raise exception 'Unknown place-link filter.' using errcode = '22023';
  end if;
  v_cfg := private.place_link_provider(p_organisation_id, v_synthetic);
  if v_cfg.id is null then
    raise exception '%', case when v_synthetic
      then 'No approved test provider can find place IDs (find place IDs and check place match, with discovery permitted and place IDs storable).'
      else 'No approved provider can find place IDs for real businesses. Linking needs an approved live provider whose licence allows storing place IDs.'
    end using errcode = '23514';
  end if;

  for v_business in
    select b.id from public.businesses b
    left join public.business_place_links l on l.business_id = b.id
    where b.organisation_id = p_organisation_id and b.status = 'active' and b.is_synthetic = v_synthetic
      and (v_state is null or b.state = v_state)
      and (v_industry is null or b.industry_key = v_industry)
      and (v_from is null or b.postcode >= v_from)
      and (v_to is null or b.postcode <= v_to)
      and (l.business_id is null or (v_retry and l.status in ('no_match', 'failed')))
      and not exists (select 1 from public.business_identifiers i
                      where i.business_id = b.id and i.kind = 'place_id' and i.namespace = '')
    order by b.created_at, b.id
    limit v_limit
  loop
    v_outcome := private.queue_place_link(v_business, v_cfg, v_user, false);
    v_counts := jsonb_set(v_counts, array[v_outcome], to_jsonb((v_counts ->> v_outcome)::int + 1));
    v_considered := v_considered + 1;
  end loop;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'business.place_links_requested', 'organisation', p_organisation_id::text,
    null, null, jsonb_build_object('filters', v_filters, 'limit', v_limit, 'considered', v_considered,
                                   'provider_key', v_cfg.key) || v_counts,
    null, 'discovery'
  );
  if (v_counts ->> 'queued')::int > 0 then
    perform private.publish_event(
      p_organisation_id, 'business.place_links_requested', 'organisation', p_organisation_id,
      jsonb_build_object('provider_key', v_cfg.key, 'queued', (v_counts ->> 'queued')::int, 'considered', v_considered),
      'business.place_links_requested:' || gen_random_uuid()::text, 'user', v_user::text, 'discovery',
      null, null, null, null, v_synthetic
    );
  end if;
  return v_counts || jsonb_build_object('considered', v_considered, 'provider_key', v_cfg.key);
end;
$$;

create function public.request_place_link(p_business_id uuid, p_relink boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_cfg public.provider_configs%rowtype;
  v_outcome text;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'businesses.manage');
  v_cfg := private.place_link_provider(v_b.organisation_id, v_b.is_synthetic);
  if v_cfg.id is null then
    raise exception 'No approved provider can find place IDs for this business.' using errcode = '23514';
  end if;
  if coalesce(p_relink, false) then
    -- A re-check replaces the stored place ID only once the new lookup links.
    delete from public.business_identifiers i
    where i.business_id = p_business_id and i.kind = 'place_id' and i.namespace = '' and i.source = 'discovery'
      and i.match_rule = 'place_text_search';
  end if;
  v_outcome := private.queue_place_link(p_business_id, v_cfg, v_user, p_relink);
  if v_outcome = 'not_eligible' then
    raise exception 'Only active businesses can be linked.' using errcode = '23514';
  end if;
  if v_outcome = 'queued' then
    perform private.write_audit(
      v_b.organisation_id, 'user', v_user::text, 'business.place_link_requested', 'business', p_business_id::text,
      null, null, jsonb_build_object('provider_key', v_cfg.key, 'relink', coalesce(p_relink, false)), null, 'discovery'
    );
    perform private.publish_event(
      v_b.organisation_id, 'business.place_links_requested', 'organisation', v_b.organisation_id,
      jsonb_build_object('provider_key', v_cfg.key, 'queued', 1, 'considered', 1),
      'business.place_links_requested:' || gen_random_uuid()::text, 'user', v_user::text, 'discovery',
      null, null, null, null, v_b.is_synthetic
    );
  end if;
  return jsonb_build_object('outcome', v_outcome);
end;
$$;

-- A person confirms the suggested place (uncertain -> linked) or rejects a
-- suggested or linked place (-> rejected, and the place ID is removed).
create function public.resolve_place_link(p_business_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.business_place_links%rowtype;
  v_user uuid;
  v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 500);
  v_holder uuid;
begin
  select * into v_link from public.business_place_links l where l.business_id = p_business_id for update;
  if not found then
    raise exception 'This business has no Google link to review.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_link.organisation_id, 'businesses.manage');
  if p_decision is null or p_decision not in ('confirm', 'reject') then
    raise exception 'Choose confirm or reject.' using errcode = '22023';
  end if;
  if p_decision = 'confirm' then
    if v_link.status <> 'uncertain' then
      raise exception 'Only an uncertain match can be confirmed.' using errcode = '23514';
    end if;
    select i.business_id into v_holder from public.business_identifiers i
    where i.organisation_id = v_link.organisation_id and i.kind = 'place_id' and i.namespace = '' and i.value = v_link.place_id;
    if v_holder is not null and v_holder <> p_business_id then
      raise exception 'That Google listing is linked to another business. Merge the duplicates first.' using errcode = '23514';
    end if;
    perform private.add_business_identifier(v_link.organisation_id, p_business_id, 'place_id', '', v_link.place_id,
                                            'manual', 'staff_confirmed', 1);
    update public.business_place_links set status = 'linked', resolved_by = v_user, resolved_at = now(),
      note = coalesce(v_note, note)
    where business_id = p_business_id
    returning * into v_link;
  else
    if v_link.status not in ('uncertain', 'linked') then
      raise exception 'Only a linked or uncertain match can be rejected.' using errcode = '23514';
    end if;
    if v_note is null then
      raise exception 'Say why the match is wrong.' using errcode = '22023';
    end if;
    delete from public.business_identifiers i
    where i.business_id = p_business_id and i.kind = 'place_id' and i.namespace = '' and i.value = v_link.place_id;
    update public.business_place_links set status = 'rejected', place_id = null, resolved_by = v_user,
      resolved_at = now(), note = v_note
    where business_id = p_business_id
    returning * into v_link;
  end if;

  perform private.write_audit(
    v_link.organisation_id, 'user', v_user::text, 'business.place_link_resolved', 'business', p_business_id::text,
    v_note, null, jsonb_build_object('decision', p_decision, 'status', v_link.status), v_link.correlation_id, 'discovery'
  );
  perform private.publish_event(
    v_link.organisation_id, 'business.place_link_resolved', 'business', p_business_id,
    jsonb_build_object('decision', p_decision),
    'business.place_link_resolved:' || p_business_id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'discovery', v_link.correlation_id, null, null, null, v_link.is_synthetic
  );
  return jsonb_build_object('status', v_link.status);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Live listing: shown when a person asks, never stored
-- -----------------------------------------------------------------------------
create function public.live_listing_begin(p_business_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_place text;
  v_cfg public.provider_configs%rowtype;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_b.organisation_id, 'reviews.read');
  select i.value into v_place from public.business_identifiers i
  where i.business_id = p_business_id and i.kind = 'place_id' and i.namespace = ''
  order by i.id limit 1;
  if v_place is null then
    raise exception 'Link this business to its Google listing first.' using errcode = '23514';
  end if;
  select c.* into v_cfg from public.provider_configs c
  where c.organisation_id = v_b.organisation_id and c.status = 'approved' and c.is_synthetic = v_b.is_synthetic
    and exists (select 1 from public.provider_capabilities pc
                where pc.provider_config_id = c.id and pc.capability = 'get_live_listing' and pc.is_enabled
                  and 'display' = any (pc.permitted_uses))
  order by c.priority, c.key
  limit 1;
  if v_cfg.id is null then
    raise exception 'No approved provider can show live listings for this business.' using errcode = '23514';
  end if;
  v_decision := private.provider_call_begin(
    v_b.organisation_id, v_cfg.id, 'get_live_listing', 'display', null,
    'live_listing:' || p_business_id::text || ':' || gen_random_uuid()::text, null, p_business_id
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
  select o.execution_mode into v_mode from public.organisations o where o.id = v_b.organisation_id;
  return jsonb_build_object(
    'action', 'call',
    'request_id', (v_decision ->> 'request_id')::bigint,
    'place_id', v_place,
    'business', jsonb_build_object('name', v_b.display_name, 'suburb', v_b.suburb, 'postcode', v_b.postcode),
    'provider', v_decision -> 'provider',
    'execution_mode', v_mode,
    'is_synthetic', v_b.is_synthetic or v_cfg.is_synthetic
  );
end;
$$;

-- Records the outcome of a live-listing call (usage and cost only).
create function public.live_listing_finish(
  p_request_id bigint, p_outcome text, p_http_status int, p_latency_ms int, p_items int, p_error text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.provider_requests%rowtype;
begin
  select * into v_req from public.provider_requests r where r.id = p_request_id;
  if not found or v_req.capability <> 'get_live_listing' or v_req.job_id is not null then
    raise exception 'Live-listing request not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_req.organisation_id, 'reviews.read');
  if p_outcome is null or p_outcome not in ('ok', 'not_found', 'rate_limited', 'error', 'timeout', 'auth_failed', 'invalid_response', 'not_sent') then
    raise exception 'Unknown outcome "%".', p_outcome using errcode = '22023';
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('duplicate', true, 'status', v_req.status);
  end if;
  return private.provider_call_finish(
    p_request_id, p_outcome, p_http_status, p_latency_ms, greatest(coalesce(p_items, 0), 0),
    case when p_outcome = 'ok' then 'sample' end, left(p_error, 500), v_req.is_synthetic
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.business_place_links enable row level security;

create policy business_place_links_read on public.business_place_links
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));

grant select on public.business_place_links to authenticated;
grant all on public.business_place_links to service_role;

revoke execute on function
  public.provider_live_credential(bigint),
  public.place_link_begin(uuid, uuid, uuid),
  public.place_link_record(uuid, uuid, uuid, bigint, text, int, jsonb, boolean),
  public.place_link_fail(uuid, uuid, uuid, text),
  public.request_place_links(uuid, jsonb, int),
  public.request_place_link(uuid, boolean),
  public.resolve_place_link(uuid, text, text),
  public.live_listing_begin(uuid),
  public.live_listing_finish(bigint, text, int, int, int, text)
from public, anon;

grant execute on function
  public.request_place_links(uuid, jsonb, int),
  public.request_place_link(uuid, boolean),
  public.resolve_place_link(uuid, text, text),
  public.live_listing_begin(uuid),
  public.live_listing_finish(bigint, text, int, int, int, text)
to authenticated;

revoke execute on function
  public.provider_live_credential(bigint),
  public.place_link_begin(uuid, uuid, uuid),
  public.place_link_record(uuid, uuid, uuid, bigint, text, int, jsonb, boolean),
  public.place_link_fail(uuid, uuid, uuid, text)
from authenticated;

grant execute on function
  public.provider_live_credential(bigint),
  public.place_link_begin(uuid, uuid, uuid),
  public.place_link_record(uuid, uuid, uuid, bigint, text, int, jsonb, boolean),
  public.place_link_fail(uuid, uuid, uuid, text)
to service_role;
