-- =============================================================================
-- Phase 2 (1 of 3): external business-data providers.
--
-- Provider configurations, the capability registry, approved destinations,
-- the usage log and the guarded call path that every provider request runs
-- through (docs/PROVIDER_INTERFACE.md §5):
--
--   private.provider_call_begin()   configuration status, licence (intended
--       use), request rate, daily request limit, concurrency, daily and monthly
--       spending limits and the provider's circuit breaker; then a 'pending'
--       usage row that reserves the estimated cost.
--   private.provider_call_finish()  outcome, actual cost (cost_events, AUD
--       micros) and the circuit breaker result.
--
-- No live adapter exists. In simulation every configuration resolves to the
-- deterministic mock provider (src/lib/providers/registry.ts), and an HTTP
-- configuration without an installed adapter fails closed in live mode.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions (mirrored in src/lib/auth/permissions.ts)
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('businesses.read', 'data', 'View businesses, identifiers, locations, provider snapshots and duplicate candidates.', false),
  ('businesses.manage', 'data', 'Merge businesses, resolve duplicate candidates and request provider refreshes.', false),
  ('discovery.read', 'data', 'View discovery campaigns and runs, geographic coverage, and provider usage, health and spend.', false),
  ('discovery.manage', 'data', 'Create, change, activate, run, pause and cancel discovery campaigns.', true),
  ('providers.manage', 'administration', 'Configure, approve and suspend data providers and set their credentials. Owners also approve destinations.', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin')
  and p.key in ('businesses.read', 'businesses.manage', 'discovery.read', 'discovery.manage', 'providers.manage');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'businesses.read'), ('operations', 'businesses.manage'),
  ('operations', 'discovery.read'), ('operations', 'discovery.manage'),
  ('finance', 'businesses.read'), ('finance', 'discovery.read'),
  ('sales', 'businesses.read'), ('sales', 'discovery.read'),
  ('analyst', 'businesses.read'), ('analyst', 'discovery.read'),
  ('viewer', 'businesses.read');

-- -----------------------------------------------------------------------------
-- 2. Reference data (mirrored in src/lib/discovery/reference.ts)
-- -----------------------------------------------------------------------------
create table public.au_states (
  code text primary key check (code ~ '^[A-Z]{2,3}$'),
  name text not null,
  capital text not null,
  sort_order int not null unique
);

insert into public.au_states (code, name, capital, sort_order) values
  ('NSW', 'New South Wales', 'Sydney', 1),
  ('VIC', 'Victoria', 'Melbourne', 2),
  ('QLD', 'Queensland', 'Brisbane', 3),
  ('WA', 'Western Australia', 'Perth', 4),
  ('SA', 'South Australia', 'Adelaide', 5),
  ('TAS', 'Tasmania', 'Hobart', 6),
  ('ACT', 'Australian Capital Territory', 'Canberra', 7),
  ('NT', 'Northern Territory', 'Darwin', 8);

create table public.industries (
  key text primary key check (key ~ '^[a-z][a-z_]*$'),
  name text not null,
  description text not null,
  sort_order int not null unique
);

insert into public.industries (key, name, description, sort_order) values
  ('automotive', 'Automotive', 'Mechanics, smash repairs, tyres, dealers and detailing.', 1),
  ('restaurants', 'Restaurants', 'Restaurants, takeaway and dining.', 2),
  ('cafes', 'Cafes', 'Cafes, bakeries and coffee shops.', 3),
  ('accommodation', 'Accommodation', 'Hotels, motels, B&Bs and holiday parks.', 4),
  ('real_estate', 'Real estate', 'Sales and property management agencies.', 5),
  ('electrical', 'Electrical contractors', 'Electricians, solar and data cabling.', 6),
  ('plumbing', 'Plumbing', 'Plumbers, gasfitters and drainers.', 7),
  ('building', 'Building and construction', 'Builders, renovators and carpenters.', 8),
  ('cleaning', 'Cleaning', 'Domestic and commercial cleaning.', 9),
  ('dental', 'Dental', 'Dentists, orthodontists and dental clinics.', 10),
  ('medical', 'Medical', 'General practices and specialist clinics.', 11),
  ('allied_health', 'Allied health', 'Physiotherapy, chiropractic, podiatry and psychology.', 12),
  ('beauty', 'Hair and beauty', 'Hair salons, barbers, beauty and nail salons.', 13),
  ('fitness', 'Fitness', 'Gyms, personal trainers, yoga and pilates studios.', 14),
  ('legal', 'Legal', 'Law firms, conveyancers and migration agents.', 15),
  ('accounting', 'Accounting', 'Accountants, bookkeepers and tax agents.', 16),
  ('veterinary', 'Veterinary', 'Vets, groomers and pet care.', 17),
  ('retail', 'Retail', 'Shops and specialist retailers.', 18),
  ('removalists', 'Removalists', 'Removals, storage and courier services.', 19),
  ('landscaping', 'Landscaping', 'Landscapers, gardeners, arborists and pool services.', 20);

-- -----------------------------------------------------------------------------
-- 3. JSON input helpers for RPCs. Messages (22023) are shown to staff.
-- -----------------------------------------------------------------------------
create function private.cfg_text(p_obj jsonb, p_key text, p_label text, p_max int, p_required boolean default false)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_obj -> p_key;
  v_text text;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    if p_required then
      raise exception '% is required.', p_label using errcode = '22023';
    end if;
    return null;
  end if;
  if jsonb_typeof(v) <> 'string' then
    raise exception '% must be text.', p_label using errcode = '22023';
  end if;
  v_text := nullif(trim(v #>> '{}'), '');
  if v_text is null and p_required then
    raise exception '% is required.', p_label using errcode = '22023';
  end if;
  if char_length(v_text) > p_max then
    raise exception '% must be at most % characters.', p_label, p_max using errcode = '22023';
  end if;
  return v_text;
end;
$$;

create function private.cfg_int(
  p_obj jsonb, p_key text, p_label text, p_min bigint, p_max bigint, p_default bigint default null
)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_obj -> p_key;
  v_num numeric;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    if p_default is null then
      raise exception '% is required.', p_label using errcode = '22023';
    end if;
    return p_default;
  end if;
  if jsonb_typeof(v) <> 'number' then
    raise exception '% must be a whole number between % and %.', p_label, p_min, p_max using errcode = '22023';
  end if;
  v_num := (v #>> '{}')::numeric;
  if v_num <> trunc(v_num) or v_num < p_min or v_num > p_max then
    raise exception '% must be a whole number between % and %.', p_label, p_min, p_max using errcode = '22023';
  end if;
  return v_num::bigint;
end;
$$;

create function private.cfg_num(
  p_obj jsonb, p_key text, p_label text, p_min numeric, p_max numeric, p_required boolean default false
)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_obj -> p_key;
  v_num numeric;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    if p_required then
      raise exception '% is required.', p_label using errcode = '22023';
    end if;
    return null;
  end if;
  if jsonb_typeof(v) <> 'number' then
    raise exception '% must be a number between % and %.', p_label, p_min, p_max using errcode = '22023';
  end if;
  v_num := (v #>> '{}')::numeric;
  if v_num < p_min or v_num > p_max then
    raise exception '% must be a number between % and %.', p_label, p_min, p_max using errcode = '22023';
  end if;
  return v_num;
end;
$$;

create function private.cfg_bool(p_obj jsonb, p_key text, p_label text, p_default boolean)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_obj -> p_key;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    return p_default;
  end if;
  if jsonb_typeof(v) <> 'boolean' then
    raise exception '% must be true or false.', p_label using errcode = '22023';
  end if;
  return (v #>> '{}')::boolean;
end;
$$;

-- Distinct, trimmed, non-empty strings in first-seen order.
create function private.cfg_text_array(p_obj jsonb, p_key text, p_label text, p_max_items int, p_item_max int)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_obj -> p_key;
  v_out text[] := '{}';
  v_item jsonb;
  v_text text;
begin
  if v is null or jsonb_typeof(v) = 'null' then
    return v_out;
  end if;
  if jsonb_typeof(v) <> 'array' then
    raise exception '% must be a list.', p_label using errcode = '22023';
  end if;
  for v_item in select e from jsonb_array_elements(v) e loop
    if jsonb_typeof(v_item) <> 'string' then
      raise exception '% must contain only text.', p_label using errcode = '22023';
    end if;
    v_text := nullif(trim(v_item #>> '{}'), '');
    if v_text is null or v_text = any (v_out) then
      continue;
    end if;
    if char_length(v_text) > p_item_max then
      raise exception 'Each entry in % must be at most % characters.', p_label, p_item_max using errcode = '22023';
    end if;
    v_out := v_out || v_text;
  end loop;
  if cardinality(v_out) > p_max_items then
    raise exception '% can have at most % entries.', p_label, p_max_items using errcode = '22023';
  end if;
  return v_out;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Provider configurations and capabilities
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'provider_config',
  'Approval lifecycle of a data provider configuration. Only approved configurations may be called.',
  array['draft'],
  array['retired'],
  array[
    ['draft', 'approved'], ['draft', 'retired'],
    ['approved', 'suspended'], ['approved', 'draft'],
    ['suspended', 'approved'], ['suspended', 'draft'], ['suspended', 'retired']
  ]
);

create table public.provider_configs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name text not null check (char_length(name) between 2 and 120),
  -- 'mock' = the built-in synthetic provider. 'http' = an external API that
  -- needs a reviewed adapter (none is installed yet).
  kind text not null check (kind in ('mock', 'http')),
  status text not null default 'draft',
  priority int not null default 100 check (priority between 0 and 1000),
  base_url text check (
    base_url is null
    or (base_url ~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(/[A-Za-z0-9._~/-]*)?$' and char_length(base_url) <= 300)
  ),
  auth_type text not null default 'none'
    check (auth_type in ('none', 'api_key_header', 'api_key_query', 'bearer', 'basic', 'oauth2_client_credentials')),
  auth_param_name text check (auth_param_name is null or auth_param_name ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'),
  -- Supabase Vault secret id. Write-only: never selectable by staff.
  credential_secret_id uuid,
  credential_set_at timestamptz,
  timeout_ms int not null default 10000 check (timeout_ms between 1000 and 25000),
  rate_limit_per_minute int not null default 60 check (rate_limit_per_minute between 1 and 6000),
  rate_limit_per_day int not null default 5000 check (rate_limit_per_day between 1 and 1000000),
  max_concurrency int not null default 2 check (max_concurrency between 1 and 50),
  currency text not null default 'AUD' check (currency ~ '^[A-Z]{3}$'),
  fx_rate_to_aud numeric(18, 8) not null default 1 check (fx_rate_to_aud > 0),
  daily_limit_micros bigint not null check (daily_limit_micros > 0),
  monthly_limit_micros bigint not null,
  store_place_ids boolean not null default false,
  mock_settings jsonb not null default '{}'::jsonb check (jsonb_typeof(mock_settings) = 'object'),
  is_synthetic boolean not null default false,
  notes text check (notes is null or char_length(notes) <= 2000),
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, key),
  check (monthly_limit_micros >= daily_limit_micros),
  check (currency <> 'AUD' or fx_rate_to_aud = 1),
  check (kind = 'mock' or base_url is not null),
  check (kind = 'http' or (base_url is null and credential_secret_id is null and auth_type = 'none')),
  check ((kind = 'mock') = is_synthetic)
);

comment on column public.provider_configs.credential_secret_id is 'Vault secret id. Not granted to authenticated users; the UI only sees credential_set_at.';

create index provider_configs_org_idx on public.provider_configs (organisation_id, status, priority);

create trigger provider_configs_state_machine
  before insert or update of status on public.provider_configs
  for each row execute function private.enforce_state_machine('provider_config');

create trigger provider_configs_set_updated_at
  before update on public.provider_configs
  for each row execute function private.set_updated_at();

create table public.provider_capabilities (
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  capability text not null check (capability in (
    'search_businesses', 'get_business_details', 'get_business_locations', 'get_business_contacts',
    'get_business_reviews', 'get_review_status', 'get_business_rating', 'get_review_count',
    'refresh_business', 'get_provider_usage', 'get_provider_health'
  )),
  is_enabled boolean not null default false,
  endpoint_path text check (endpoint_path is null or (endpoint_path ~ '^/[A-Za-z0-9._~/{}-]*$' and char_length(endpoint_path) <= 300)),
  http_method text not null default 'GET' check (http_method in ('GET', 'POST')),
  request_params jsonb not null default '{}'::jsonb
    check (jsonb_typeof(request_params) = 'object' and pg_column_size(request_params) <= 8192),
  response_mapping jsonb not null default '{}'::jsonb
    check (jsonb_typeof(response_mapping) = 'object' and pg_column_size(response_mapping) <= 16384),
  pagination text not null default 'none' check (pagination in ('none', 'cursor', 'page_number', 'offset_limit', 'link_header')),
  pagination_params jsonb not null default '{}'::jsonb check (jsonb_typeof(pagination_params) = 'object'),
  -- Configured unit price in the provider's currency (micro-units).
  cost_micros_per_request bigint not null default 0 check (cost_micros_per_request between 0 and 100000000),
  permitted_uses text[] not null default '{}'::text[]
    check (permitted_uses <@ array['discovery', 'display', 'analysis', 'monitoring', 'outreach', 'ml_training']),
  may_store boolean not null default false,
  retention_days int check (retention_days is null or retention_days between 1 and 3650),
  freshness_seconds int not null default 86400 check (freshness_seconds between 0 and 31536000),
  is_async boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (provider_config_id, capability),
  check (not may_store or retention_days is not null)
);

create trigger provider_capabilities_set_updated_at
  before update on public.provider_capabilities
  for each row execute function private.set_updated_at();

-- Owner-approved destinations for custom endpoints (SSRF allowlist). Hostnames
-- only: the last label must be alphabetic, so IP literals can never match.
create table public.provider_allowed_hosts (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  host text not null check (
    char_length(host) between 4 and 253
    and host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
    and host !~ '(^|\.)(local|localhost|internal|intranet|lan|home\.arpa|test|invalid|example|onion)$'
  ),
  note text check (note is null or char_length(note) <= 500),
  added_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (organisation_id, host)
);

-- Capability -> cost category (mirrored in src/lib/providers/capabilities.ts).
create function private.capability_cost_category(p_capability text)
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
  end;
$$;

-- Mock provider settings: known keys only, typed and bounded.
create function private.validate_mock_settings(p_settings jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := coalesce(p_settings, '{}'::jsonb);
  v_unknown text;
begin
  if jsonb_typeof(v) <> 'object' then
    raise exception 'Mock settings must be an object.' using errcode = '22023';
  end if;
  select k into v_unknown from jsonb_object_keys(v) k
  where k not in ('seed', 'businesses_per_segment', 'failure_rate', 'rate_limit_rate', 'latency_ms',
                  'duplicate_rate', 'missing_review_rate', 'downtime')
  limit 1;
  if v_unknown is not null then
    raise exception 'Unknown mock setting "%".', v_unknown using errcode = '22023';
  end if;
  return jsonb_build_object(
    'seed', private.cfg_int(v, 'seed', 'Seed', 0, 2147483647, 20261211),
    'businesses_per_segment', private.cfg_int(v, 'businesses_per_segment', 'Businesses per segment', 1, 500, 60),
    'failure_rate', coalesce(private.cfg_num(v, 'failure_rate', 'Failure rate', 0, 1), 0),
    'rate_limit_rate', coalesce(private.cfg_num(v, 'rate_limit_rate', 'Rate-limit rate', 0, 1), 0),
    'latency_ms', private.cfg_int(v, 'latency_ms', 'Latency', 0, 10000, 0),
    'duplicate_rate', coalesce(private.cfg_num(v, 'duplicate_rate', 'Duplicate rate', 0, 1), 0.15),
    'missing_review_rate', coalesce(private.cfg_num(v, 'missing_review_rate', 'Missing review rate', 0, 1), 0.02),
    'downtime', private.cfg_bool(v, 'downtime', 'Downtime', false)
  );
end;
$$;

-- Response field mapping: target field -> restricted path ($.a.b[0][*]).
-- Interpreted by src/lib/providers/mapping.ts; never evaluated as code.
create function private.validate_response_mapping(p_mapping jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  r record;
begin
  if p_mapping is null or jsonb_typeof(p_mapping) = 'null' then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p_mapping) <> 'object' then
    raise exception 'Response mapping must map field names to paths.' using errcode = '22023';
  end if;
  for r in select key, value from jsonb_each(p_mapping) loop
    if r.key not in ('items', 'next_page', 'total', 'provider_business_id', 'name', 'street', 'suburb', 'state',
                     'postcode', 'phone', 'website', 'categories', 'abn', 'acn', 'place_id', 'rating',
                     'review_count', 'latitude', 'longitude') then
      raise exception 'Response mapping has an unknown field "%".', r.key using errcode = '22023';
    end if;
    if jsonb_typeof(r.value) <> 'string'
       or (r.value #>> '{}') !~ '^\$(\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]{1,4}\]|\[\*\])*$'
       or char_length(r.value #>> '{}') > 200 then
      raise exception 'The path for "%" must look like $.results[*].name.', r.key using errcode = '22023';
    end if;
  end loop;
  return p_mapping;
end;
$$;

create function private.valid_endpoint_path(p_path text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_path is not null and (p_path !~ '^/[A-Za-z0-9._~/{}-]*$' or p_path ~ '\.\.') then
    raise exception 'Endpoint path must start with / and use only letters, digits and . _ ~ / { } - (no ..).'
      using errcode = '22023';
  end if;
  return p_path;
end;
$$;

-- Request parameters: flat scalars only, and never credentials.
create function private.validate_request_params(p_params jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  r record;
begin
  if p_params is null or jsonb_typeof(p_params) = 'null' then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p_params) <> 'object' then
    raise exception 'Request parameters must be name/value pairs.' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_params)) > 30 then
    raise exception 'Use at most 30 request parameters.' using errcode = '22023';
  end if;
  for r in select key, value from jsonb_each(p_params) loop
    if r.key !~ '^[A-Za-z][A-Za-z0-9_.-]{0,63}$' then
      raise exception 'Request parameter name "%" is not allowed.', left(r.key, 64) using errcode = '22023';
    end if;
    if lower(r.key) ~ '(key|token|secret|password|passwd|auth|signature|credential)' then
      raise exception 'Credentials belong in the credential field, not in request parameter "%".', r.key
        using errcode = '22023';
    end if;
    if jsonb_typeof(r.value) not in ('string', 'number', 'boolean') or char_length(r.value #>> '{}') > 200 then
      raise exception 'Request parameter "%" must be a short text, number or true/false value.', r.key
        using errcode = '22023';
    end if;
  end loop;
  return p_params;
end;
$$;

-- Default capability rows. The mock offers everything with synthetic costs;
-- an HTTP provider starts with nothing enabled and no permitted use.
create function private.default_provider_capabilities(p_kind text)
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
    ('get_provider_health', 0::bigint, 60)
  ) as c(capability, mock_cost, freshness);
$$;

-- The built-in synthetic provider, seeded for every organisation.
create function private.seed_mock_provider(p_organisation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.provider_configs (
    organisation_id, key, name, kind, status, priority, daily_limit_micros, monthly_limit_micros,
    rate_limit_per_minute, rate_limit_per_day, max_concurrency, store_place_ids, mock_settings,
    is_synthetic, notes
  ) values (
    p_organisation_id, 'mock', 'Mock business data (synthetic)', 'mock', 'draft', 100, 20000000, 300000000,
    120, 20000, 4, true, private.validate_mock_settings('{}'::jsonb), true,
    'Built-in deterministic provider. Generates fictitious Australian businesses for simulation; costs are synthetic.'
  )
  on conflict (organisation_id, key) do nothing
  returning id into v_id;

  if v_id is null then
    select c.id into v_id from public.provider_configs c
    where c.organisation_id = p_organisation_id and c.key = 'mock';
    return v_id;
  end if;

  insert into public.provider_capabilities (
    provider_config_id, organisation_id, capability, is_enabled, cost_micros_per_request,
    permitted_uses, may_store, retention_days, freshness_seconds
  )
  select v_id, p_organisation_id, d.capability, d.is_enabled, d.cost_micros_per_request,
         d.permitted_uses, d.may_store, d.retention_days, d.freshness_seconds
  from private.default_provider_capabilities('mock') d;

  -- Synthetic, side-effect free: approved on creation (draft -> approved).
  update public.provider_configs set status = 'approved', approved_at = now() where id = v_id;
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
  return new;
end;
$$;

select private.seed_mock_provider(o.id) from public.organisations o;

-- -----------------------------------------------------------------------------
-- 5. Usage log and daily counters (no payloads, no personal data)
-- -----------------------------------------------------------------------------
create table public.provider_requests (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  provider_key text not null,
  capability text not null,
  intended_use text not null,
  status text not null default 'pending' check (status in (
    'pending', 'ok', 'not_found', 'rate_limited', 'error', 'timeout', 'auth_failed',
    'invalid_response', 'abandoned', 'not_sent'
  )),
  http_status int check (http_status is null or http_status between 100 and 599),
  latency_ms int check (latency_ms is null or latency_ms >= 0),
  -- Configured unit price at request time, in the provider's currency.
  unit_cost_micros bigint not null default 0,
  currency text not null default 'AUD',
  fx_rate_to_aud numeric(18, 8) not null default 1,
  cost_category text references public.cost_categories (key),
  -- AUD micros: reserved at start, actual once finished.
  estimated_cost_micros bigint not null default 0 check (estimated_cost_micros >= 0),
  cost_micros bigint check (cost_micros is null or cost_micros >= 0),
  items_returned int check (items_returned is null or items_returned >= 0),
  completeness text check (completeness is null or completeness in ('complete', 'partial', 'sample', 'unknown')),
  error text check (error is null or char_length(error) <= 500),
  usage_date date not null,
  job_id uuid references public.background_jobs (id) on delete set null,
  discovery_run_id uuid,
  business_id uuid,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 300),
  is_synthetic boolean not null default false,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (organisation_id, idempotency_key)
);

create index provider_requests_provider_time_idx on public.provider_requests (provider_config_id, requested_at desc);
create index provider_requests_org_time_idx on public.provider_requests (organisation_id, requested_at desc);
create index provider_requests_pending_idx on public.provider_requests (provider_config_id, requested_at)
  where status = 'pending';
create index provider_requests_run_idx on public.provider_requests (discovery_run_id) where discovery_run_id is not null;

create table public.provider_usage_daily (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  usage_date date not null,
  request_count int not null default 0 check (request_count >= 0),
  error_count int not null default 0 check (error_count >= 0),
  -- AUD micros: actual cost of finished requests plus reservations for pending ones.
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  primary key (provider_config_id, usage_date)
);

create index provider_usage_daily_org_idx on public.provider_usage_daily (organisation_id, usage_date);

-- -----------------------------------------------------------------------------
-- 6. Guarded call path
-- -----------------------------------------------------------------------------
create function private.provider_runtime(p_cfg public.provider_configs)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_cfg.id, 'key', p_cfg.key, 'name', p_cfg.name, 'kind', p_cfg.kind,
    'timeout_ms', p_cfg.timeout_ms, 'mock_settings', p_cfg.mock_settings,
    'is_synthetic', p_cfg.is_synthetic, 'store_place_ids', p_cfg.store_place_ids
  );
$$;

create function private.provider_reject(
  p_cfg public.provider_configs, p_capability text, p_code text, p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_cfg.id is not null then
    perform private.raise_exception_record(
      p_cfg.organisation_id, 'provider.call_rejected', 'warning',
      'Provider call blocked: ' || p_cfg.name, p_message,
      jsonb_build_object('provider_key', p_cfg.key, 'capability', p_capability, 'reason_code', p_code),
      null, null, 'provider_reject:' || p_cfg.id::text || ':' || p_capability || ':' || p_code, null
    );
  end if;
  return jsonb_build_object('decision', 'reject', 'reason_code', p_code, 'message', p_message);
end;
$$;

create function private.provider_defer(p_code text, p_reason text, p_delay int, p_message text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'decision', 'defer', 'reason_code', p_code, 'reason', left(p_reason, 200),
    'delay_seconds', least(greatest(coalesce(p_delay, 30), 1), 86400), 'message', p_message
  );
$$;

create function private.provider_call_finish(
  p_request_id bigint,
  p_outcome text,
  p_http_status int,
  p_latency_ms int,
  p_items_returned int,
  p_completeness text,
  p_error text,
  p_is_synthetic boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.provider_requests%rowtype;
  v_charged boolean;
  v_cost bigint;
  v_dep text;
  v_name text;
begin
  if p_outcome is null or p_outcome not in (
    'ok', 'not_found', 'rate_limited', 'error', 'timeout', 'auth_failed', 'invalid_response', 'abandoned', 'not_sent'
  ) then
    raise exception 'Unknown provider outcome "%".', p_outcome using errcode = '22023';
  end if;

  select * into v_req from public.provider_requests r where r.id = p_request_id for update;
  if not found then
    raise exception 'Provider request % was not found.', p_request_id using errcode = 'P0002';
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('duplicate', true, 'status', v_req.status, 'cost_micros', coalesce(v_req.cost_micros, 0));
  end if;

  -- Charged: the provider served (or may have served) the request. Timeouts
  -- and abandoned requests are charged at the configured price as estimates.
  v_charged := p_outcome in ('ok', 'not_found', 'timeout', 'invalid_response', 'abandoned');
  v_cost := case when v_charged then v_req.estimated_cost_micros else 0 end;

  if v_cost > 0 and v_req.cost_category is not null then
    perform public.record_cost_event(
      v_req.organisation_id, v_req.cost_category, v_req.unit_cost_micros, v_req.currency, v_req.fx_rate_to_aud,
      'provider_request:' || v_req.id::text, 1, 'request', v_req.provider_key, v_req.job_id, null,
      case when v_req.discovery_run_id is not null then 'discovery_run'
           when v_req.business_id is not null then 'business' end,
      coalesce(v_req.discovery_run_id, v_req.business_id), null,
      p_outcome in ('timeout', 'abandoned'),
      v_req.is_synthetic or coalesce(p_is_synthetic, false)
    );
  end if;

  update public.provider_requests
  set status = p_outcome,
      http_status = p_http_status,
      latency_ms = greatest(p_latency_ms, 0),
      items_returned = greatest(p_items_returned, 0),
      completeness = p_completeness,
      error = left(p_error, 500),
      cost_micros = v_cost,
      completed_at = now(),
      is_synthetic = is_synthetic or coalesce(p_is_synthetic, false)
  where id = v_req.id;

  update public.provider_usage_daily
  set cost_micros = greatest(cost_micros - v_req.estimated_cost_micros + v_cost, 0),
      request_count = case when p_outcome = 'not_sent' then greatest(request_count - 1, 0) else request_count end,
      error_count = error_count
        + case when p_outcome in ('error', 'timeout', 'auth_failed', 'invalid_response') then 1 else 0 end
  where provider_config_id = v_req.provider_config_id and usage_date = v_req.usage_date;

  v_dep := 'provider:' || v_req.provider_key;
  if p_outcome in ('error', 'timeout') then
    perform private.circuit_record(v_req.organisation_id, v_dep, false, p_error);
  elsif p_outcome in ('ok', 'not_found', 'invalid_response') then
    perform private.circuit_record(v_req.organisation_id, v_dep, true);
  end if;

  if p_outcome in ('auth_failed', 'invalid_response') then
    select c.name into v_name from public.provider_configs c where c.id = v_req.provider_config_id;
    perform private.raise_exception_record(
      v_req.organisation_id,
      case p_outcome when 'auth_failed' then 'provider.credentials_rejected' else 'provider.invalid_response' end,
      'error',
      case p_outcome
        when 'auth_failed' then 'Provider rejected our credentials: ' || v_name
        else 'Provider response does not match its mapping: ' || v_name
      end,
      p_error,
      jsonb_build_object('provider_key', v_req.provider_key, 'capability', v_req.capability, 'request_id', v_req.id),
      null, null, 'provider_' || p_outcome || ':' || v_req.provider_config_id::text, null
    );
  end if;

  return jsonb_build_object('duplicate', false, 'status', p_outcome, 'cost_micros', v_cost);
end;
$$;

-- Pending requests whose worker never reported back (crash, timeout).
create function private.abandon_stale_provider_requests(p_provider_config_id uuid default null)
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
    select q.id from public.provider_requests q
    where q.status = 'pending'
      and q.requested_at < now() - interval '15 minutes'
      and (p_provider_config_id is null or q.provider_config_id = p_provider_config_id)
    order by q.requested_at
    limit 200
    for update skip locked
  loop
    perform private.provider_call_finish(r.id, 'abandoned', null, null, null, null,
      'The worker did not report the outcome of this request.');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function private.provider_call_begin(
  p_organisation_id uuid,
  p_provider_config_id uuid,
  p_capability text,
  p_intended_use text,
  p_job_id uuid,
  p_idempotency_key text,
  p_discovery_run_id uuid default null,
  p_business_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.provider_configs%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_existing public.provider_requests%rowtype;
  v_tz text;
  v_today date;
  v_day_end timestamptz;
  v_month_start date;
  v_month_end timestamptz;
  v_estimate bigint;
  v_today_requests int;
  v_today_spend bigint;
  v_month_spend bigint;
  v_minute_count int;
  v_oldest timestamptz;
  v_pending int;
  v_circuit text;
  v_dep text;
  v_delay int;
  v_request_id bigint;
begin
  -- Serialises calls per provider so limits hold across concurrent workers.
  select * into v_cfg from public.provider_configs c
  where c.id = p_provider_config_id and c.organisation_id = p_organisation_id
  for update;
  if not found then
    return private.provider_reject(v_cfg, p_capability, 'not_found', 'The data provider configuration no longer exists.');
  end if;
  if v_cfg.status <> 'approved' then
    return private.provider_reject(v_cfg, p_capability, 'not_approved',
      format('Provider "%s" is %s. An administrator must approve it before it can be called.', v_cfg.name, v_cfg.status));
  end if;
  if v_cfg.kind = 'http' and v_cfg.auth_type <> 'none' and v_cfg.credential_secret_id is null then
    return private.provider_reject(v_cfg, p_capability, 'credential_missing',
      format('Provider "%s" has no credential set.', v_cfg.name));
  end if;

  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = p_capability;
  if not found or not v_cap.is_enabled then
    return private.provider_reject(v_cfg, p_capability, 'capability_disabled',
      format('Provider "%s" does not offer %s (or it is disabled).', v_cfg.name, replace(p_capability, '_', ' ')));
  end if;
  -- Licence: the intended use must be explicitly permitted (fail closed).
  if not (p_intended_use = any (v_cap.permitted_uses)) then
    return private.provider_reject(v_cfg, p_capability, 'use_not_permitted',
      format('The licence configured for "%s" does not permit %s use of %s.', v_cfg.name, p_intended_use,
             replace(p_capability, '_', ' ')));
  end if;

  select * into v_existing from public.provider_requests r
  where r.organisation_id = p_organisation_id and r.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.status = 'pending' then
      return jsonb_build_object(
        'decision', 'allow', 'request_id', v_existing.id, 'estimated_cost_micros', v_existing.estimated_cost_micros,
        'provider', private.provider_runtime(v_cfg),
        'capability', jsonb_build_object('may_store', v_cap.may_store, 'retention_days', v_cap.retention_days,
                                         'freshness_seconds', v_cap.freshness_seconds)
      );
    end if;
    return jsonb_build_object('decision', 'duplicate', 'request_id', v_existing.id, 'status', v_existing.status);
  end if;

  perform private.abandon_stale_provider_requests(v_cfg.id);

  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz
  from public.organisations o where o.id = p_organisation_id;
  v_today := (now() at time zone v_tz)::date;
  v_day_end := (v_today + 1)::timestamp at time zone v_tz;
  v_month_start := date_trunc('month', v_today)::date;
  v_month_end := ((v_month_start + interval '1 month')::date)::timestamp at time zone v_tz;
  v_estimate := round(v_cap.cost_micros_per_request * v_cfg.fx_rate_to_aud);
  v_dep := 'provider:' || v_cfg.key;

  -- Request rate over the last 60 seconds.
  select count(*), min(r.requested_at) into v_minute_count, v_oldest
  from public.provider_requests r
  where r.provider_config_id = v_cfg.id and r.requested_at > now() - interval '60 seconds';
  if v_minute_count >= v_cfg.rate_limit_per_minute then
    v_delay := greatest(1, ceil(extract(epoch from (v_oldest + interval '60 seconds' - now())))::int);
    return private.provider_defer('rate_limit', 'rate_limited:' || v_dep, v_delay,
      format('Provider "%s" reached its limit of %s requests per minute.', v_cfg.name, v_cfg.rate_limit_per_minute));
  end if;

  select coalesce(u.request_count, 0), coalesce(u.cost_micros, 0) into v_today_requests, v_today_spend
  from (select 1) one
  left join public.provider_usage_daily u on u.provider_config_id = v_cfg.id and u.usage_date = v_today;
  if v_today_requests >= v_cfg.rate_limit_per_day then
    return private.provider_defer('daily_requests', 'daily_request_limit:' || v_dep,
      ceil(extract(epoch from (v_day_end - now())))::int,
      format('Provider "%s" reached its limit of %s requests per day.', v_cfg.name, v_cfg.rate_limit_per_day));
  end if;

  select count(*) into v_pending from public.provider_requests r
  where r.provider_config_id = v_cfg.id and r.status = 'pending';
  if v_pending >= v_cfg.max_concurrency then
    return private.provider_defer('concurrency', 'concurrency:' || v_dep, 5,
      format('Provider "%s" already has %s requests in flight.', v_cfg.name, v_pending));
  end if;

  -- Spending limits are never raised automatically.
  if v_today_spend + v_estimate > v_cfg.daily_limit_micros then
    perform private.raise_exception_record(
      p_organisation_id, 'provider.budget_exhausted', 'warning',
      'Daily spending limit reached: ' || v_cfg.name,
      'Calls resume tomorrow, or an administrator can raise the daily limit.',
      jsonb_build_object('provider_key', v_cfg.key, 'limit_micros', v_cfg.daily_limit_micros,
                         'spent_micros', v_today_spend, 'window', 'day'),
      null, null, 'provider_budget:' || v_cfg.id::text || ':' || v_today::text, null
    );
    return private.provider_defer('budget_daily', 'budget_daily:' || v_dep,
      ceil(extract(epoch from (v_day_end - now())))::int,
      format('Provider "%s" reached its daily spending limit.', v_cfg.name));
  end if;

  select coalesce(sum(u.cost_micros), 0) into v_month_spend
  from public.provider_usage_daily u
  where u.provider_config_id = v_cfg.id and u.usage_date >= v_month_start;
  if v_month_spend + v_estimate > v_cfg.monthly_limit_micros then
    perform private.raise_exception_record(
      p_organisation_id, 'provider.budget_exhausted', 'warning',
      'Monthly spending limit reached: ' || v_cfg.name,
      'Calls resume next month, or an administrator can raise the monthly limit.',
      jsonb_build_object('provider_key', v_cfg.key, 'limit_micros', v_cfg.monthly_limit_micros,
                         'spent_micros', v_month_spend, 'window', 'month'),
      null, null, 'provider_budget:' || v_cfg.id::text || ':' || v_month_start::text || ':month', null
    );
    return private.provider_defer('budget_monthly', 'budget_monthly:' || v_dep,
      ceil(extract(epoch from (v_month_end - now())))::int,
      format('Provider "%s" reached its monthly spending limit.', v_cfg.name));
  end if;

  -- Circuit breaker last, so a deferral above never consumes a probe.
  v_circuit := private.circuit_check(p_organisation_id, v_dep);
  if v_circuit = 'deny' then
    select greatest(5, ceil(extract(epoch from (c.opened_at + make_interval(secs => c.cooldown_seconds) - now()))))::int
    into v_delay
    from public.circuit_breakers c
    where c.organisation_id = p_organisation_id and c.dependency_key = v_dep;
    return private.provider_defer('circuit_open', 'circuit_open:' || v_dep, coalesce(v_delay, 30),
      format('Provider "%s" is failing; its circuit breaker is open.', v_cfg.name));
  end if;

  insert into public.provider_requests (
    organisation_id, provider_config_id, provider_key, capability, intended_use, status,
    unit_cost_micros, currency, fx_rate_to_aud, cost_category, estimated_cost_micros, usage_date,
    job_id, discovery_run_id, business_id, idempotency_key, is_synthetic
  ) values (
    p_organisation_id, v_cfg.id, v_cfg.key, p_capability, p_intended_use, 'pending',
    v_cap.cost_micros_per_request, v_cfg.currency, v_cfg.fx_rate_to_aud,
    private.capability_cost_category(p_capability), v_estimate, v_today,
    p_job_id, p_discovery_run_id, p_business_id, p_idempotency_key, v_cfg.is_synthetic
  )
  returning id into v_request_id;

  insert into public.provider_usage_daily (organisation_id, provider_config_id, usage_date, request_count, cost_micros)
  values (p_organisation_id, v_cfg.id, v_today, 1, v_estimate)
  on conflict (provider_config_id, usage_date) do update
    set request_count = public.provider_usage_daily.request_count + 1,
        cost_micros = public.provider_usage_daily.cost_micros + excluded.cost_micros;

  return jsonb_build_object(
    'decision', v_circuit, -- 'allow' or 'probe'
    'request_id', v_request_id,
    'estimated_cost_micros', v_estimate,
    'provider', private.provider_runtime(v_cfg),
    'capability', jsonb_build_object('may_store', v_cap.may_store, 'retention_days', v_cap.retention_days,
                                     'freshness_seconds', v_cap.freshness_seconds)
  );
end;
$$;

-- Holds a running job's lease, or raises RQ004.
create function private.require_job_lease(p_job_id uuid, p_lease_token uuid)
returns public.background_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
begin
  select * into v_job from public.background_jobs j
  where j.id = p_job_id and j.lease_token = p_lease_token and j.status = 'running';
  if not found then
    raise exception 'Job lease is not held.' using errcode = 'RQ004';
  end if;
  return v_job;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Events
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description) values
  ('provider.config_changed', 1, 'provider_config', 'A data provider configuration was created, changed, approved, suspended or retired, or its credential was set.'),
  ('provider.allowed_host_changed', 1, 'organisation', 'An owner approved or removed a destination host for custom provider endpoints.');

-- -----------------------------------------------------------------------------
-- 8. Staff RPCs
-- -----------------------------------------------------------------------------
create function private.provider_capabilities_material(p_provider_config_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_array(
    c.capability, c.is_enabled, c.endpoint_path, c.http_method, c.request_params, c.response_mapping,
    c.pagination, c.pagination_params, c.permitted_uses, c.may_store, c.retention_days, c.is_async
  ) order by c.capability), '[]'::jsonb)
  from public.provider_capabilities c where c.provider_config_id = p_provider_config_id;
$$;

create function private.provider_config_state(p_provider_config_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select (to_jsonb(c) - 'credential_secret_id' - 'created_at' - 'updated_at' - 'state_entered_at')
         || jsonb_build_object('capabilities', (
              select coalesce(jsonb_agg(to_jsonb(pc) - 'organisation_id' - 'provider_config_id' - 'updated_at'
                                        order by pc.capability), '[]'::jsonb)
              from public.provider_capabilities pc where pc.provider_config_id = c.id))
  from public.provider_configs c where c.id = p_provider_config_id;
$$;

-- Creates (p_provider_config_id null) or updates a provider configuration and
-- its capabilities. For an HTTP provider, any change to where requests go or
-- what the data may be used for sends an approved configuration back to draft.
create function public.upsert_provider_config(p_organisation_id uuid, p_provider_config_id uuid, p_config jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'providers.manage');
  v_cfg public.provider_configs%rowtype;
  v_before jsonb;
  v_before_material jsonb;
  v_after_material jsonb;
  v_id uuid;
  v_kind text;
  v_key text;
  v_base_url text;
  v_host text;
  v_auth_type text;
  v_daily bigint;
  v_monthly bigint;
  v_currency text;
  v_fx numeric;
  v_cap jsonb;
  v_cap_key text;
  v_seen text[] := '{}';
  v_uses text[];
  v_may_store boolean;
  v_retention int;
  v_change text;
begin
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'Provider settings are required.' using errcode = '22023';
  end if;

  if p_provider_config_id is not null then
    select * into v_cfg from public.provider_configs c
    where c.id = p_provider_config_id and c.organisation_id = p_organisation_id
    for update;
    if not found then
      raise exception 'Provider configuration not found.' using errcode = 'P0002';
    end if;
    if v_cfg.status = 'retired' then
      raise exception 'A retired provider configuration cannot be changed.' using errcode = '23514';
    end if;
    v_before := private.provider_config_state(v_cfg.id);
    v_before_material := jsonb_build_array(v_cfg.base_url, v_cfg.auth_type, v_cfg.auth_param_name)
                         || private.provider_capabilities_material(v_cfg.id);
    v_kind := v_cfg.kind;
    v_key := v_cfg.key;
  else
    v_kind := private.cfg_text(p_config, 'kind', 'Provider type', 10, true);
    if v_kind not in ('mock', 'http') then
      raise exception 'Provider type must be "mock" or "http".' using errcode = '22023';
    end if;
    v_key := lower(private.cfg_text(p_config, 'key', 'Provider key', 40, true));
    if v_key !~ '^[a-z][a-z0-9_]{1,39}$' then
      raise exception 'Provider key must start with a letter and use only lowercase letters, digits and underscores.'
        using errcode = '22023';
    end if;
    if exists (select 1 from public.provider_configs c where c.organisation_id = p_organisation_id and c.key = v_key) then
      raise exception 'A provider with the key "%" already exists.', v_key using errcode = '23505';
    end if;
  end if;

  if v_kind = 'http' then
    v_base_url := private.cfg_text(p_config, 'base_url', 'API base URL', 300, true);
    if v_base_url !~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(/[A-Za-z0-9._~/-]*)?$' then
      raise exception 'API base URL must be https://host/path using a lowercase hostname, no port, user name, query or fragment.'
        using errcode = '22023';
    end if;
    v_host := substring(v_base_url from '^https://([^/]+)');
    if not exists (select 1 from public.provider_allowed_hosts h where h.organisation_id = p_organisation_id and h.host = v_host) then
      raise exception 'The host % is not an approved destination. An owner must approve it under Integration Settings first.', v_host
        using errcode = '23514';
    end if;
    v_auth_type := coalesce(private.cfg_text(p_config, 'auth_type', 'Authentication type', 40), 'none');
    if v_auth_type not in ('none', 'api_key_header', 'api_key_query', 'bearer', 'basic', 'oauth2_client_credentials') then
      raise exception 'Unknown authentication type "%".', v_auth_type using errcode = '22023';
    end if;
  else
    v_base_url := null;
    v_auth_type := 'none';
  end if;

  v_currency := upper(coalesce(private.cfg_text(p_config, 'currency', 'Currency', 3), 'AUD'));
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a three-letter code such as AUD or USD.' using errcode = '22023';
  end if;
  v_fx := case when v_currency = 'AUD' then 1
               else private.cfg_num(p_config, 'fx_rate_to_aud', 'Exchange rate to AUD', 0.0001, 10000, true) end;
  v_daily := private.cfg_int(p_config, 'daily_limit_micros', 'Daily spending limit', 1, 1000000000000);
  v_monthly := private.cfg_int(p_config, 'monthly_limit_micros', 'Monthly spending limit', 1, 30000000000000);
  if v_monthly < v_daily then
    raise exception 'The monthly spending limit must be at least the daily limit.' using errcode = '22023';
  end if;

  if p_provider_config_id is null then
    insert into public.provider_configs (
      organisation_id, key, name, kind, status, created_by, is_synthetic, daily_limit_micros, monthly_limit_micros,
      base_url, auth_type
    ) values (
      p_organisation_id, v_key, coalesce(private.cfg_text(p_config, 'name', 'Provider name', 120, true), v_key),
      v_kind, 'draft', v_user, v_kind = 'mock', v_daily, v_monthly, v_base_url, v_auth_type
    )
    returning * into v_cfg;
    insert into public.provider_capabilities (
      provider_config_id, organisation_id, capability, is_enabled, cost_micros_per_request,
      permitted_uses, may_store, retention_days, freshness_seconds
    )
    select v_cfg.id, p_organisation_id, d.capability, d.is_enabled, d.cost_micros_per_request,
           d.permitted_uses, d.may_store, d.retention_days, d.freshness_seconds
    from private.default_provider_capabilities(v_kind) d;
    v_before_material := jsonb_build_array(null, 'none', null) || private.provider_capabilities_material(v_cfg.id);
  end if;
  v_id := v_cfg.id;

  update public.provider_configs set
    name = private.cfg_text(p_config, 'name', 'Provider name', 120, true),
    priority = private.cfg_int(p_config, 'priority', 'Priority', 0, 1000, v_cfg.priority),
    base_url = v_base_url,
    auth_type = v_auth_type,
    auth_param_name = case when v_kind = 'http'
                           then private.cfg_text(p_config, 'auth_param_name', 'Authentication parameter name', 64) end,
    timeout_ms = private.cfg_int(p_config, 'timeout_ms', 'Request timeout', 1000, 25000, v_cfg.timeout_ms),
    rate_limit_per_minute = private.cfg_int(p_config, 'rate_limit_per_minute', 'Requests per minute', 1, 6000, v_cfg.rate_limit_per_minute),
    rate_limit_per_day = private.cfg_int(p_config, 'rate_limit_per_day', 'Requests per day', 1, 1000000, v_cfg.rate_limit_per_day),
    max_concurrency = private.cfg_int(p_config, 'max_concurrency', 'Concurrent requests', 1, 50, v_cfg.max_concurrency),
    currency = v_currency,
    fx_rate_to_aud = v_fx,
    daily_limit_micros = v_daily,
    monthly_limit_micros = v_monthly,
    store_place_ids = private.cfg_bool(p_config, 'store_place_ids', 'Store place IDs', v_cfg.store_place_ids),
    mock_settings = case when v_kind = 'mock'
                         then private.validate_mock_settings(coalesce(p_config -> 'mock_settings', v_cfg.mock_settings))
                         else '{}'::jsonb end,
    notes = private.cfg_text(p_config, 'notes', 'Notes', 2000)
  where id = v_id;

  if p_config ? 'capabilities' then
    if jsonb_typeof(p_config -> 'capabilities') <> 'array' then
      raise exception 'Capabilities must be a list.' using errcode = '22023';
    end if;
    for v_cap in select e from jsonb_array_elements(p_config -> 'capabilities') e loop
      v_cap_key := private.cfg_text(v_cap, 'capability', 'Capability', 40, true);
      if v_cap_key = any (v_seen) then
        raise exception 'Capability % is listed twice.', v_cap_key using errcode = '22023';
      end if;
      v_seen := v_seen || v_cap_key;
      if not exists (select 1 from public.provider_capabilities c where c.provider_config_id = v_id and c.capability = v_cap_key) then
        raise exception 'Unknown capability "%".', v_cap_key using errcode = '22023';
      end if;
      v_uses := private.cfg_text_array(v_cap, 'permitted_uses', 'Allowed data uses', 6, 20);
      if not (v_uses <@ array['discovery', 'display', 'analysis', 'monitoring', 'outreach', 'ml_training']) then
        raise exception 'Allowed data uses may only include discovery, display, analysis, monitoring, outreach and ml_training.'
          using errcode = '22023';
      end if;
      if coalesce(upper(v_cap ->> 'http_method'), 'GET') not in ('GET', 'POST') then
        raise exception 'HTTP method must be GET or POST.' using errcode = '22023';
      end if;
      if coalesce(v_cap ->> 'pagination', 'none') not in ('none', 'cursor', 'page_number', 'offset_limit', 'link_header') then
        raise exception 'Pagination must be none, cursor, page_number, offset_limit or link_header.' using errcode = '22023';
      end if;
      v_may_store := private.cfg_bool(v_cap, 'may_store', 'Storage permitted', false);
      v_retention := private.cfg_int(v_cap, 'retention_days', 'Retention period', 1, 3650, 0);
      if v_may_store and v_retention = 0 then
        raise exception 'Set a retention period for % when storage is permitted.', replace(v_cap_key, '_', ' ')
          using errcode = '22023';
      end if;
      update public.provider_capabilities set
        is_enabled = private.cfg_bool(v_cap, 'is_enabled', 'Enabled', false),
        endpoint_path = case when v_kind = 'http' then private.valid_endpoint_path(private.cfg_text(v_cap, 'endpoint_path', 'Endpoint path', 300)) end,
        http_method = coalesce(upper(private.cfg_text(v_cap, 'http_method', 'HTTP method', 4)), 'GET'),
        request_params = case when v_kind = 'http' then private.validate_request_params(v_cap -> 'request_params') else '{}'::jsonb end,
        response_mapping = case when v_kind = 'http' then private.validate_response_mapping(v_cap -> 'response_mapping') else '{}'::jsonb end,
        pagination = coalesce(private.cfg_text(v_cap, 'pagination', 'Pagination method', 20), 'none'),
        pagination_params = case when v_kind = 'http' then private.validate_request_params(v_cap -> 'pagination_params') else '{}'::jsonb end,
        cost_micros_per_request = private.cfg_int(v_cap, 'cost_micros_per_request', 'Cost per request', 0, 100000000, 0),
        permitted_uses = v_uses,
        may_store = v_may_store,
        retention_days = nullif(v_retention, 0),
        freshness_seconds = private.cfg_int(v_cap, 'freshness_seconds', 'Freshness', 0, 31536000, 86400),
        is_async = private.cfg_bool(v_cap, 'is_async', 'Asynchronous', false)
      where provider_config_id = v_id and capability = v_cap_key;
    end loop;
  end if;

  select * into v_cfg from public.provider_configs c where c.id = v_id;
  v_after_material := jsonb_build_array(v_cfg.base_url, v_cfg.auth_type, v_cfg.auth_param_name)
                      || private.provider_capabilities_material(v_id);
  v_change := case when p_provider_config_id is null then 'created' else 'updated' end;

  if p_provider_config_id is not null and v_kind = 'http' and v_cfg.status in ('approved', 'suspended')
     and v_before_material is distinct from v_after_material then
    update public.provider_configs set status = 'draft', approved_by = null, approved_at = null where id = v_id;
    v_change := 'reverted_to_draft';
  end if;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'provider_config.' || v_change, 'provider_config', v_id::text,
    null, v_before, private.provider_config_state(v_id), null, 'integrations'
  );
  perform private.publish_event(
    p_organisation_id, 'provider.config_changed', 'provider_config', v_id,
    jsonb_build_object('provider_key', v_key, 'change', v_change,
                       'status', (select c.status from public.provider_configs c where c.id = v_id)),
    'provider.config_changed:' || v_id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'integrations'
  );
  return v_id;
end;
$$;

create function public.set_provider_status(p_provider_config_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.provider_configs%rowtype;
  v_user uuid;
  v_reason text := nullif(trim(p_reason), '');
  v_host text;
begin
  select * into v_cfg from public.provider_configs c where c.id = p_provider_config_id for update;
  if not found then
    raise exception 'Provider configuration not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_cfg.organisation_id, 'providers.manage');
  if p_status not in ('approved', 'suspended', 'retired', 'draft') then
    raise exception 'Unknown provider status "%".', p_status using errcode = '22023';
  end if;
  if p_status = v_cfg.status then
    return;
  end if;
  if p_status in ('suspended', 'retired') and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;

  if p_status = 'approved' then
    if v_cfg.kind = 'http' then
      v_host := substring(v_cfg.base_url from '^https://([^/]+)');
      if not exists (select 1 from public.provider_allowed_hosts h
                     where h.organisation_id = v_cfg.organisation_id and h.host = v_host) then
        raise exception 'The host % is not an approved destination.', v_host using errcode = '23514';
      end if;
      if v_cfg.auth_type <> 'none' and v_cfg.credential_secret_id is null then
        raise exception 'Set the API credential before approving this provider.' using errcode = '23514';
      end if;
    end if;
    if not exists (select 1 from public.provider_capabilities c
                   where c.provider_config_id = v_cfg.id and c.is_enabled and cardinality(c.permitted_uses) > 0) then
      raise exception 'Enable at least one capability and declare its allowed data uses before approving.'
        using errcode = '23514';
    end if;
  end if;

  update public.provider_configs
  set status = p_status,
      approved_by = case when p_status = 'approved' then v_user else approved_by end,
      approved_at = case when p_status = 'approved' then now() else approved_at end
  where id = v_cfg.id;

  perform private.write_audit(
    v_cfg.organisation_id, 'user', v_user::text, 'provider_config.' || p_status, 'provider_config', v_cfg.id::text,
    v_reason, jsonb_build_object('status', v_cfg.status), jsonb_build_object('status', p_status), null, 'integrations'
  );
  perform private.publish_event(
    v_cfg.organisation_id, 'provider.config_changed', 'provider_config', v_cfg.id,
    jsonb_build_object('provider_key', v_cfg.key, 'change', p_status, 'status', p_status),
    'provider.config_changed:' || v_cfg.id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'integrations'
  );
end;
$$;

-- Write-only credential: stored in Vault, never returned. The audit log
-- records that the credential changed, not its value.
create function public.set_provider_credential(p_provider_config_id uuid, p_secret text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.provider_configs%rowtype;
  v_user uuid;
  v_secret_id uuid;
  v_now timestamptz := now();
begin
  select * into v_cfg from public.provider_configs c where c.id = p_provider_config_id for update;
  if not found then
    raise exception 'Provider configuration not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_cfg.organisation_id, 'providers.manage');
  if v_cfg.kind <> 'http' then
    raise exception 'Only HTTP providers use credentials.' using errcode = '23514';
  end if;
  if v_cfg.status = 'retired' then
    raise exception 'A retired provider configuration cannot be changed.' using errcode = '23514';
  end if;
  if v_cfg.auth_type = 'none' then
    raise exception 'Choose an authentication type before setting a credential.' using errcode = '23514';
  end if;
  if p_secret is null or char_length(p_secret) < 8 or char_length(p_secret) > 4096 or p_secret ~ '[[:cntrl:]]' then
    raise exception 'The credential must be 8 to 4096 printable characters.' using errcode = '22023';
  end if;

  v_secret_id := vault.create_secret(
    p_secret, 'riq_provider_' || v_cfg.id::text || '_' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text
  );
  if v_cfg.credential_secret_id is not null then
    delete from vault.secrets where id = v_cfg.credential_secret_id;
  end if;
  update public.provider_configs
  set credential_secret_id = v_secret_id, credential_set_at = v_now
  where id = v_cfg.id;

  perform private.write_audit(
    v_cfg.organisation_id, 'user', v_user::text, 'provider_config.credential_set', 'provider_config', v_cfg.id::text,
    null, jsonb_build_object('credential_set_at', v_cfg.credential_set_at),
    jsonb_build_object('credential_set_at', v_now), null, 'integrations'
  );
  perform private.publish_event(
    v_cfg.organisation_id, 'provider.config_changed', 'provider_config', v_cfg.id,
    jsonb_build_object('provider_key', v_cfg.key, 'change', 'credential_set', 'status', v_cfg.status),
    'provider.config_changed:' || v_cfg.id::text || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'integrations'
  );
  return v_now;
end;
$$;

-- Owners only. Removing a host suspends every approved provider that uses it.
create function public.set_provider_allowed_host(
  p_organisation_id uuid, p_host text, p_allowed boolean, p_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'providers.manage');
  v_host text := lower(trim(coalesce(p_host, '')));
  v_existed boolean;
  r record;
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can change approved destinations.' using errcode = '42501';
  end if;
  if p_allowed is null then
    raise exception 'Say whether the host is allowed.' using errcode = '22023';
  end if;
  if char_length(v_host) not between 4 and 253
     or v_host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
     or v_host ~ '(^|\.)(local|localhost|internal|intranet|lan|home\.arpa|test|invalid|example|onion)$' then
    raise exception 'Enter a public hostname such as api.example-provider.com (no scheme, port, path or IP address).'
      using errcode = '22023';
  end if;

  v_existed := exists (select 1 from public.provider_allowed_hosts h where h.organisation_id = p_organisation_id and h.host = v_host);
  if p_allowed = v_existed then
    return;
  end if;

  if p_allowed then
    insert into public.provider_allowed_hosts (organisation_id, host, note, added_by)
    values (p_organisation_id, v_host, left(nullif(trim(p_note), ''), 500), v_user);
  else
    delete from public.provider_allowed_hosts where organisation_id = p_organisation_id and host = v_host;
    for r in
      select c.id, c.key from public.provider_configs c
      where c.organisation_id = p_organisation_id and c.kind = 'http' and c.status = 'approved'
        and substring(c.base_url from '^https://([^/]+)') = v_host
    loop
      update public.provider_configs set status = 'suspended' where id = r.id;
      perform private.publish_event(
        p_organisation_id, 'provider.config_changed', 'provider_config', r.id,
        jsonb_build_object('provider_key', r.key, 'change', 'suspended', 'status', 'suspended'),
        'provider.config_changed:' || r.id::text || ':' || extract(epoch from clock_timestamp())::text,
        'user', v_user::text, 'integrations'
      );
    end loop;
  end if;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_allowed then 'provider_host.allowed' else 'provider_host.removed' end,
    'provider_allowed_host', v_host, nullif(trim(p_note), ''),
    jsonb_build_object('allowed', v_existed), jsonb_build_object('allowed', p_allowed), null, 'integrations'
  );
  perform private.publish_event(
    p_organisation_id, 'provider.allowed_host_changed', 'organisation', p_organisation_id,
    jsonb_build_object('host', v_host, 'allowed', p_allowed),
    'provider.allowed_host_changed:' || v_host || ':' || extract(epoch from clock_timestamp())::text,
    'user', v_user::text, 'integrations'
  );
end;
$$;

-- Health, usage and spend per provider (API Providers page).
create function public.get_provider_overview(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_month_start date;
begin
  perform private.require_permission(p_organisation_id, 'discovery.read');
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_today := (now() at time zone v_tz)::date;
  v_month_start := date_trunc('month', v_today)::date;

  return coalesce((
    select jsonb_agg(row order by (row ->> 'priority')::int, row ->> 'key')
    from (
      select jsonb_build_object(
        'id', c.id, 'key', c.key, 'name', c.name, 'kind', c.kind, 'status', c.status, 'priority', c.priority,
        'is_synthetic', c.is_synthetic,
        'daily_limit_micros', c.daily_limit_micros, 'monthly_limit_micros', c.monthly_limit_micros,
        'rate_limit_per_minute', c.rate_limit_per_minute, 'rate_limit_per_day', c.rate_limit_per_day,
        'requests_today', coalesce(today.request_count, 0),
        'errors_today', coalesce(today.error_count, 0),
        'spend_today_micros', coalesce(today.cost_micros, 0),
        'requests_month', coalesce(month.requests, 0),
        'spend_month_micros', coalesce(month.cost, 0),
        'requests_last_minute', (select count(*) from public.provider_requests r
                                 where r.provider_config_id = c.id and r.requested_at > now() - interval '60 seconds'),
        'pending_requests', (select count(*) from public.provider_requests r
                             where r.provider_config_id = c.id and r.status = 'pending'),
        'requests_24h', coalesce(day.total, 0),
        'failures_24h', coalesce(day.failures, 0),
        'latency_p50_ms', day.p50,
        'latency_p95_ms', day.p95,
        'last_request_at', day.last_at,
        'circuit_status', coalesce(cb.status, 'closed'),
        'circuit_failures', coalesce(cb.consecutive_failures, 0),
        'capabilities_enabled', (select count(*) from public.provider_capabilities pc
                                 where pc.provider_config_id = c.id and pc.is_enabled)
      ) as row
      from public.provider_configs c
      left join public.provider_usage_daily today on today.provider_config_id = c.id and today.usage_date = v_today
      left join lateral (
        select sum(u.request_count) as requests, sum(u.cost_micros) as cost
        from public.provider_usage_daily u
        where u.provider_config_id = c.id and u.usage_date >= v_month_start
      ) month on true
      left join lateral (
        select count(*) as total,
               count(*) filter (where r.status in ('error', 'timeout', 'auth_failed', 'invalid_response', 'abandoned')) as failures,
               round(percentile_cont(0.5) within group (order by r.latency_ms)
                     filter (where r.status in ('ok', 'not_found')))::int as p50,
               round(percentile_cont(0.95) within group (order by r.latency_ms)
                     filter (where r.status in ('ok', 'not_found')))::int as p95,
               max(r.requested_at) as last_at
        from public.provider_requests r
        where r.provider_config_id = c.id and r.requested_at > now() - interval '24 hours'
      ) day on true
      left join public.circuit_breakers cb
        on cb.organisation_id = c.organisation_id and cb.dependency_key = 'provider:' || c.key
      where c.organisation_id = p_organisation_id and c.status <> 'retired'
    ) rows
  ), '[]'::jsonb);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.au_states enable row level security;
alter table public.industries enable row level security;
alter table public.provider_configs enable row level security;
alter table public.provider_capabilities enable row level security;
alter table public.provider_allowed_hosts enable row level security;
alter table public.provider_requests enable row level security;
alter table public.provider_usage_daily enable row level security;

create policy au_states_read on public.au_states for select to authenticated using (true);
create policy industries_read on public.industries for select to authenticated using (true);

create policy provider_configs_read on public.provider_configs
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('discovery.read'))
         or organisation_id in (select private.permitted_org_ids('providers.manage')));

create policy provider_capabilities_read on public.provider_capabilities
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('discovery.read'))
         or organisation_id in (select private.permitted_org_ids('providers.manage')));

create policy provider_allowed_hosts_read on public.provider_allowed_hosts
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('providers.manage')));

create policy provider_requests_read on public.provider_requests
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('discovery.read')));

create policy provider_usage_daily_read on public.provider_usage_daily
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('discovery.read')));

grant select on public.au_states, public.industries, public.provider_capabilities, public.provider_allowed_hosts,
  public.provider_requests, public.provider_usage_daily to authenticated;

-- Every column except the Vault secret id.
grant select (
  id, organisation_id, key, name, kind, status, priority, base_url, auth_type, auth_param_name,
  credential_set_at, timeout_ms, rate_limit_per_minute, rate_limit_per_day, max_concurrency, currency,
  fx_rate_to_aud, daily_limit_micros, monthly_limit_micros, store_place_ids, mock_settings, is_synthetic,
  notes, approved_by, approved_at, created_by, state_entered_at, created_at, updated_at
) on public.provider_configs to authenticated;

grant all on public.au_states, public.industries, public.provider_configs, public.provider_capabilities,
  public.provider_allowed_hosts, public.provider_requests, public.provider_usage_daily to service_role;

revoke execute on function
  public.upsert_provider_config(uuid, uuid, jsonb),
  public.set_provider_status(uuid, text, text),
  public.set_provider_credential(uuid, text),
  public.set_provider_allowed_host(uuid, text, boolean, text),
  public.get_provider_overview(uuid)
from public, anon;

grant execute on function
  public.upsert_provider_config(uuid, uuid, jsonb),
  public.set_provider_status(uuid, text, text),
  public.set_provider_credential(uuid, text),
  public.set_provider_allowed_host(uuid, text, boolean, text),
  public.get_provider_overview(uuid)
to authenticated;
