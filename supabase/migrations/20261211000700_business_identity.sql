-- =============================================================================
-- Phase 2 (2 of 3): business database, canonical identity and deduplication.
--
--   legal_entities          one row per ABN (the legal entity)
--   businesses              canonical trading businesses (the CRM record)
--   business_locations      physical locations of a business
--   business_identifiers    ABN, ACN, provider ids, place ids, domain, phone,
--                           with how each was matched
--   business_match_candidates  possible duplicates for a person to decide
--   business_merge_history  append-only record of every merge
--   external_business_snapshots  provider-derived data (rating, review count,
--                           categories) with licence scope and retain_until,
--                           kept apart from the permanent CRM record
--
-- Matching (private.ingest_business): deterministic rules first, then a
-- weighted score with configurable thresholds for automatic linking and for
-- human review. Normalisers and scoring are mirrored in
-- src/lib/identity/matching.ts; tests/db/parity.test.ts compares them.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Normalisers and scoring (pure, immutable)
-- -----------------------------------------------------------------------------
create function private.normalise_business_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  with base as (
    select trim(regexp_replace(
      replace(replace(replace(lower(coalesce(p_name, '')), '&', ' and '), '''', ''), '’', ''),
      '[^a-z0-9]+', ' ', 'g'
    )) as b
  ),
  kept as (
    select string_agg(x.t, ' ' order by x.ord) as k
    from base, unnest(string_to_array(base.b, ' ')) with ordinality as x(t, ord)
    where x.t <> ''
      and x.t <> all (array['the', 'and', 'pty', 'ltd', 'limited', 'proprietary', 'co', 'company', 'inc', 'incorporated', 'of'])
  )
  select coalesce(nullif(kept.k, ''), base.b) from base, kept;
$$;

-- Australian numbers to E.164 (+61...). Anything else returns null.
create function private.normalise_phone_au(p_phone text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  d text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
begin
  if coalesce(p_phone, '') ~ '^\s*\+' and d !~ '^61' then
    return null; -- another country
  end if;
  if d ~ '^0061' then
    d := substr(d, 3);
  end if;
  if d ~ '^610[2-478][0-9]{8}$' then
    return '+61' || substr(d, 4);
  end if;
  if d ~ '^61[2-478][0-9]{8}$' or d ~ '^611[38]00[0-9]{6}$' or d ~ '^6113[0-9]{4}$' then
    return '+' || d;
  end if;
  if d ~ '^0[2-478][0-9]{8}$' then
    return '+61' || substr(d, 2);
  end if;
  if d ~ '^1[38]00[0-9]{6}$' or d ~ '^13[0-9]{4}$' then
    return '+61' || d;
  end if;
  return null;
end;
$$;

-- Hostname of a website, without scheme, www, port or path. Shared hosting,
-- social and email-provider domains identify nobody and return null.
create function private.normalise_domain(p_value text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := lower(trim(coalesce(p_value, '')));
  g text;
begin
  v := regexp_replace(v, '^[a-z][a-z0-9+.-]*://', '');
  v := regexp_replace(v, '[/?#].*$', '');
  v := regexp_replace(v, '^.*@', '');
  v := regexp_replace(v, ':[0-9]*$', '');
  v := regexp_replace(v, '\.$', '');
  v := regexp_replace(v, '^www[0-9]*\.', '');
  if char_length(v) not between 4 and 253 or v !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
    return null;
  end if;
  foreach g in array array[
    'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'yahoo.com.au',
    'icloud.com', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au', 'facebook.com', 'fb.com',
    'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com', 'google.com',
    'business.site', 'wixsite.com', 'squarespace.com', 'linktr.ee', 'yelp.com', 'yelp.com.au',
    'truelocal.com.au', 'yellowpages.com.au', 'hipages.com.au', 'oneflare.com.au'
  ] loop
    if v = g or right(v, char_length(g) + 1) = '.' || g then
      return null;
    end if;
  end loop;
  return v;
end;
$$;

create function private.normalise_street(p_street text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(trim(regexp_replace(lower(coalesce(p_street, '')), '\s+', ' ', 'g')), '');
$$;

-- Name tokens with a light plural stem ("repairs" -> "repair").
create function private.name_tokens(p_normalised text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct
    case when char_length(t) > 3 and t like '%s' and t not like '%ss' then left(t, -1) else t end
  ), '{}'::text[])
  from unnest(string_to_array(coalesce(p_normalised, ''), ' ')) t
  where t <> '';
$$;

create function private.token_jaccard(p_a text, p_b text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  with a as (select private.name_tokens(p_a) as t),
       b as (select private.name_tokens(p_b) as t)
  select case
    when cardinality(a.t) + cardinality(b.t) = 0 then 0::numeric
    else round(
      (select count(*) from unnest(a.t) x where x = any (b.t))::numeric * 1000
      / (select count(*) from (select unnest(a.t) union select unnest(b.t)) u)
    ) / 1000
  end
  from a, b;
$$;

-- Deterministic rules: an exact identity match, or null. Conflicting ABNs
-- (both known, different) never match.
create function private.business_match_rule(
  p_name_a text, p_name_b text, p_phone_a text, p_phone_b text, p_domain_a text, p_domain_b text,
  p_postcode_a text, p_postcode_b text, p_abn_a text, p_abn_b text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_abn_a is not null and p_abn_b is not null and p_abn_a <> p_abn_b then null
    when coalesce(p_name_a, '') = '' or p_name_a is distinct from p_name_b then null
    when p_abn_a = p_abn_b and p_postcode_a = p_postcode_b then 'abn_name_postcode'
    when p_phone_a = p_phone_b then 'name_phone'
    when p_domain_a = p_domain_b and p_postcode_a = p_postcode_b then 'name_domain_postcode'
  end;
$$;

-- Weighted similarity in [0, 1], 3 decimals. Weights: name 0.50, phone 0.20,
-- domain 0.15, ABN 0.15, postcode 0.10, street 0.05 (capped at 1).
create function private.business_match_score(
  p_name_a text, p_name_b text, p_phone_a text, p_phone_b text, p_domain_a text, p_domain_b text,
  p_postcode_a text, p_postcode_b text, p_street_a text, p_street_b text, p_abn_a text, p_abn_b text
)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when p_abn_a is not null and p_abn_b is not null and p_abn_a <> p_abn_b then 0::numeric
    else round(least(10000,
        5 * (case when coalesce(p_name_a, '') <> '' and p_name_a = p_name_b then 1000
                  else private.token_jaccard(p_name_a, p_name_b) * 1000 end)
        + case when p_phone_a = p_phone_b then 2000 else 0 end
        + case when p_domain_a = p_domain_b then 1500 else 0 end
        + case when p_abn_a = p_abn_b then 1500 else 0 end
        + case when p_postcode_a = p_postcode_b then 1000 else 0 end
        + case when private.normalise_street(p_street_a) = private.normalise_street(p_street_b) then 500 else 0 end
      ) / 10) / 1000
  end;
$$;

create function private.is_valid_acn(p_value text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  d text := regexp_replace(coalesce(p_value, ''), '\s', '', 'g');
  v_sum int := 0;
  v_check int;
begin
  if d !~ '^[0-9]{9}$' then
    return false;
  end if;
  for i in 1..8 loop
    v_sum := v_sum + substr(d, i, 1)::int * (9 - i);
  end loop;
  v_check := (10 - v_sum % 10) % 10;
  return v_check = substr(d, 9, 1)::int;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. Matching thresholds (system settings)
-- -----------------------------------------------------------------------------
insert into public.setting_definitions (key, description, json_type, default_value) values
  ('identity.auto_match_threshold', 'Match score at or above which a newly discovered record is linked to an existing business automatically (clamped to 0.80–1.00).', 'number', '0.9'),
  ('identity.review_threshold', 'Match score at or above which a possible duplicate is queued for a person to decide (clamped to 0.30 up to the automatic threshold).', 'number', '0.6');

create function private.match_thresholds(p_organisation_id uuid, out auto_threshold numeric, out review_threshold numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  auto_threshold := least(1, greatest(0.8,
    coalesce((private.get_setting(p_organisation_id, 'identity.auto_match_threshold') #>> '{}')::numeric, 0.9)));
  review_threshold := least(auto_threshold, greatest(0.3,
    coalesce((private.get_setting(p_organisation_id, 'identity.review_threshold') #>> '{}')::numeric, 0.6)));
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Tables
-- -----------------------------------------------------------------------------
create table public.legal_entities (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  abn text not null check (abn ~ '^[0-9]{11}$' and private.is_valid_abn(abn)),
  acn text check (acn is null or private.is_valid_acn(acn)),
  legal_name text check (legal_name is null or char_length(legal_name) <= 300),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, abn)
);

create trigger legal_entities_set_updated_at
  before update on public.legal_entities
  for each row execute function private.set_updated_at();

select private.define_state_machine(
  'business',
  'Lifecycle of a canonical business record. A merged record points at the record it was merged into.',
  array['active'],
  array['merged'],
  array[['active', 'merged'], ['active', 'archived'], ['archived', 'active']]
);

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 200),
  normalised_name text not null check (char_length(normalised_name) <= 200),
  legal_entity_id uuid references public.legal_entities (id) on delete set null,
  -- Franchise and parent-company relationships.
  parent_business_id uuid references public.businesses (id) on delete set null,
  structure text not null default 'independent'
    check (structure in ('independent', 'franchisee', 'franchisor', 'branch', 'head_office')),
  industry_key text references public.industries (key),
  categories text[] not null default '{}'::text[] check (cardinality(categories) <= 20),
  website_domain text check (website_domain is null or char_length(website_domain) <= 253),
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+61[0-9]{6,10}$'),
  street text check (street is null or char_length(street) <= 200),
  suburb text check (suburb is null or char_length(suburb) <= 120),
  state text references public.au_states (code),
  postcode text check (postcode is null or postcode ~ '^[0-9]{4}$'),
  latitude numeric(9, 6) check (latitude is null or latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude is null or longitude between -180 and 180),
  status text not null default 'active',
  merged_into_id uuid references public.businesses (id),
  source text not null default 'discovery' check (source in ('discovery', 'manual', 'import')),
  first_discovered_run_id uuid,
  is_synthetic boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_refreshed_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'merged') = (merged_into_id is not null)),
  check (merged_into_id is distinct from id),
  check (parent_business_id is distinct from id)
);

comment on table public.businesses is 'Canonical CRM business records. Provider-derived ratings and review counts live in external_business_snapshots.';

create index businesses_org_list_idx on public.businesses (organisation_id, status, created_at desc, id desc);
create index businesses_org_postcode_idx on public.businesses (organisation_id, postcode) where status = 'active';
create index businesses_org_phone_idx on public.businesses (organisation_id, phone_e164) where phone_e164 is not null;
create index businesses_org_domain_idx on public.businesses (organisation_id, website_domain) where website_domain is not null;
create index businesses_org_segment_idx on public.businesses (organisation_id, state, industry_key) where status = 'active';
create index businesses_legal_entity_idx on public.businesses (legal_entity_id) where legal_entity_id is not null;
create index businesses_parent_idx on public.businesses (parent_business_id) where parent_business_id is not null;
create index businesses_merged_into_idx on public.businesses (merged_into_id) where merged_into_id is not null;

create trigger businesses_state_machine
  before insert or update of status on public.businesses
  for each row execute function private.enforce_state_machine('business');

create trigger businesses_set_updated_at
  before update on public.businesses
  for each row execute function private.set_updated_at();

create table public.business_locations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  provider_key text,
  provider_location_id text check (provider_location_id is null or char_length(provider_location_id) <= 200),
  street text check (street is null or char_length(street) <= 200),
  suburb text check (suburb is null or char_length(suburb) <= 120),
  state text references public.au_states (code),
  postcode text check (postcode is null or postcode ~ '^[0-9]{4}$'),
  latitude numeric(9, 6),
  longitude numeric(9, 6),
  is_primary boolean not null default false,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now()
);

create index business_locations_business_idx on public.business_locations (business_id);
create unique index business_locations_unique_idx
  on public.business_locations (business_id, coalesce(lower(street), ''), coalesce(postcode, ''));

create table public.business_identifiers (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null check (kind in ('abn', 'acn', 'provider_id', 'place_id', 'domain', 'phone')),
  -- The provider key for provider_id; empty for global identifiers.
  namespace text not null default '',
  value text not null check (char_length(value) between 1 and 300),
  source text not null check (source in ('discovery', 'refresh', 'manual')),
  match_rule text,
  match_confidence numeric(4, 3) check (match_confidence is null or match_confidence between 0 and 1),
  created_at timestamptz not null default now(),
  unique (business_id, kind, namespace, value),
  check ((kind = 'provider_id') = (namespace <> ''))
);

-- A provider listing or place belongs to exactly one business.
create unique index business_identifiers_listing_idx
  on public.business_identifiers (organisation_id, kind, namespace, value)
  where kind in ('provider_id', 'place_id');
create index business_identifiers_lookup_idx on public.business_identifiers (organisation_id, kind, value);

select private.define_state_machine(
  'business_match_candidate',
  'A possible duplicate pair waiting for a person to decide.',
  array['pending'],
  array['merged', 'distinct', 'superseded'],
  array[['pending', 'merged'], ['pending', 'distinct'], ['pending', 'superseded']]
);

create table public.business_match_candidates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- The newer record, and the existing record it may duplicate.
  business_id uuid not null references public.businesses (id) on delete cascade,
  candidate_business_id uuid not null references public.businesses (id) on delete cascade,
  score numeric(4, 3) not null check (score between 0 and 1),
  signals jsonb not null default '{}'::jsonb check (jsonb_typeof(signals) = 'object'),
  status text not null default 'pending',
  discovery_run_id uuid,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 500),
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (business_id <> candidate_business_id)
);

create unique index business_match_candidates_pair_idx on public.business_match_candidates (
  organisation_id, least(business_id, candidate_business_id), greatest(business_id, candidate_business_id)
);
create index business_match_candidates_queue_idx on public.business_match_candidates (organisation_id, status, score desc);
create index business_match_candidates_business_idx on public.business_match_candidates (business_id);
create index business_match_candidates_candidate_idx on public.business_match_candidates (candidate_business_id);

create trigger business_match_candidates_state_machine
  before insert or update of status on public.business_match_candidates
  for each row execute function private.enforce_state_machine('business_match_candidate');

create table public.business_merge_history (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  kept_business_id uuid not null references public.businesses (id) on delete cascade,
  merged_business_id uuid not null references public.businesses (id) on delete cascade,
  candidate_id uuid references public.business_match_candidates (id) on delete set null,
  method text not null check (method in ('manual', 'candidate')),
  score numeric(4, 3),
  reason text check (reason is null or char_length(reason) <= 500),
  -- The merged record as it was, plus what moved, so the merge can be reviewed.
  merged_snapshot jsonb not null,
  moved jsonb not null default '{}'::jsonb,
  decided_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index business_merge_history_kept_idx on public.business_merge_history (kept_business_id);
create index business_merge_history_merged_idx on public.business_merge_history (merged_business_id);

create function private.prevent_history_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('riq.allow_history_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception '% is append-only (% rejected).', tg_table_name, tg_op using errcode = '42501';
end;
$$;

create trigger business_merge_history_append_only
  before update or delete on public.business_merge_history
  for each row execute function private.prevent_history_mutation();

create table public.external_business_snapshots (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  provider_config_id uuid not null references public.provider_configs (id) on delete cascade,
  provider_key text not null,
  provider_business_id text not null,
  capability text not null,
  rating numeric(2, 1) check (rating is null or rating between 1 and 5),
  review_count int check (review_count is null or review_count >= 0),
  categories text[] not null default '{}'::text[],
  completeness text not null check (completeness in ('complete', 'partial', 'sample', 'unknown')),
  permitted_uses text[] not null,
  fetched_at timestamptz not null,
  retain_until timestamptz not null,
  is_synthetic boolean not null default false,
  unique (business_id, provider_config_id)
);

create index external_business_snapshots_retention_idx on public.external_business_snapshots (retain_until);
create index external_business_snapshots_org_idx on public.external_business_snapshots (organisation_id, provider_key);

alter table public.provider_requests
  add constraint provider_requests_business_fk foreign key (business_id) references public.businesses (id) on delete set null;
create index provider_requests_business_idx on public.provider_requests (business_id) where business_id is not null;

-- -----------------------------------------------------------------------------
-- 4. Events
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('business.discovered', 1, 'business', 'A new canonical business was created from provider data.', false),
  ('business.match_suggested', 1, 'business', 'A possible duplicate was queued for human review.', true),
  ('business.match_resolved', 1, 'business', 'A person decided that a suggested pair are different businesses.', true),
  ('business.merged', 1, 'business', 'A duplicate business record was merged into the kept record.', true),
  ('business.refresh_requested', 1, 'business', 'Staff asked for a business to be refreshed from a provider.', true),
  ('business.refreshed', 1, 'business', 'A business refresh finished (refreshed, still fresh, or not found at the provider).', true);

-- -----------------------------------------------------------------------------
-- 5. Ingest and merge internals
-- -----------------------------------------------------------------------------
-- Follows merged_into_id to the surviving record.
create function private.resolve_business(p_business_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_business_id;
  v_next uuid;
begin
  for i in 1..20 loop
    select b.merged_into_id into v_next from public.businesses b where b.id = v_id;
    exit when v_next is null;
    v_id := v_next;
  end loop;
  return v_id;
end;
$$;

create function private.business_summary(p_business_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', b.id, 'display_name', b.display_name, 'status', b.status, 'industry_key', b.industry_key,
    'street', b.street, 'suburb', b.suburb, 'state', b.state, 'postcode', b.postcode,
    'phone_e164', b.phone_e164, 'website_domain', b.website_domain, 'abn', le.abn,
    'is_synthetic', b.is_synthetic, 'first_seen_at', b.first_seen_at
  )
  from public.businesses b
  left join public.legal_entities le on le.id = b.legal_entity_id
  where b.id = p_business_id;
$$;

create function private.add_business_identifier(
  p_organisation_id uuid, p_business_id uuid, p_kind text, p_namespace text, p_value text,
  p_source text, p_rule text default null, p_confidence numeric default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.business_identifiers (
    organisation_id, business_id, kind, namespace, value, source, match_rule, match_confidence
  )
  select p_organisation_id, p_business_id, p_kind, coalesce(p_namespace, ''), p_value, p_source, p_rule, p_confidence
  where p_value is not null and p_value <> ''
  on conflict do nothing;
$$;

create function private.upsert_snapshot(
  p_business_id uuid, p_cfg public.provider_configs, p_capability text, p_provider_business_id text,
  p_rating numeric, p_review_count int, p_categories text[], p_completeness text, p_is_synthetic boolean
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cap public.provider_capabilities%rowtype;
begin
  select * into v_cap from public.provider_capabilities c
  where c.provider_config_id = p_cfg.id and c.capability = p_capability;
  -- Only where the licence permits storage, and only until retain_until.
  if not found or not v_cap.may_store or v_cap.retention_days is null then
    return false;
  end if;
  insert into public.external_business_snapshots (
    organisation_id, business_id, provider_config_id, provider_key, provider_business_id, capability,
    rating, review_count, categories, completeness, permitted_uses, fetched_at, retain_until, is_synthetic
  ) values (
    p_cfg.organisation_id, p_business_id, p_cfg.id, p_cfg.key, p_provider_business_id, p_capability,
    p_rating, p_review_count, coalesce(p_categories, '{}'), coalesce(p_completeness, 'unknown'),
    v_cap.permitted_uses, now(), now() + make_interval(days => v_cap.retention_days), p_is_synthetic
  )
  on conflict (business_id, provider_config_id) do update set
    provider_business_id = excluded.provider_business_id,
    capability = excluded.capability,
    rating = excluded.rating,
    review_count = excluded.review_count,
    categories = excluded.categories,
    completeness = excluded.completeness,
    permitted_uses = excluded.permitted_uses,
    fetched_at = excluded.fetched_at,
    retain_until = excluded.retain_until,
    is_synthetic = public.external_business_snapshots.is_synthetic or excluded.is_synthetic;
  return true;
end;
$$;

-- Ingests one normalised provider record (a search result). Returns
-- {outcome: new|matched|filtered|invalid, business_id, candidate_id, rule, score}.
create function private.ingest_business(
  p_cfg public.provider_configs,
  p_item jsonb,
  p_criteria jsonb,
  p_state text,
  p_industry_key text,
  p_discovery_run_id uuid,
  p_correlation_id uuid,
  p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := p_cfg.organisation_id;
  v_pid text := left(nullif(trim(p_item ->> 'provider_business_id'), ''), 300);
  v_name text := left(nullif(trim(p_item ->> 'name'), ''), 200);
  v_norm text;
  v_phone text := private.normalise_phone_au(p_item ->> 'phone');
  v_domain text := private.normalise_domain(p_item ->> 'website');
  v_postcode text := case when p_item ->> 'postcode' ~ '^[0-9]{4}$' then p_item ->> 'postcode' end;
  v_state text := upper(nullif(trim(p_item ->> 'state'), ''));
  v_suburb text := left(nullif(trim(p_item ->> 'suburb'), ''), 120);
  v_street text := left(nullif(trim(p_item ->> 'street'), ''), 200);
  v_abn text := regexp_replace(coalesce(p_item ->> 'abn', ''), '\s', '', 'g');
  v_acn text := regexp_replace(coalesce(p_item ->> 'acn', ''), '\s', '', 'g');
  v_place text := left(nullif(trim(p_item ->> 'place_id'), ''), 300);
  v_rating numeric;
  v_reviews int;
  v_lat numeric;
  v_lng numeric;
  v_categories text[];
  v_synthetic boolean := coalesce(p_is_synthetic, false) or p_cfg.is_synthetic
                         or coalesce(p_item ->> 'is_synthetic', 'false') = 'true';
  v_business_id uuid;
  v_rule text;
  v_score numeric := 0;
  v_conf numeric;
  v_best_id uuid;
  v_best_score numeric := 0;
  v_best_signals jsonb;
  v_auto numeric;
  v_review numeric;
  v_legal_id uuid;
  v_candidate_id uuid;
  c record;
begin
  if v_pid is null or v_name is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  v_norm := left(private.normalise_business_name(v_name), 200);
  if v_abn = '' or not private.is_valid_abn(v_abn) then
    v_abn := null;
  end if;
  if v_acn = '' or not private.is_valid_acn(v_acn) then
    v_acn := null;
  end if;
  if jsonb_typeof(p_item -> 'rating') = 'number' and (p_item ->> 'rating')::numeric between 1 and 5 then
    v_rating := round((p_item ->> 'rating')::numeric, 1);
  end if;
  if jsonb_typeof(p_item -> 'review_count') = 'number' and (p_item ->> 'review_count')::numeric >= 0 then
    v_reviews := least((p_item ->> 'review_count')::numeric, 2147483647)::int;
  end if;
  if jsonb_typeof(p_item -> 'latitude') = 'number' and jsonb_typeof(p_item -> 'longitude') = 'number'
     and (p_item ->> 'latitude')::numeric between -90 and 90 and (p_item ->> 'longitude')::numeric between -180 and 180 then
    v_lat := round((p_item ->> 'latitude')::numeric, 6);
    v_lng := round((p_item ->> 'longitude')::numeric, 6);
  end if;
  select coalesce(array_agg(distinct left(trim(x), 80)) filter (where trim(x) <> ''), '{}')
  into v_categories
  from (select jsonb_array_elements_text(case when jsonb_typeof(p_item -> 'categories') = 'array'
                                              then p_item -> 'categories' else '[]'::jsonb end) as x limit 20) cats;

  -- Results outside the requested segment or criteria are not kept. Unknown
  -- values never satisfy a criterion (fail closed).
  if v_state is distinct from p_state
     or (p_criteria ? 'min_rating' and (v_rating is null or v_rating < (p_criteria ->> 'min_rating')::numeric))
     or (p_criteria ? 'max_rating' and (v_rating is null or v_rating > (p_criteria ->> 'max_rating')::numeric))
     or (p_criteria ? 'min_reviews' and (v_reviews is null or v_reviews < (p_criteria ->> 'min_reviews')::int))
     or (p_criteria ? 'max_reviews' and (v_reviews is null or v_reviews > (p_criteria ->> 'max_reviews')::int))
     or (jsonb_array_length(coalesce(p_criteria -> 'postcodes', '[]'::jsonb)) > 0
         and (v_postcode is null or not (p_criteria -> 'postcodes') ? v_postcode))
     or (p_criteria ? 'suburb' and lower(coalesce(v_suburb, '')) <> lower(p_criteria ->> 'suburb')) then
    return jsonb_build_object('outcome', 'filtered');
  end if;

  -- 1. Deterministic: the same provider listing, or the same place.
  select i.business_id into v_business_id from public.business_identifiers i
  where i.organisation_id = v_org and i.kind = 'provider_id' and i.namespace = p_cfg.key and i.value = v_pid;
  if v_business_id is not null then
    v_rule := 'provider_id';
  elsif v_place is not null and p_cfg.store_place_ids then
    select i.business_id into v_business_id from public.business_identifiers i
    where i.organisation_id = v_org and i.kind = 'place_id' and i.namespace = '' and i.value = v_place;
    if v_business_id is not null then
      v_rule := 'place_id';
    end if;
  end if;

  -- 2. Blocking (same phone, domain or ABN; or same postcode and first name
  --    token), then deterministic rules, then the weighted score. Synthetic
  --    and real records are never compared.
  if v_business_id is null then
    select m.auto_threshold, m.review_threshold into v_auto, v_review from private.match_thresholds(v_org) m;
    for c in
      select b.id, b.normalised_name, b.phone_e164, b.website_domain, b.postcode, b.street, le.abn
      from public.businesses b
      left join public.legal_entities le on le.id = b.legal_entity_id
      where b.organisation_id = v_org and b.status = 'active' and b.is_synthetic = v_synthetic
        and b.id in (
          (select b2.id from public.businesses b2
           where b2.organisation_id = v_org and b2.status = 'active'
             and (b2.phone_e164 = v_phone or b2.website_domain = v_domain)
           limit 50)
          union
          (select b3.id from public.businesses b3
           join public.legal_entities l3 on l3.id = b3.legal_entity_id
           where b3.organisation_id = v_org and b3.status = 'active' and l3.abn = v_abn
           limit 50)
          union
          (select b4.id from public.businesses b4
           where b4.organisation_id = v_org and b4.status = 'active' and b4.postcode = v_postcode
             and split_part(b4.normalised_name, ' ', 1) = split_part(v_norm, ' ', 1)
           limit 50)
        )
    loop
      v_rule := private.business_match_rule(v_norm, c.normalised_name, v_phone, c.phone_e164, v_domain,
                                            c.website_domain, v_postcode, c.postcode, v_abn, c.abn);
      if v_rule is not null then
        v_business_id := c.id;
        exit;
      end if;
      v_score := private.business_match_score(v_norm, c.normalised_name, v_phone, c.phone_e164, v_domain,
                                              c.website_domain, v_postcode, c.postcode, v_street, c.street, v_abn, c.abn);
      if v_score > v_best_score then
        v_best_score := v_score;
        v_best_id := c.id;
        v_best_signals := jsonb_build_object(
          'name_similarity', case when v_norm = c.normalised_name then 1 else private.token_jaccard(v_norm, c.normalised_name) end,
          'same_phone', coalesce(v_phone = c.phone_e164, false),
          'same_domain', coalesce(v_domain = c.website_domain, false),
          'same_abn', coalesce(v_abn = c.abn, false),
          'same_postcode', coalesce(v_postcode = c.postcode, false),
          'same_street', coalesce(private.normalise_street(v_street) = private.normalise_street(c.street), false)
        );
      end if;
    end loop;
    if v_business_id is null and v_best_score >= v_auto then
      v_business_id := v_best_id;
      v_rule := 'score';
    end if;
  end if;

  if v_business_id is not null then
    v_business_id := private.resolve_business(v_business_id);
    v_conf := case when v_rule = 'score' then v_best_score else 1 end;
    perform private.add_business_identifier(v_org, v_business_id, 'provider_id', p_cfg.key, v_pid, 'discovery', v_rule, v_conf);
    if v_place is not null and p_cfg.store_place_ids then
      perform private.add_business_identifier(v_org, v_business_id, 'place_id', '', v_place, 'discovery', v_rule, v_conf);
    end if;
    if v_abn is not null then
      insert into public.legal_entities (organisation_id, abn, acn, is_synthetic)
      values (v_org, v_abn, v_acn, v_synthetic)
      on conflict (organisation_id, abn) do update set acn = coalesce(public.legal_entities.acn, excluded.acn)
      returning id into v_legal_id;
      perform private.add_business_identifier(v_org, v_business_id, 'abn', '', v_abn, 'discovery');
    end if;
    perform private.add_business_identifier(v_org, v_business_id, 'acn', '', v_acn, 'discovery');
    perform private.add_business_identifier(v_org, v_business_id, 'domain', '', v_domain, 'discovery');
    perform private.add_business_identifier(v_org, v_business_id, 'phone', '', v_phone, 'discovery');
    -- Enrich, never overwrite: staff corrections win over provider data.
    update public.businesses b set
      phone_e164 = coalesce(b.phone_e164, v_phone),
      website_domain = coalesce(b.website_domain, v_domain),
      legal_entity_id = coalesce(b.legal_entity_id, v_legal_id),
      industry_key = coalesce(b.industry_key, p_industry_key),
      categories = (select coalesce(array_agg(distinct x), '{}') from (
                      select unnest(b.categories || v_categories) as x limit 20) u),
      last_seen_at = now()
    where b.id = v_business_id;
    insert into public.business_locations (
      organisation_id, business_id, provider_key, street, suburb, state, postcode, latitude, longitude, is_synthetic
    ) values (v_org, v_business_id, p_cfg.key, v_street, v_suburb, v_state, v_postcode, v_lat, v_lng, v_synthetic)
    on conflict do nothing;
    perform private.upsert_snapshot(v_business_id, p_cfg, 'search_businesses', v_pid, v_rating, v_reviews,
                                    v_categories, coalesce(p_item ->> 'completeness', 'complete'), v_synthetic);
    return jsonb_build_object('outcome', 'matched', 'business_id', v_business_id, 'rule', v_rule, 'score', v_conf);
  end if;

  -- 3. A new canonical business.
  if v_abn is not null then
    insert into public.legal_entities (organisation_id, abn, acn, is_synthetic)
    values (v_org, v_abn, v_acn, v_synthetic)
    on conflict (organisation_id, abn) do update set acn = coalesce(public.legal_entities.acn, excluded.acn)
    returning id into v_legal_id;
  end if;

  insert into public.businesses (
    organisation_id, display_name, normalised_name, legal_entity_id, industry_key, categories, website_domain,
    phone_e164, street, suburb, state, postcode, latitude, longitude, source, first_discovered_run_id, is_synthetic
  ) values (
    v_org, v_name, v_norm, v_legal_id, p_industry_key, v_categories, v_domain,
    v_phone, v_street, v_suburb, v_state, v_postcode, v_lat, v_lng, 'discovery', p_discovery_run_id, v_synthetic
  )
  returning id into v_business_id;

  perform private.add_business_identifier(v_org, v_business_id, 'provider_id', p_cfg.key, v_pid, 'discovery');
  if v_place is not null and p_cfg.store_place_ids then
    perform private.add_business_identifier(v_org, v_business_id, 'place_id', '', v_place, 'discovery');
  end if;
  perform private.add_business_identifier(v_org, v_business_id, 'abn', '', v_abn, 'discovery');
  perform private.add_business_identifier(v_org, v_business_id, 'acn', '', v_acn, 'discovery');
  perform private.add_business_identifier(v_org, v_business_id, 'domain', '', v_domain, 'discovery');
  perform private.add_business_identifier(v_org, v_business_id, 'phone', '', v_phone, 'discovery');

  insert into public.business_locations (
    organisation_id, business_id, provider_key, street, suburb, state, postcode, latitude, longitude, is_primary, is_synthetic
  ) values (v_org, v_business_id, p_cfg.key, v_street, v_suburb, v_state, v_postcode, v_lat, v_lng, true, v_synthetic);

  perform private.upsert_snapshot(v_business_id, p_cfg, 'search_businesses', v_pid, v_rating, v_reviews,
                                  v_categories, coalesce(p_item ->> 'completeness', 'complete'), v_synthetic);

  perform private.publish_event(
    v_org, 'business.discovered', 'business', v_business_id,
    jsonb_build_object('provider_key', p_cfg.key, 'discovery_run_id', p_discovery_run_id, 'source', 'discovery'),
    'business.discovered:' || v_business_id::text, 'automation', null, 'discovery',
    p_correlation_id, null, null, null, v_synthetic
  );

  if v_best_id is not null and v_best_score >= v_review then
    insert into public.business_match_candidates (
      organisation_id, business_id, candidate_business_id, score, signals, discovery_run_id
    ) values (v_org, v_business_id, v_best_id, v_best_score, v_best_signals, p_discovery_run_id)
    on conflict do nothing
    returning id into v_candidate_id;
    if v_candidate_id is not null then
      perform private.publish_event(
        v_org, 'business.match_suggested', 'business', v_business_id,
        jsonb_build_object('candidate_id', v_candidate_id, 'candidate_business_id', v_best_id, 'score', v_best_score),
        'business.match_suggested:' || v_candidate_id::text, 'automation', null, 'discovery',
        p_correlation_id, null, null, null, v_synthetic
      );
    end if;
  end if;

  return jsonb_build_object('outcome', 'new', 'business_id', v_business_id, 'candidate_id', v_candidate_id,
                            'score', case when v_best_id is not null then v_best_score end);
end;
$$;

create function private.merge_business_records(
  p_keep_id uuid, p_merge_id uuid, p_actor uuid, p_method text, p_candidate_id uuid, p_score numeric, p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep public.businesses%rowtype;
  v_merge public.businesses%rowtype;
  v_history_id uuid;
  v_snapshot jsonb;
  v_identifiers int;
  v_locations int;
  v_snapshots int;
  v_superseded int;
begin
  if p_keep_id = p_merge_id then
    raise exception 'A business cannot be merged into itself.' using errcode = '23514';
  end if;
  -- Lock in a stable order to avoid deadlocks between concurrent merges.
  perform 1 from public.businesses b where b.id in (p_keep_id, p_merge_id) order by b.id for update;
  select * into v_keep from public.businesses b where b.id = p_keep_id;
  select * into v_merge from public.businesses b where b.id = p_merge_id;
  if v_keep.id is null or v_merge.id is null or v_keep.organisation_id <> v_merge.organisation_id then
    raise exception 'Both businesses must exist in the same organisation.' using errcode = 'P0002';
  end if;
  if v_keep.status <> 'active' or v_merge.status <> 'active' then
    raise exception 'Only active businesses can be merged.' using errcode = '23514';
  end if;
  if v_keep.is_synthetic <> v_merge.is_synthetic then
    raise exception 'Synthetic and real businesses are never merged.' using errcode = '23514';
  end if;

  v_snapshot := to_jsonb(v_merge) || jsonb_build_object(
    'identifiers', (select coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'namespace', i.namespace, 'value', i.value)), '[]')
                    from public.business_identifiers i where i.business_id = p_merge_id)
  );

  delete from public.business_identifiers m
  where m.business_id = p_merge_id
    and exists (select 1 from public.business_identifiers k
                where k.business_id = p_keep_id and k.kind = m.kind and k.namespace = m.namespace and k.value = m.value);
  update public.business_identifiers set business_id = p_keep_id where business_id = p_merge_id;
  get diagnostics v_identifiers = row_count;

  delete from public.business_locations m
  where m.business_id = p_merge_id
    and exists (select 1 from public.business_locations k
                where k.business_id = p_keep_id and coalesce(lower(k.street), '') = coalesce(lower(m.street), '')
                  and coalesce(k.postcode, '') = coalesce(m.postcode, ''));
  update public.business_locations set business_id = p_keep_id, is_primary = false where business_id = p_merge_id;
  get diagnostics v_locations = row_count;

  -- One snapshot per provider: keep the newer.
  delete from public.external_business_snapshots k using public.external_business_snapshots m
  where k.business_id = p_keep_id and m.business_id = p_merge_id
    and k.provider_config_id = m.provider_config_id and k.fetched_at < m.fetched_at;
  delete from public.external_business_snapshots m using public.external_business_snapshots k
  where m.business_id = p_merge_id and k.business_id = p_keep_id and k.provider_config_id = m.provider_config_id;
  update public.external_business_snapshots set business_id = p_keep_id where business_id = p_merge_id;
  get diagnostics v_snapshots = row_count;

  update public.businesses set parent_business_id = p_keep_id where parent_business_id = p_merge_id;

  update public.businesses b set
    legal_entity_id = coalesce(b.legal_entity_id, v_merge.legal_entity_id),
    phone_e164 = coalesce(b.phone_e164, v_merge.phone_e164),
    website_domain = coalesce(b.website_domain, v_merge.website_domain),
    industry_key = coalesce(b.industry_key, v_merge.industry_key),
    parent_business_id = coalesce(b.parent_business_id, nullif(v_merge.parent_business_id, p_keep_id)),
    categories = (select coalesce(array_agg(distinct x), '{}') from (
                    select unnest(b.categories || v_merge.categories) as x limit 20) u),
    first_seen_at = least(b.first_seen_at, v_merge.first_seen_at),
    last_seen_at = greatest(b.last_seen_at, v_merge.last_seen_at)
  where b.id = p_keep_id;

  update public.businesses set status = 'merged', merged_into_id = p_keep_id where id = p_merge_id;

  update public.business_match_candidates
  set status = 'merged', decided_by = p_actor, decided_at = now(), decision_note = left(p_reason, 500)
  where status = 'pending'
    and least(business_id, candidate_business_id) = least(p_keep_id, p_merge_id)
    and greatest(business_id, candidate_business_id) = greatest(p_keep_id, p_merge_id);
  update public.business_match_candidates
  set status = 'superseded', decided_at = now(), decision_note = 'One of the pair was merged into another record.'
  where status = 'pending' and (business_id = p_merge_id or candidate_business_id = p_merge_id);
  get diagnostics v_superseded = row_count;

  insert into public.business_merge_history (
    organisation_id, kept_business_id, merged_business_id, candidate_id, method, score, reason,
    merged_snapshot, moved, decided_by
  ) values (
    v_keep.organisation_id, p_keep_id, p_merge_id, p_candidate_id, p_method, p_score, left(p_reason, 500),
    v_snapshot,
    jsonb_build_object('identifiers', v_identifiers, 'locations', v_locations, 'snapshots', v_snapshots,
                       'candidates_superseded', v_superseded),
    p_actor
  )
  returning id into v_history_id;

  perform private.write_audit(
    v_keep.organisation_id, 'user', p_actor::text, 'business.merged', 'business', p_keep_id::text, p_reason,
    jsonb_build_object('merged_business', private.business_summary(p_merge_id)),
    jsonb_build_object('kept_business', private.business_summary(p_keep_id), 'merge_history_id', v_history_id),
    null, 'businesses'
  );
  perform private.publish_event(
    v_keep.organisation_id, 'business.merged', 'business', p_keep_id,
    jsonb_build_object('merged_business_id', p_merge_id, 'method', p_method, 'candidate_id', p_candidate_id,
                       'score', p_score),
    'business.merged:' || p_merge_id::text, 'user', p_actor::text, 'businesses',
    null, null, null, null, v_keep.is_synthetic
  );
  return v_history_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.list_businesses(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_q text := nullif(trim(v_filters ->> 'q'), '');
  v_norm text;
  v_phone text;
  v_abn text;
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'active');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_rows jsonb;
begin
  perform private.require_permission(p_organisation_id, 'businesses.read');
  if v_status not in ('active', 'merged', 'archived', 'all') or v_synthetic not in ('all', 'synthetic', 'real') then
    raise exception 'Unknown business filter.' using errcode = '22023';
  end if;
  if v_q is not null then
    v_norm := private.normalise_business_name(v_q);
    v_phone := private.normalise_phone_au(v_q);
    v_abn := case when private.is_valid_abn(regexp_replace(v_q, '\s', '', 'g')) then regexp_replace(v_q, '\s', '', 'g') end;
  end if;
  if v_filters ? 'cursor' then
    v_cursor_at := (v_filters #>> '{cursor,created_at}')::timestamptz;
    v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
  end if;

  select coalesce(jsonb_agg(r order by (r ->> 'created_at')::timestamptz desc, r ->> 'id' desc), '[]'::jsonb)
  into v_rows
  from (
    select jsonb_build_object(
      'id', b.id, 'display_name', b.display_name, 'industry_key', b.industry_key, 'suburb', b.suburb,
      'state', b.state, 'postcode', b.postcode, 'phone_e164', b.phone_e164, 'website_domain', b.website_domain,
      'status', b.status, 'structure', b.structure, 'merged_into_id', b.merged_into_id,
      'is_synthetic', b.is_synthetic, 'first_seen_at', b.first_seen_at, 'last_seen_at', b.last_seen_at,
      'created_at', b.created_at,
      'rating', s.rating, 'review_count', s.review_count, 'snapshot_provider_key', s.provider_key,
      'snapshot_fetched_at', s.fetched_at, 'snapshot_completeness', s.completeness,
      'pending_candidates', (select count(*) from public.business_match_candidates mc
                             where mc.status = 'pending' and (mc.business_id = b.id or mc.candidate_business_id = b.id))
    ) as r
    from public.businesses b
    left join lateral (
      select x.rating, x.review_count, x.provider_key, x.fetched_at, x.completeness
      from public.external_business_snapshots x
      where x.business_id = b.id and x.retain_until > now()
      order by x.fetched_at desc limit 1
    ) s on true
    where b.organisation_id = p_organisation_id
      and (v_status = 'all' or b.status = v_status)
      and (v_synthetic = 'all' or b.is_synthetic = (v_synthetic = 'synthetic'))
      and (v_state is null or b.state = v_state)
      and (v_industry is null or b.industry_key = v_industry)
      and (v_q is null
           or b.normalised_name like '%' || v_norm || '%'
           or b.phone_e164 = v_phone
           or b.website_domain = lower(v_q)
           or b.postcode = v_q
           or (v_abn is not null and b.legal_entity_id in (
                 select le.id from public.legal_entities le where le.organisation_id = p_organisation_id and le.abn = v_abn)))
      and (v_cursor_at is null or (b.created_at, b.id) < (v_cursor_at, v_cursor_id))
    order by b.created_at desc, b.id desc
    limit v_limit + 1
  ) page;

  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality as t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then
                     jsonb_build_object('created_at', v_rows -> (v_limit - 1) ->> 'created_at',
                                        'id', v_rows -> (v_limit - 1) ->> 'id') end
  );
end;
$$;

create function public.get_business_detail(p_business_id uuid)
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
  perform private.require_permission(v_b.organisation_id, 'businesses.read');

  return jsonb_build_object(
    'business', to_jsonb(v_b) - 'organisation_id',
    'legal_entity', (select to_jsonb(le) - 'organisation_id' from public.legal_entities le where le.id = v_b.legal_entity_id),
    'parent', private.business_summary(v_b.parent_business_id),
    'merged_into', private.business_summary(v_b.merged_into_id),
    'children', (select coalesce(jsonb_agg(private.business_summary(c.id) order by c.display_name), '[]'::jsonb)
                 from (select b.id, b.display_name from public.businesses b
                       where b.parent_business_id = v_b.id order by b.display_name limit 50) c),
    'identifiers', (select coalesce(jsonb_agg(jsonb_build_object(
                      'kind', i.kind, 'namespace', i.namespace, 'value', i.value, 'source', i.source,
                      'match_rule', i.match_rule, 'match_confidence', i.match_confidence, 'created_at', i.created_at
                    ) order by i.kind, i.created_at), '[]'::jsonb)
                    from public.business_identifiers i where i.business_id = v_b.id),
    'locations', (select coalesce(jsonb_agg(jsonb_build_object(
                    'id', l.id, 'street', l.street, 'suburb', l.suburb, 'state', l.state, 'postcode', l.postcode,
                    'latitude', l.latitude, 'longitude', l.longitude, 'is_primary', l.is_primary,
                    'provider_key', l.provider_key, 'created_at', l.created_at
                  ) order by l.is_primary desc, l.created_at), '[]'::jsonb)
                  from public.business_locations l where l.business_id = v_b.id),
    'snapshots', (select coalesce(jsonb_agg(jsonb_build_object(
                    'provider_key', s.provider_key, 'capability', s.capability, 'rating', s.rating,
                    'review_count', s.review_count, 'categories', to_jsonb(s.categories), 'completeness', s.completeness,
                    'permitted_uses', to_jsonb(s.permitted_uses), 'fetched_at', s.fetched_at,
                    'retain_until', s.retain_until, 'is_synthetic', s.is_synthetic
                  ) order by s.fetched_at desc), '[]'::jsonb)
                  from public.external_business_snapshots s where s.business_id = v_b.id and s.retain_until > now()),
    'candidates', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', mc.id, 'score', mc.score, 'signals', mc.signals, 'status', mc.status,
                     'created_at', mc.created_at,
                     -- Merging keeps the earlier record (candidate_business_id).
                     'keeps_other', mc.business_id = v_b.id,
                     'other', private.business_summary(case when mc.business_id = v_b.id
                                                            then mc.candidate_business_id else mc.business_id end)
                   ) order by mc.score desc), '[]'::jsonb)
                   from public.business_match_candidates mc
                   where mc.status = 'pending' and (mc.business_id = v_b.id or mc.candidate_business_id = v_b.id)),
    'merge_history', (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', h.id, 'kept_business_id', h.kept_business_id, 'merged_business_id', h.merged_business_id,
                        'merged_name', h.merged_snapshot ->> 'display_name', 'method', h.method, 'score', h.score,
                        'reason', h.reason, 'moved', h.moved, 'decided_by', h.decided_by, 'created_at', h.created_at
                      ) order by h.created_at desc), '[]'::jsonb)
                      from public.business_merge_history h
                      where h.kept_business_id = v_b.id or h.merged_business_id = v_b.id)
  );
end;
$$;

create function public.list_match_candidates(p_organisation_id uuid, p_status text default 'pending', p_limit int default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'businesses.read');
  if p_status not in ('pending', 'merged', 'distinct', 'superseded') then
    raise exception 'Unknown candidate status "%".', p_status using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', mc.id, 'score', mc.score, 'signals', mc.signals, 'status', mc.status, 'created_at', mc.created_at,
      'decided_at', mc.decided_at, 'decision_note', mc.decision_note,
      'business', private.business_summary(mc.business_id),
      'candidate', private.business_summary(mc.candidate_business_id)
    ) order by mc.score desc, mc.created_at)
    from (select * from public.business_match_candidates m
          where m.organisation_id = p_organisation_id and m.status = p_status
          order by m.score desc, m.created_at
          limit least(greatest(coalesce(p_limit, 100), 1), 500)) mc
  ), '[]'::jsonb);
end;
$$;

create function public.merge_businesses(p_keep_business_id uuid, p_merge_business_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_user uuid;
begin
  select b.organisation_id into v_org from public.businesses b where b.id = p_keep_business_id;
  if v_org is null then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_org, 'businesses.manage');
  if p_reason is null or char_length(trim(p_reason)) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  return private.merge_business_records(p_keep_business_id, p_merge_business_id, v_user, 'manual', null, null, trim(p_reason));
end;
$$;

-- 'merge' keeps the existing record (candidate_business_id) and merges the
-- newer one into it; 'distinct' records that they are different businesses.
create function public.resolve_match_candidate(p_candidate_id uuid, p_decision text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.business_match_candidates%rowtype;
  v_user uuid;
  v_note text := nullif(trim(p_note), '');
  v_synthetic boolean;
begin
  select * into v_c from public.business_match_candidates m where m.id = p_candidate_id for update;
  if not found then
    raise exception 'Duplicate candidate not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'businesses.manage');
  if v_c.status <> 'pending' then
    raise exception 'This pair was already decided (%).', v_c.status using errcode = '23514';
  end if;
  if p_decision = 'distinct' and (v_note is null or char_length(v_note) < 5) then
    raise exception 'Say why they are different businesses (at least 5 characters).' using errcode = '22023';
  end if;
  if p_decision = 'merge' then
    perform private.merge_business_records(v_c.candidate_business_id, v_c.business_id, v_user, 'candidate', v_c.id, v_c.score,
                                           coalesce(v_note, 'Confirmed duplicate from the review queue.'));
  elsif p_decision = 'distinct' then
    update public.business_match_candidates
    set status = 'distinct', decided_by = v_user, decided_at = now(), decision_note = left(v_note, 500)
    where id = v_c.id;
    select b.is_synthetic into v_synthetic from public.businesses b where b.id = v_c.business_id;
    perform private.write_audit(
      v_c.organisation_id, 'user', v_user::text, 'business.match_resolved', 'business_match_candidate', v_c.id::text,
      v_note, jsonb_build_object('status', 'pending'), jsonb_build_object('status', 'distinct'), null, 'businesses'
    );
    perform private.publish_event(
      v_c.organisation_id, 'business.match_resolved', 'business', v_c.business_id,
      jsonb_build_object('candidate_id', v_c.id, 'candidate_business_id', v_c.candidate_business_id, 'decision', 'distinct'),
      'business.match_resolved:' || v_c.id::text, 'user', v_user::text, 'businesses',
      null, null, null, null, v_synthetic
    );
  else
    raise exception 'Decision must be "merge" or "distinct".' using errcode = '22023';
  end if;
end;
$$;

create function public.request_business_refresh(p_business_id uuid, p_provider_key text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_key text := nullif(trim(p_provider_key), '');
  v_event uuid;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'businesses.manage');
  if v_b.status <> 'active' then
    raise exception 'Only active businesses can be refreshed.' using errcode = '23514';
  end if;
  if v_key is null then
    select i.namespace into v_key from public.business_identifiers i
    where i.business_id = v_b.id and i.kind = 'provider_id'
    order by i.created_at desc limit 1;
  end if;
  if v_key is null or not exists (
    select 1 from public.business_identifiers i
    where i.business_id = v_b.id and i.kind = 'provider_id' and i.namespace = v_key
  ) then
    raise exception 'This business has no listing at that provider, so it cannot be refreshed there.' using errcode = '23514';
  end if;

  -- Repeated clicks within a minute collapse into one request.
  v_event := private.publish_event(
    v_b.organisation_id, 'business.refresh_requested', 'business', v_b.id,
    jsonb_build_object('provider_key', v_key),
    'business.refresh_requested:' || v_b.id::text || ':' || v_key || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    'user', v_user::text, 'businesses', null, null, null, null, v_b.is_synthetic
  );
  perform private.write_audit(
    v_b.organisation_id, 'user', v_user::text, 'business.refresh_requested', 'business', v_b.id::text, null,
    null, jsonb_build_object('provider_key', v_key, 'event_id', v_event), null, 'businesses'
  );
  return v_event;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Worker RPCs for business.refresh (service role only)
-- -----------------------------------------------------------------------------
create function public.business_refresh_begin(p_business_id uuid, p_provider_key text, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_pid text;
  v_freshness int;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_active');
  end if;
  select * into v_cfg from public.provider_configs c where c.organisation_id = v_b.organisation_id and c.key = p_provider_key;
  if not found then
    return jsonb_build_object('action', 'stop', 'reason', 'provider_not_found', 'message', 'The provider no longer exists.');
  end if;
  select i.value into v_pid from public.business_identifiers i
  where i.business_id = v_b.id and i.kind = 'provider_id' and i.namespace = v_cfg.key
  order by i.created_at desc limit 1;
  if v_pid is null then
    return jsonb_build_object('action', 'stop', 'reason', 'no_listing', 'message', 'The business has no listing at this provider.');
  end if;

  -- Freshness: do not pay again for data that is still fresh.
  select pc.freshness_seconds into v_freshness from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = 'get_business_details';
  if v_freshness is not null and exists (
    select 1 from public.external_business_snapshots s
    where s.business_id = v_b.id and s.provider_config_id = v_cfg.id
      and s.capability = 'get_business_details' and s.retain_until > now()
      and s.fetched_at > now() - make_interval(secs => v_freshness)
  ) then
    perform private.publish_event(
      v_b.organisation_id, 'business.refreshed', 'business', v_b.id,
      jsonb_build_object('provider_key', v_cfg.key, 'outcome', 'fresh', 'changed_fields', 0),
      'business.refreshed:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_b.is_synthetic
    );
    return jsonb_build_object('action', 'skip', 'reason', 'fresh');
  end if;

  v_decision := private.provider_call_begin(
    v_b.organisation_id, v_cfg.id, 'get_business_details', 'display', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':details', null, v_b.id
  );
  if v_decision ->> 'decision' = 'defer' then
    return jsonb_build_object('action', 'defer', 'reason', v_decision ->> 'reason',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int, 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    return jsonb_build_object('action', 'stop', 'reason', coalesce(v_decision ->> 'reason_code', 'rejected'),
                              'message', coalesce(v_decision ->> 'message', 'The provider call was not allowed.'));
  end if;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_b.organisation_id;
  return jsonb_build_object(
    'action', 'fetch', 'request_id', (v_decision ->> 'request_id')::bigint, 'business_id', v_b.id,
    'provider_business_id', v_pid, 'provider', v_decision -> 'provider', 'execution_mode', v_mode
  );
end;
$$;

create function public.business_refresh_record(
  p_business_id uuid,
  p_job_id uuid,
  p_lease_token uuid,
  p_request_id bigint,
  p_outcome text,
  p_latency_ms int,
  p_details jsonb,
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
  v_cfg public.provider_configs%rowtype;
  v_b public.businesses%rowtype;
  v_finish jsonb;
  v_before public.external_business_snapshots%rowtype;
  v_abn text;
  v_acn text;
  v_legal_id uuid;
  v_rating numeric;
  v_reviews int;
  v_categories text[];
  v_changed int := 0;
  v_loc jsonb;
  v_synthetic boolean;
begin
  if p_outcome not in ('ok', 'not_found') then
    raise exception 'Use finish_provider_request for failed calls.' using errcode = '22023';
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.organisation_id = v_job.organisation_id and r.job_id = p_job_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_finish := private.provider_call_finish(
    p_request_id, p_outcome, null, p_latency_ms, case when p_outcome = 'ok' then 1 else 0 end,
    p_completeness, null, p_is_synthetic
  );
  if (v_finish ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'outcome', v_finish ->> 'status', 'changed_fields', 0);
  end if;

  select * into v_cfg from public.provider_configs c where c.id = v_req.provider_config_id;
  select * into v_b from public.businesses b where b.id = private.resolve_business(p_business_id) for update;
  v_synthetic := v_b.is_synthetic or coalesce(p_is_synthetic, false);

  if p_outcome = 'not_found' then
    -- A listing the provider no longer returns is an observation, not proof
    -- that the business closed. Nothing is changed.
    perform private.publish_event(
      v_b.organisation_id, 'business.refreshed', 'business', v_b.id,
      jsonb_build_object('provider_key', v_cfg.key, 'outcome', 'not_found', 'changed_fields', 0),
      'business.refreshed:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_synthetic
    );
    return jsonb_build_object('duplicate', false, 'outcome', 'not_found', 'changed_fields', 0);
  end if;

  if p_details is null or jsonb_typeof(p_details) <> 'object' then
    raise exception 'Business details are required.' using errcode = '22023';
  end if;
  v_abn := regexp_replace(coalesce(p_details ->> 'abn', ''), '\s', '', 'g');
  v_acn := regexp_replace(coalesce(p_details ->> 'acn', ''), '\s', '', 'g');
  if v_abn <> '' and private.is_valid_abn(v_abn) then
    insert into public.legal_entities (organisation_id, abn, acn, legal_name, is_synthetic)
    values (v_b.organisation_id, v_abn, case when private.is_valid_acn(v_acn) then v_acn end,
            left(nullif(trim(p_details ->> 'legal_name'), ''), 300), v_synthetic)
    on conflict (organisation_id, abn) do update set
      acn = coalesce(public.legal_entities.acn, excluded.acn),
      legal_name = coalesce(public.legal_entities.legal_name, excluded.legal_name)
    returning id into v_legal_id;
    perform private.add_business_identifier(v_b.organisation_id, v_b.id, 'abn', '', v_abn, 'refresh');
  end if;
  if private.is_valid_acn(v_acn) then
    perform private.add_business_identifier(v_b.organisation_id, v_b.id, 'acn', '', v_acn, 'refresh');
  end if;

  update public.businesses b set
    legal_entity_id = coalesce(b.legal_entity_id, v_legal_id),
    phone_e164 = coalesce(b.phone_e164, private.normalise_phone_au(p_details ->> 'phone')),
    website_domain = coalesce(b.website_domain, private.normalise_domain(p_details ->> 'website')),
    last_refreshed_at = now(),
    last_seen_at = now()
  where b.id = v_b.id;

  if jsonb_typeof(p_details -> 'locations') = 'array' then
    for v_loc in select e from jsonb_array_elements(p_details -> 'locations') e limit 50 loop
      insert into public.business_locations (
        organisation_id, business_id, provider_key, provider_location_id, street, suburb, state, postcode,
        latitude, longitude, is_synthetic
      )
      select v_b.organisation_id, v_b.id, v_cfg.key, left(v_loc ->> 'provider_location_id', 200),
             left(nullif(trim(v_loc ->> 'street'), ''), 200), left(nullif(trim(v_loc ->> 'suburb'), ''), 120),
             st.code, case when v_loc ->> 'postcode' ~ '^[0-9]{4}$' then v_loc ->> 'postcode' end,
             case when jsonb_typeof(v_loc -> 'latitude') = 'number' then round((v_loc ->> 'latitude')::numeric, 6) end,
             case when jsonb_typeof(v_loc -> 'longitude') = 'number' then round((v_loc ->> 'longitude')::numeric, 6) end,
             v_synthetic
      from (select 1) one
      left join public.au_states st on st.code = upper(v_loc ->> 'state')
      on conflict do nothing;
    end loop;
  end if;

  if jsonb_typeof(p_details -> 'rating') = 'number' and (p_details ->> 'rating')::numeric between 1 and 5 then
    v_rating := round((p_details ->> 'rating')::numeric, 1);
  end if;
  if jsonb_typeof(p_details -> 'review_count') = 'number' and (p_details ->> 'review_count')::numeric >= 0 then
    v_reviews := least((p_details ->> 'review_count')::numeric, 2147483647)::int;
  end if;
  select coalesce(array_agg(distinct left(trim(x), 80)) filter (where trim(x) <> ''), '{}') into v_categories
  from (select jsonb_array_elements_text(case when jsonb_typeof(p_details -> 'categories') = 'array'
                                              then p_details -> 'categories' else '[]'::jsonb end) as x limit 20) cats;

  select * into v_before from public.external_business_snapshots s
  where s.business_id = v_b.id and s.provider_config_id = v_cfg.id;
  v_changed := (case when v_before.rating is distinct from v_rating then 1 else 0 end)
             + (case when v_before.review_count is distinct from v_reviews then 1 else 0 end)
             + (case when v_before.categories is distinct from v_categories then 1 else 0 end);
  perform private.upsert_snapshot(
    v_b.id, v_cfg, 'get_business_details', coalesce(p_details ->> 'provider_business_id', v_before.provider_business_id),
    v_rating, v_reviews, v_categories, coalesce(p_completeness, 'complete'), v_synthetic
  );

  perform private.publish_event(
    v_b.organisation_id, 'business.refreshed', 'business', v_b.id,
    jsonb_build_object('provider_key', v_cfg.key, 'outcome', 'refreshed', 'changed_fields', v_changed),
    'business.refreshed:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
    v_job.correlation_id, v_job.event_id, null, null, v_synthetic
  );
  return jsonb_build_object('duplicate', false, 'outcome', 'refreshed', 'changed_fields', v_changed);
end;
$$;

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'business.refresh',
  'Refreshes one business from its data provider unless its cached data is still fresh.',
  'business', 'jobs_default', 5, 15, 900, 90, '{all_automation,provider_calls}', null
);

insert into public.event_subscriptions (event_type, handler_key) values
  ('business.refresh_requested', 'business.refresh');

-- -----------------------------------------------------------------------------
-- 8. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.legal_entities enable row level security;
alter table public.businesses enable row level security;
alter table public.business_locations enable row level security;
alter table public.business_identifiers enable row level security;
alter table public.business_match_candidates enable row level security;
alter table public.business_merge_history enable row level security;
alter table public.external_business_snapshots enable row level security;

create policy legal_entities_read on public.legal_entities
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy businesses_read on public.businesses
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_locations_read on public.business_locations
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_identifiers_read on public.business_identifiers
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_match_candidates_read on public.business_match_candidates
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_merge_history_read on public.business_merge_history
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy external_business_snapshots_read on public.external_business_snapshots
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));

grant select on public.legal_entities, public.businesses, public.business_locations, public.business_identifiers,
  public.business_match_candidates, public.business_merge_history, public.external_business_snapshots to authenticated;
grant all on public.legal_entities, public.businesses, public.business_locations, public.business_identifiers,
  public.business_match_candidates, public.business_merge_history, public.external_business_snapshots to service_role;

revoke execute on function
  public.list_businesses(uuid, jsonb, int),
  public.get_business_detail(uuid),
  public.list_match_candidates(uuid, text, int),
  public.merge_businesses(uuid, uuid, text),
  public.resolve_match_candidate(uuid, text, text),
  public.request_business_refresh(uuid, text),
  public.business_refresh_begin(uuid, text, uuid, uuid),
  public.business_refresh_record(uuid, uuid, uuid, bigint, text, int, jsonb, text, boolean)
from public, anon;

grant execute on function
  public.list_businesses(uuid, jsonb, int),
  public.get_business_detail(uuid),
  public.list_match_candidates(uuid, text, int),
  public.merge_businesses(uuid, uuid, text),
  public.resolve_match_candidate(uuid, text, text),
  public.request_business_refresh(uuid, text)
to authenticated;

revoke execute on function
  public.business_refresh_begin(uuid, text, uuid, uuid),
  public.business_refresh_record(uuid, uuid, uuid, bigint, text, int, jsonb, text, boolean)
from authenticated;

grant execute on function
  public.business_refresh_begin(uuid, text, uuid, uuid),
  public.business_refresh_record(uuid, uuid, uuid, bigint, text, int, jsonb, text, boolean)
to service_role;
