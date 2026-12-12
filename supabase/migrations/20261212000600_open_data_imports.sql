-- =============================================================================
-- Open-data business imports (Perth data POC, step 1)
--
-- Staff load businesses from open datasets that may be stored, from a file
-- they downloaded themselves (the application makes no network call):
--
--   osm  OpenStreetMap (ODbL 1.0): names, addresses, phones, websites and
--        categories. Creates businesses and matches them to existing ones
--        with the same rules as discovery.
--   abr  ABN Bulk Extract (CC BY 3.0 AU): ABNs, ACNs and registered names.
--        Match only: it attaches an ABN to a business that already exists
--        (same postcode, same name) and never creates businesses, so the CRM
--        is not flooded with entities that trade from no shopfront. Sole
--        traders' personal names are dropped by the converter before upload.
--
-- Nothing from Google is imported. Imports run in batches (at most 250
-- items) so a large file never needs one long transaction; each batch is
-- idempotent by sequence number.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Sources and identifiers
-- -----------------------------------------------------------------------------
-- Imported rows are keyed under these provider namespaces. Provider configs
-- may not use the prefix, so a configured provider can never collide.
alter table public.provider_configs
  add constraint provider_configs_key_not_dataset check (key !~ '^dataset_');

alter table public.business_identifiers drop constraint business_identifiers_source_check;
alter table public.business_identifiers
  add constraint business_identifiers_source_check check (source in ('discovery', 'refresh', 'manual', 'import'));

drop function private.ingest_business(public.provider_configs, jsonb, jsonb, text, text, uuid, uuid, boolean);

-- Ingests one normalised record: a provider search result (p_source
-- 'discovery') or an open-data import row (p_source 'import', with a
-- transient provider_configs value whose id is null, so no snapshot is
-- stored). Returns {outcome: new|matched|filtered|invalid, business_id,
-- candidate_id, rule, score}. Unchanged from 20261211000700 apart from
-- p_source.
create function private.ingest_business(
  p_cfg public.provider_configs,
  p_item jsonb,
  p_criteria jsonb,
  p_state text,
  p_industry_key text,
  p_discovery_run_id uuid,
  p_correlation_id uuid,
  p_is_synthetic boolean,
  p_source text default 'discovery'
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
  if p_source is null or p_source not in ('discovery', 'import') then
    raise exception 'Unknown business source "%".', p_source using errcode = '22023';
  end if;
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
    perform private.add_business_identifier(v_org, v_business_id, 'provider_id', p_cfg.key, v_pid, p_source, v_rule, v_conf);
    if v_place is not null and p_cfg.store_place_ids then
      perform private.add_business_identifier(v_org, v_business_id, 'place_id', '', v_place, p_source, v_rule, v_conf);
    end if;
    if v_abn is not null then
      insert into public.legal_entities (organisation_id, abn, acn, is_synthetic)
      values (v_org, v_abn, v_acn, v_synthetic)
      on conflict (organisation_id, abn) do update set acn = coalesce(public.legal_entities.acn, excluded.acn)
      returning id into v_legal_id;
      perform private.add_business_identifier(v_org, v_business_id, 'abn', '', v_abn, p_source);
    end if;
    perform private.add_business_identifier(v_org, v_business_id, 'acn', '', v_acn, p_source);
    perform private.add_business_identifier(v_org, v_business_id, 'domain', '', v_domain, p_source);
    perform private.add_business_identifier(v_org, v_business_id, 'phone', '', v_phone, p_source);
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
    v_phone, v_street, v_suburb, v_state, v_postcode, v_lat, v_lng, p_source, p_discovery_run_id, v_synthetic
  )
  returning id into v_business_id;

  perform private.add_business_identifier(v_org, v_business_id, 'provider_id', p_cfg.key, v_pid, p_source);
  if v_place is not null and p_cfg.store_place_ids then
    perform private.add_business_identifier(v_org, v_business_id, 'place_id', '', v_place, p_source);
  end if;
  perform private.add_business_identifier(v_org, v_business_id, 'abn', '', v_abn, p_source);
  perform private.add_business_identifier(v_org, v_business_id, 'acn', '', v_acn, p_source);
  perform private.add_business_identifier(v_org, v_business_id, 'domain', '', v_domain, p_source);
  perform private.add_business_identifier(v_org, v_business_id, 'phone', '', v_phone, p_source);

  insert into public.business_locations (
    organisation_id, business_id, provider_key, street, suburb, state, postcode, latitude, longitude, is_primary, is_synthetic
  ) values (v_org, v_business_id, p_cfg.key, v_street, v_suburb, v_state, v_postcode, v_lat, v_lng, true, v_synthetic);

  perform private.upsert_snapshot(v_business_id, p_cfg, 'search_businesses', v_pid, v_rating, v_reviews,
                                  v_categories, coalesce(p_item ->> 'completeness', 'complete'), v_synthetic);

  perform private.publish_event(
    v_org, 'business.discovered', 'business', v_business_id,
    jsonb_build_object('provider_key', p_cfg.key, 'discovery_run_id', p_discovery_run_id, 'source', p_source),
    'business.discovered:' || v_business_id::text, 'automation', null, case when p_source = 'import' then 'imports' else 'discovery' end,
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
        'business.match_suggested:' || v_candidate_id::text, 'automation', null, case when p_source = 'import' then 'imports' else 'discovery' end,
        p_correlation_id, null, null, null, v_synthetic
      );
    end if;
  end if;

  return jsonb_build_object('outcome', 'new', 'business_id', v_business_id, 'candidate_id', v_candidate_id,
                            'score', case when v_best_id is not null then v_best_score end);
end;
$$;
-- -----------------------------------------------------------------------------
-- 2. Import records
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'business_import',
  'An open-data import: batches are uploaded while it is running.',
  array['running'],
  array['completed', 'failed', 'cancelled'],
  array[['running', 'completed'], ['running', 'failed'], ['running', 'cancelled']]
);

create table public.business_imports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  dataset text not null check (dataset in ('osm', 'abr')),
  status text not null default 'running',
  file_name text check (file_name is null or char_length(file_name) <= 200),
  region_label text not null check (char_length(region_label) between 1 and 80),
  -- Recorded with the import so the attribution travels with the data.
  licence text not null,
  attribution text not null,
  batches_received int not null default 0 check (batches_received >= 0),
  items_received int not null default 0 check (items_received >= 0),
  businesses_created int not null default 0 check (businesses_created >= 0),
  businesses_matched int not null default 0 check (businesses_matched >= 0),
  businesses_enriched int not null default 0 check (businesses_enriched >= 0),
  candidates_created int not null default 0 check (candidates_created >= 0),
  items_unmatched int not null default 0 check (items_unmatched >= 0),
  items_ambiguous int not null default 0 check (items_ambiguous >= 0),
  items_invalid int not null default 0 check (items_invalid >= 0),
  failure_reason text check (failure_reason is null or char_length(failure_reason) <= 500),
  is_synthetic boolean not null default false,
  requested_by uuid references public.profiles (id) on delete set null,
  correlation_id uuid not null default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index business_imports_org_idx on public.business_imports (organisation_id, created_at desc);

create trigger business_imports_state_machine
  before insert or update of status on public.business_imports
  for each row execute function private.enforce_state_machine('business_import');

create trigger business_imports_set_updated_at
  before update on public.business_imports
  for each row execute function private.set_updated_at();

-- One row per accepted batch: makes a repeated upload of the same batch a no-op.
create table public.business_import_batches (
  import_id uuid not null references public.business_imports (id) on delete cascade,
  seq int not null check (seq between 1 and 100000),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  items int not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (import_id, seq)
);

insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('business.import_started', 1, 'business_import', 'Staff started importing businesses from an open dataset file.', true),
  ('business.import_finished', 1, 'business_import', 'An open-data import completed, failed or was cancelled.', true);

-- -----------------------------------------------------------------------------
-- 3. Internals
-- -----------------------------------------------------------------------------
create function private.import_dataset_licence(p_dataset text, out licence text, out attribution text)
language sql
immutable
set search_path = ''
as $$
  select
    case p_dataset when 'osm' then 'ODbL 1.0' when 'abr' then 'CC BY 3.0 AU' end,
    case p_dataset
      when 'osm' then '© OpenStreetMap contributors, available under the Open Database Licence (openstreetmap.org/copyright).'
      when 'abr' then 'Contains ABN Bulk Extract data from the Australian Business Register, licensed under CC BY 3.0 AU.'
    end;
$$;

-- ABR enrichment: attaches an ABN to the one active business in the same
-- postcode whose normalised name equals one of the entity's names. Returns
-- enriched | unmatched | ambiguous | invalid. Never creates a business and
-- never replaces a legal entity a person or a provider already set.
create function private.enrich_business_from_abr(p_organisation_id uuid, p_item jsonb, p_is_synthetic boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_abn text := regexp_replace(coalesce(p_item ->> 'abn', ''), '\s', '', 'g');
  v_acn text := regexp_replace(coalesce(p_item ->> 'acn', ''), '\s', '', 'g');
  v_postcode text := case when p_item ->> 'postcode' ~ '^[0-9]{4}$' then p_item ->> 'postcode' end;
  v_names text[];
  v_matches uuid[];
  v_business uuid;
  v_legal uuid;
begin
  if not private.is_valid_abn(v_abn) or v_postcode is null or jsonb_typeof(p_item -> 'names') <> 'array' then
    return 'invalid';
  end if;
  if v_acn = '' or not private.is_valid_acn(v_acn) then
    v_acn := null;
  end if;
  select coalesce(array_agg(distinct n) filter (where n <> ''), '{}') into v_names
  from (select left(private.normalise_business_name(left(x, 200)), 200) as n
        from jsonb_array_elements_text(p_item -> 'names') x limit 10) names;
  if cardinality(v_names) = 0 then
    return 'invalid';
  end if;

  select coalesce(array_agg(b.id), '{}') into v_matches
  from (select b.id from public.businesses b
        where b.organisation_id = p_organisation_id and b.status = 'active'
          and b.is_synthetic = coalesce(p_is_synthetic, false)
          and b.postcode = v_postcode and b.normalised_name = any (v_names)
        limit 3) b;
  if cardinality(v_matches) = 0 then
    return 'unmatched';
  end if;
  if cardinality(v_matches) > 1 then
    return 'ambiguous';
  end if;
  v_business := v_matches[1];

  insert into public.legal_entities (organisation_id, abn, acn, is_synthetic)
  values (p_organisation_id, v_abn, v_acn, coalesce(p_is_synthetic, false))
  on conflict (organisation_id, abn) do update set acn = coalesce(public.legal_entities.acn, excluded.acn)
  returning id into v_legal;

  update public.businesses set legal_entity_id = coalesce(legal_entity_id, v_legal), last_seen_at = now()
  where id = v_business;
  perform private.add_business_identifier(p_organisation_id, v_business, 'abn', '', v_abn, 'import', 'abr_name_postcode', 1);
  perform private.add_business_identifier(p_organisation_id, v_business, 'acn', '', v_acn, 'import', 'abr_name_postcode', 1);
  perform private.add_business_identifier(p_organisation_id, v_business, 'provider_id', 'dataset_abr', v_abn, 'import',
                                          'abr_name_postcode', 1);
  return 'enriched';
end;
$$;

create function private.finish_business_import(p_import_id uuid, p_status text, p_reason text, p_actor uuid)
returns public.business_imports
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_imp public.business_imports%rowtype;
begin
  update public.business_imports
  set status = p_status, finished_at = now(), failure_reason = left(p_reason, 500)
  where id = p_import_id and status = 'running'
  returning * into v_imp;
  if not found then
    select * into v_imp from public.business_imports where id = p_import_id;
    return v_imp;
  end if;
  perform private.publish_event(
    v_imp.organisation_id, 'business.import_finished', 'business_import', v_imp.id,
    jsonb_build_object(
      'dataset', v_imp.dataset, 'status', v_imp.status, 'items_received', v_imp.items_received,
      'businesses_created', v_imp.businesses_created, 'businesses_matched', v_imp.businesses_matched,
      'businesses_enriched', v_imp.businesses_enriched, 'items_invalid', v_imp.items_invalid
    ),
    'business.import_finished:' || v_imp.id::text, case when p_actor is null then 'automation' else 'user' end,
    p_actor::text, 'imports', v_imp.correlation_id, null, null, null, v_imp.is_synthetic
  );
  return v_imp;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Staff RPCs (businesses.manage)
-- -----------------------------------------------------------------------------
create function public.start_business_import(
  p_organisation_id uuid, p_dataset text, p_region_label text, p_file_name text, p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'businesses.manage');
  v_region text := nullif(trim(coalesce(p_region_label, '')), '');
  v_file text := left(nullif(trim(coalesce(p_file_name, '')), ''), 200);
  v_lic record;
  v_imp public.business_imports%rowtype;
begin
  if p_dataset is null or p_dataset not in ('osm', 'abr') then
    raise exception 'Choose OpenStreetMap or the ABN Bulk Extract.' using errcode = '22023';
  end if;
  if v_region is null or char_length(v_region) > 80 then
    raise exception 'Give the import a region of up to 80 characters, such as Perth.' using errcode = '22023';
  end if;
  select * into v_lic from private.import_dataset_licence(p_dataset);
  insert into public.business_imports (
    organisation_id, dataset, file_name, region_label, licence, attribution, is_synthetic, requested_by
  ) values (
    p_organisation_id, p_dataset, v_file, v_region, v_lic.licence, v_lic.attribution, coalesce(p_is_synthetic, false), v_user
  )
  returning * into v_imp;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'business.import_started', 'business_import', v_imp.id::text, null, null,
    jsonb_build_object('dataset', p_dataset, 'region_label', v_region, 'file_name', v_file,
                       'is_synthetic', v_imp.is_synthetic),
    v_imp.correlation_id, 'imports'
  );
  perform private.publish_event(
    p_organisation_id, 'business.import_started', 'business_import', v_imp.id,
    jsonb_build_object('dataset', p_dataset, 'region_label', v_region),
    'business.import_started:' || v_imp.id::text, 'user', v_user::text, 'imports', v_imp.correlation_id,
    null, null, null, v_imp.is_synthetic
  );
  return jsonb_build_object('import_id', v_imp.id, 'attribution', v_imp.attribution);
end;
$$;

-- One batch (at most 250 items). Re-sending a batch already accepted
-- returns its first result with duplicate = true.
create function public.import_business_batch(p_import_id uuid, p_seq int, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_imp public.business_imports%rowtype;
  v_user uuid;
  v_prior jsonb;
  v_cfg public.provider_configs%rowtype;
  v_item jsonb;
  v_result jsonb;
  v_outcome text;
  v_state text;
  v_industry text;
  v_created int := 0;
  v_matched int := 0;
  v_enriched int := 0;
  v_candidates int := 0;
  v_unmatched int := 0;
  v_ambiguous int := 0;
  v_invalid int := 0;
  v_counts jsonb;
begin
  select * into v_imp from public.business_imports i where i.id = p_import_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_imp.organisation_id, 'businesses.manage');

  select b.result into v_prior from public.business_import_batches b where b.import_id = p_import_id and b.seq = p_seq;
  if found then
    return v_prior || jsonb_build_object('duplicate', true);
  end if;
  if v_imp.status <> 'running' then
    raise exception 'This import is %; start a new import to load more data.', v_imp.status using errcode = '23514';
  end if;
  if p_seq is null or p_seq < 1 or p_seq > 100000 then
    raise exception 'Batch number must be between 1 and 100000.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0
     or jsonb_array_length(p_items) > 250 then
    raise exception 'A batch holds between 1 and 250 items.' using errcode = '22023';
  end if;

  -- A transient provider value: imported rows are keyed under dataset_<name>
  -- and, with no id, no provider snapshot is written.
  v_cfg.organisation_id := v_imp.organisation_id;
  v_cfg.key := 'dataset_' || v_imp.dataset;
  v_cfg.is_synthetic := false;
  v_cfg.store_place_ids := false;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    if jsonb_typeof(v_item) <> 'object' then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    if v_imp.dataset = 'abr' then
      v_outcome := private.enrich_business_from_abr(v_imp.organisation_id, v_item, v_imp.is_synthetic);
      case v_outcome
        when 'enriched' then v_enriched := v_enriched + 1;
        when 'unmatched' then v_unmatched := v_unmatched + 1;
        when 'ambiguous' then v_ambiguous := v_ambiguous + 1;
        else v_invalid := v_invalid + 1;
      end case;
      continue;
    end if;

    v_state := upper(nullif(trim(v_item ->> 'state'), ''));
    if v_state is null or not exists (select 1 from public.au_states s where s.code = v_state)
       or coalesce(v_item ->> 'provider_business_id', '') !~ '^osm:(node|way|relation)/[0-9]{1,15}$' then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    v_industry := nullif(v_item ->> 'industry_key', '');
    if v_industry is not null and not exists (select 1 from public.industries i where i.key = v_industry) then
      v_industry := null;
    end if;
    -- Imports carry no rating, review count, place ID or ABN: those come
    -- from their own sources.
    v_item := v_item - 'rating' - 'review_count' - 'place_id' - 'abn' - 'acn' - 'is_synthetic';
    v_result := private.ingest_business(
      v_cfg, v_item, '{}'::jsonb, v_state, v_industry, null, v_imp.correlation_id, v_imp.is_synthetic, 'import'
    );
    case v_result ->> 'outcome'
      when 'new' then v_created := v_created + 1;
      when 'matched' then v_matched := v_matched + 1;
      else v_invalid := v_invalid + 1;
    end case;
    if v_result ->> 'candidate_id' is not null then
      v_candidates := v_candidates + 1;
    end if;
  end loop;

  v_counts := jsonb_build_object(
    'seq', p_seq, 'items', jsonb_array_length(p_items), 'businesses_created', v_created,
    'businesses_matched', v_matched, 'businesses_enriched', v_enriched, 'candidates_created', v_candidates,
    'items_unmatched', v_unmatched, 'items_ambiguous', v_ambiguous, 'items_invalid', v_invalid
  );
  insert into public.business_import_batches (import_id, seq, organisation_id, items, result)
  values (p_import_id, p_seq, v_imp.organisation_id, jsonb_array_length(p_items), v_counts);

  update public.business_imports set
    batches_received = batches_received + 1,
    items_received = items_received + jsonb_array_length(p_items),
    businesses_created = businesses_created + v_created,
    businesses_matched = businesses_matched + v_matched,
    businesses_enriched = businesses_enriched + v_enriched,
    candidates_created = candidates_created + v_candidates,
    items_unmatched = items_unmatched + v_unmatched,
    items_ambiguous = items_ambiguous + v_ambiguous,
    items_invalid = items_invalid + v_invalid
  where id = p_import_id;

  return v_counts || jsonb_build_object('duplicate', false);
end;
$$;

create function public.finish_business_import(p_import_id uuid, p_status text, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_imp public.business_imports%rowtype;
  v_user uuid;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 500);
begin
  select * into v_imp from public.business_imports i where i.id = p_import_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_imp.organisation_id, 'businesses.manage');
  if p_status is null or p_status not in ('completed', 'cancelled', 'failed') then
    raise exception 'An import finishes as completed, cancelled or failed.' using errcode = '22023';
  end if;
  if p_status <> 'completed' and v_reason is null then
    raise exception 'Give a reason for stopping the import.' using errcode = '22023';
  end if;
  if v_imp.status <> 'running' then
    if v_imp.status = p_status then
      return jsonb_build_object('import_id', v_imp.id, 'status', v_imp.status, 'duplicate', true);
    end if;
    raise exception 'This import is already %.', v_imp.status using errcode = '23514';
  end if;
  v_imp := private.finish_business_import(p_import_id, p_status, v_reason, v_user);
  perform private.write_audit(
    v_imp.organisation_id, 'user', v_user::text, 'business.import_finished', 'business_import', v_imp.id::text, v_reason,
    null,
    jsonb_build_object('status', v_imp.status, 'items_received', v_imp.items_received,
                       'businesses_created', v_imp.businesses_created, 'businesses_matched', v_imp.businesses_matched,
                       'businesses_enriched', v_imp.businesses_enriched, 'items_invalid', v_imp.items_invalid),
    v_imp.correlation_id, 'imports'
  );
  return jsonb_build_object('import_id', v_imp.id, 'status', v_imp.status, 'duplicate', false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.business_imports enable row level security;
alter table public.business_import_batches enable row level security;

create policy business_imports_read on public.business_imports
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_import_batches_read on public.business_import_batches
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));

grant select on public.business_imports, public.business_import_batches to authenticated;
grant all on public.business_imports, public.business_import_batches to service_role;

revoke execute on function
  public.start_business_import(uuid, text, text, text, boolean),
  public.import_business_batch(uuid, int, jsonb),
  public.finish_business_import(uuid, text, text)
from public, anon;

grant execute on function
  public.start_business_import(uuid, text, text, text, boolean),
  public.import_business_batch(uuid, int, jsonb),
  public.finish_business_import(uuid, text, text)
to authenticated;
