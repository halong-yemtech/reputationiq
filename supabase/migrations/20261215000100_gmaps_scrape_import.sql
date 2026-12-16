-- =============================================================================
-- Google Maps scrape import (Perth data POC, owner decision of 2026-12-15)
--
-- The owner decided to store Google Maps listings and reviews that were
-- collected by a third-party scraping service (scrape.ly) and exported as two
-- JSON files, so the proof of concept runs on real Perth businesses instead
-- of mock data. For this one dataset that reverses the 2026-12-12 rule that
-- nothing from Google is stored (docs/COMPLIANCE.md §5 and §6,
-- docs/DATA_IMPORTS.md §9). The content has no licence: Google's terms do
-- not permit scraping or storing it. That fact and the decision travel with
-- every import record and with the source configuration.
--
--   * Provider kind 'file' records where stored data came from without being
--     callable: every capability of a file source stays disabled (a trigger
--     refuses enabling one) and the adapter runtime does not accept the kind.
--     Its capability rows say what the stored data may be used for
--     (discovery, display, analysis) and how long it is kept: 3650 days, the
--     owner's choice and the system maximum.
--   * Dataset 'gmaps_scrape' on business_imports. Listings go through the
--     same ingest and matching as discovery and keep the rating, the review
--     count and the place ID. Reviews go to review_cache under one review
--     retrieval per business, with the reviewer's name as Google showed it
--     (the owner's choice); the local rules assessor then runs as after any
--     retrieval. Reviewer IDs, profile links, photos, owner replies and
--     review images are not imported.
--   * Needs businesses.manage and providers.manage; reviews also need
--     reviews.analyse. Always real data, never synthetic.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Provider kind 'file'
-- -----------------------------------------------------------------------------
alter table public.provider_configs drop constraint provider_configs_kind_check;
alter table public.provider_configs
  add constraint provider_configs_kind_check check (kind in ('mock', 'http', 'file'));

-- "Anything that is not mock needs a base URL" becomes "HTTP needs one". The
-- original check is unnamed, so it is found by its definition.
do $$
declare
  v_names text[];
begin
  select array_agg(c.conname) into v_names
  from pg_constraint c
  where c.conrelid = 'public.provider_configs'::regclass and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ~ 'kind = ''mock''::text\)\s+OR\s+\(base_url IS NOT NULL\)';
  if coalesce(cardinality(v_names), 0) <> 1 then
    raise exception 'Expected one base URL check on provider_configs, found %.', coalesce(cardinality(v_names), 0);
  end if;
  execute format('alter table public.provider_configs drop constraint %I', v_names[1]);
end;
$$;

alter table public.provider_configs
  add constraint provider_configs_http_base_url check (kind <> 'http' or base_url is not null);

-- A file source is fixed when it is created: what its data may be used for
-- and how long it is kept cannot be widened later. Only its status moves,
-- and a capability row may be added (by a later migration) only disabled.
create function private.protect_file_provider_capability()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.provider_configs c where c.id = new.provider_config_id and c.kind = 'file')
     and (tg_op = 'UPDATE' or new.is_enabled) then
    raise exception 'A file source is never called, and its capabilities cannot be changed.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger provider_capabilities_file_source_fixed
  before insert or update on public.provider_capabilities
  for each row execute function private.protect_file_provider_capability();

create function private.protect_file_provider_config()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable text[] := array['status', 'approved_by', 'approved_at', 'created_by', 'state_entered_at', 'updated_at'];
begin
  if old.kind = 'file' and (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'A file source cannot be edited. Retire it to stop it taking data.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger provider_configs_file_source_fixed
  before update on public.provider_configs
  for each row execute function private.protect_file_provider_config();

-- -----------------------------------------------------------------------------
-- 2. The dataset
-- -----------------------------------------------------------------------------
alter table public.business_imports drop constraint business_imports_dataset_check;
alter table public.business_imports
  add constraint business_imports_dataset_check check (dataset in ('osm', 'abr', 'gmaps_scrape'));

alter table public.business_imports
  add column reviews_received int not null default 0 check (reviews_received >= 0),
  add column reviews_stored int not null default 0 check (reviews_stored >= 0),
  add column reviews_skipped int not null default 0 check (reviews_skipped >= 0);

create or replace function private.import_dataset_licence(p_dataset text, out licence text, out attribution text)
language sql
immutable
set search_path = ''
as $$
  select
    case p_dataset when 'osm' then 'ODbL 1.0' when 'abr' then 'CC BY 3.0 AU' when 'gmaps_scrape' then 'None (scraped)' end,
    case p_dataset
      when 'osm' then '© OpenStreetMap contributors, available under the Open Database Licence (openstreetmap.org/copyright).'
      when 'abr' then 'Contains ABN Bulk Extract data from the Australian Business Register, licensed under CC BY 3.0 AU.'
      when 'gmaps_scrape' then 'Google Maps listings and reviews collected by scraping (scrape.ly). Not licensed: Google''s terms '
                               || 'do not permit scraping or storing this content. Stored by owner decision of 2026-12-15 for '
                               || 'the Perth proof of concept.'
    end;
$$;

-- -----------------------------------------------------------------------------
-- 3. The source configuration
-- -----------------------------------------------------------------------------
-- Returns the organisation's Google Maps scrape source, creating it on first
-- use. A source that was suspended, returned to draft or retired takes no
-- more data. Approval needs an enabled capability, which a file source can
-- never have, so stopping it is final: retire it.
create function private.gmaps_scrape_source(p_organisation_id uuid, p_actor uuid)
returns public.provider_configs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.provider_configs%rowtype;
begin
  select * into v_cfg from public.provider_configs c
  where c.organisation_id = p_organisation_id and c.key = 'gmaps_scrape'
  for update;
  if found then
    if v_cfg.kind <> 'file' then
      raise exception 'Another provider already uses the key "gmaps_scrape".' using errcode = '23514';
    end if;
    if v_cfg.status <> 'approved' then
      raise exception 'The Google Maps scrape source is %, so it takes no more data.', v_cfg.status using errcode = '23514';
    end if;
    return v_cfg;
  end if;

  insert into public.provider_configs (
    organisation_id, key, name, kind, status, priority, rate_limit_per_minute, rate_limit_per_day, max_concurrency,
    daily_limit_micros, monthly_limit_micros, store_place_ids, is_synthetic, notes, created_by
  ) values (
    p_organisation_id, 'gmaps_scrape', 'Google Maps scrape (scrape.ly)', 'file', 'draft', 1000, 1, 1, 1, 1, 1, true, false,
    'File source: Google Maps listings and reviews scraped with scrape.ly, imported from JSON files on the Data Sources page. '
    || 'Never called: every capability is disabled and cannot be enabled. Not licensed (Google''s terms do not permit '
    || 'scraping or storing this content); stored by owner decision of 2026-12-15 for the Perth proof of concept and kept '
    || 'for 3650 days.',
    p_actor
  )
  returning * into v_cfg;

  insert into public.provider_capabilities (
    provider_config_id, organisation_id, capability, is_enabled, cost_micros_per_request, permitted_uses, may_store,
    retention_days, freshness_seconds
  )
  select v_cfg.id, p_organisation_id, d.capability, false, 0,
         case d.capability
           when 'search_businesses' then array['discovery', 'display', 'analysis']
           when 'get_business_reviews' then array['display', 'analysis']
           else '{}'::text[] end,
         d.capability in ('search_businesses', 'get_business_reviews'),
         case when d.capability in ('search_businesses', 'get_business_reviews') then 3650 end,
         d.freshness_seconds
  from private.default_provider_capabilities('file') d;

  update public.provider_configs set status = 'approved', approved_by = p_actor, approved_at = now()
  where id = v_cfg.id
  returning * into v_cfg;

  perform private.write_audit(
    p_organisation_id, 'user', p_actor::text, 'provider_config.created', 'provider_config', v_cfg.id::text,
    'Owner decision of 2026-12-15: store the Google Maps scrape for the Perth proof of concept.',
    null, private.provider_config_state(v_cfg.id), null, 'integrations'
  );
  perform private.publish_event(
    p_organisation_id, 'provider.config_changed', 'provider_config', v_cfg.id,
    jsonb_build_object('provider_key', v_cfg.key, 'change', 'created', 'status', v_cfg.status),
    'provider.config_changed:' || v_cfg.id::text || ':created', 'user', p_actor::text, 'integrations'
  );
  return v_cfg;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Finishing an import also finishes its review retrievals
-- -----------------------------------------------------------------------------
-- As in 20261212000600, plus: a Google Maps scrape import closes the review
-- retrievals it opened. On completion each is complete when the file held at
-- least as many reviews as the listing reported, and a sample otherwise; an
-- import that stops cancels them (what was stored stays, until retain_until).
-- Runs for staff and for the maintenance job that stops abandoned imports.
create or replace function private.finish_business_import(p_import_id uuid, p_status text, p_reason text, p_actor uuid)
returns public.business_imports
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_imp public.business_imports%rowtype;
  v_complete boolean;
  r record;
begin
  update public.business_imports
  set status = p_status, finished_at = now(), failure_reason = left(p_reason, 500)
  where id = p_import_id and status = 'running'
  returning * into v_imp;
  if not found then
    select * into v_imp from public.business_imports where id = p_import_id;
    return v_imp;
  end if;

  if v_imp.dataset = 'gmaps_scrape' then
    for r in
      select rr.id, rr.business_id, rr.provider_config_id, rr.reviews_returned, rr.reported_review_count
      from public.review_retrievals rr
      join public.provider_configs c on c.id = rr.provider_config_id and c.kind = 'file'
      where rr.organisation_id = v_imp.organisation_id and rr.correlation_id = v_imp.correlation_id
        and rr.status = 'running'
      order by rr.id
    loop
      if p_status = 'completed' then
        v_complete := r.reported_review_count is not null and r.reviews_returned >= r.reported_review_count;
        update public.review_retrievals
        set completeness = case when v_complete then 'complete' else 'sample' end,
            saw_all_pages = v_complete,
            provider_partial = not v_complete
        where id = r.id;
        if v_complete then
          -- Stored reviews a complete file did not include: observed as not
          -- returned, never treated as removed.
          insert into public.review_observations (organisation_id, review_id, retrieval_id, observation)
          select c.organisation_id, c.id, r.id, 'not_returned'
          from public.review_cache c
          where c.business_id = r.business_id and c.provider_config_id = r.provider_config_id
            and not exists (select 1 from public.review_observations o where o.retrieval_id = r.id and o.review_id = c.id)
          on conflict (retrieval_id, review_id) do nothing;
          update public.review_cache c set last_observation = 'not_returned', last_observed_at = now()
          where c.business_id = r.business_id and c.provider_config_id = r.provider_config_id
            and exists (select 1 from public.review_observations o
                        where o.retrieval_id = r.id and o.review_id = c.id and o.observation = 'not_returned');
        end if;
        perform private.finish_review_retrieval(r.id, 'completed');
      else
        perform private.finish_review_retrieval(r.id, 'cancelled', coalesce(p_reason, 'The import stopped.'));
      end if;
    end loop;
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
-- 5. Staff RPCs
-- -----------------------------------------------------------------------------
-- As in 20261212000600, plus the gmaps_scrape dataset: it also needs
-- providers.manage, is never synthetic and creates the source on first use.
create or replace function public.start_business_import(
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
  v_cfg public.provider_configs%rowtype;
  v_imp public.business_imports%rowtype;
begin
  if p_dataset is null or p_dataset not in ('osm', 'abr', 'gmaps_scrape') then
    raise exception 'Choose OpenStreetMap, the ABN Bulk Extract or the Google Maps scrape.' using errcode = '22023';
  end if;
  if v_region is null or char_length(v_region) > 80 then
    raise exception 'Give the import a region of up to 80 characters, such as Perth.' using errcode = '22023';
  end if;
  if p_dataset = 'gmaps_scrape' then
    perform private.require_permission(p_organisation_id, 'providers.manage');
    if coalesce(p_is_synthetic, false) then
      raise exception 'The Google Maps scrape is real data, so it cannot be imported as test data.' using errcode = '22023';
    end if;
    v_cfg := private.gmaps_scrape_source(p_organisation_id, v_user);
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
                       'is_synthetic', v_imp.is_synthetic, 'licence', v_imp.licence,
                       'provider_config_id', v_cfg.id),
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

-- Locks a running Google Maps scrape import for a batch and checks who may
-- load it. Returns the import, or the earlier result of the same batch.
create function private.gmaps_scrape_batch_begin(
  p_import_id uuid, p_seq int, p_items jsonb, p_extra_permission text,
  out o_import public.business_imports, out o_cfg public.provider_configs, out o_user uuid, out o_prior jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_imp public.business_imports%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_prior jsonb;
begin
  select * into v_imp from public.business_imports i where i.id = p_import_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  o_import := v_imp;
  o_user := private.require_permission(v_imp.organisation_id, 'businesses.manage');
  perform private.require_permission(v_imp.organisation_id, 'providers.manage');
  if p_extra_permission is not null then
    perform private.require_permission(v_imp.organisation_id, p_extra_permission);
  end if;
  if v_imp.dataset <> 'gmaps_scrape' then
    raise exception 'This import is not a Google Maps scrape.' using errcode = '22023';
  end if;

  select b.result into v_prior from public.business_import_batches b where b.import_id = p_import_id and b.seq = p_seq;
  if found then
    o_prior := v_prior || jsonb_build_object('duplicate', true);
    return;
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

  select * into v_cfg from public.provider_configs c
  where c.organisation_id = v_imp.organisation_id and c.key = 'gmaps_scrape' and c.kind = 'file';
  if not found or v_cfg.status <> 'approved' then
    raise exception 'The Google Maps scrape source is not approved, so it takes no more data.' using errcode = '23514';
  end if;
  o_cfg := v_cfg;
end;
$$;

-- One batch of listings (at most 250). Each row is ingested like a discovery
-- result: matched to an existing business or created, with its rating,
-- review count and place ID. Re-sending a batch returns its first result.
create function public.import_scraped_listings(p_import_id uuid, p_seq int, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_begin record;
  v_imp public.business_imports%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_item jsonb;
  v_pid text;
  v_state text;
  v_industry text;
  v_result jsonb;
  v_created int := 0;
  v_matched int := 0;
  v_candidates int := 0;
  v_invalid int := 0;
  v_counts jsonb;
begin
  select * into v_begin from private.gmaps_scrape_batch_begin(p_import_id, p_seq, p_items, null);
  if v_begin.o_prior is not null then
    return v_begin.o_prior;
  end if;
  v_imp := v_begin.o_import;
  v_cfg := v_begin.o_cfg;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    if jsonb_typeof(v_item) <> 'object' then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    v_pid := v_item ->> 'provider_business_id';
    v_state := upper(nullif(trim(v_item ->> 'state'), ''));
    if coalesce(v_pid, '') !~ '^[A-Za-z0-9_-]{10,300}$'
       or v_state is null or not exists (select 1 from public.au_states s where s.code = v_state) then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    v_industry := nullif(v_item ->> 'industry_key', '');
    if v_industry is not null and not exists (select 1 from public.industries i where i.key = v_industry) then
      v_industry := null;
    end if;
    -- The listing's ID is its place ID. No ABN comes from Google.
    v_item := (v_item - 'abn' - 'acn' - 'is_synthetic' - 'completeness')
              || jsonb_build_object('place_id', v_pid, 'completeness', 'complete');
    v_result := private.ingest_business(
      v_cfg, v_item, '{}'::jsonb, v_state, v_industry, null, v_imp.correlation_id, false, 'import'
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
    'businesses_matched', v_matched, 'candidates_created', v_candidates, 'items_invalid', v_invalid
  );
  insert into public.business_import_batches (import_id, seq, organisation_id, items, result)
  values (p_import_id, p_seq, v_imp.organisation_id, jsonb_array_length(p_items), v_counts);

  update public.business_imports set
    batches_received = batches_received + 1,
    items_received = items_received + jsonb_array_length(p_items),
    businesses_created = businesses_created + v_created,
    businesses_matched = businesses_matched + v_matched,
    candidates_created = candidates_created + v_candidates,
    items_invalid = items_invalid + v_invalid
  where id = p_import_id;

  return v_counts || jsonb_build_object('duplicate', false);
end;
$$;

-- One batch of reviews (at most 250), after the listings. A review is stored
-- only for an active business this source listed. Each business gets one
-- review retrieval per import, closed when the import finishes; a business
-- with another retrieval in progress is skipped. Re-sending a batch returns
-- its first result.
create function public.import_scraped_reviews(p_import_id uuid, p_seq int, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_begin record;
  v_imp public.business_imports%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_user uuid;
  v_cap public.provider_capabilities%rowtype;
  v_item jsonb;
  v_place text;
  v_review_key text;
  v_rating int;
  v_text text;
  v_author text;
  v_published timestamptz;
  v_hash text;
  v_business uuid;
  v_r public.review_retrievals%rowtype;
  v_existing public.review_cache%rowtype;
  v_review_id uuid;
  v_is_new boolean;
  v_is_changed boolean;
  v_rows int;
  v_stored int := 0;
  v_new int := 0;
  v_changed int := 0;
  v_no_business int := 0;
  v_busy int := 0;
  v_repeated int := 0;
  v_invalid int := 0;
  v_counts jsonb;
begin
  select * into v_begin from private.gmaps_scrape_batch_begin(p_import_id, p_seq, p_items, 'reviews.analyse');
  if v_begin.o_prior is not null then
    return v_begin.o_prior;
  end if;
  v_imp := v_begin.o_import;
  v_cfg := v_begin.o_cfg;
  v_user := v_begin.o_user;

  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = 'get_business_reviews';
  if not found or not v_cap.may_store or coalesce(v_cap.retention_days, 0) <= 0
     or not ('analysis' = any (v_cap.permitted_uses)) then
    raise exception 'The Google Maps scrape source does not allow storing reviews.' using errcode = '23514';
  end if;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'place_id', '') !~ '^[A-Za-z0-9_-]{10,300}$'
       or coalesce(v_item ->> 'provider_review_id', '') !~ '^[A-Za-z0-9_-]{1,300}$'
       or jsonb_typeof(v_item -> 'rating') is distinct from 'number'
       or (v_item ->> 'rating') !~ '^[1-5]$'
       or (v_item ? 'text' and jsonb_typeof(v_item -> 'text') not in ('string', 'null'))
       or coalesce(char_length(v_item ->> 'text'), 0) > 5000
       or (v_item ? 'author_label' and jsonb_typeof(v_item -> 'author_label') not in ('string', 'null'))
       or coalesce(char_length(v_item ->> 'author_label'), 0) > 120 then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    begin
      v_published := (v_item ->> 'published_at')::timestamptz;
    exception when others then
      v_published := null;
    end;
    if v_published is null or v_published > now() + interval '1 day' or v_published < timestamptz '2000-01-01' then
      v_invalid := v_invalid + 1;
      continue;
    end if;
    v_place := v_item ->> 'place_id';
    v_review_key := v_item ->> 'provider_review_id';
    v_rating := (v_item ->> 'rating')::int;
    v_text := nullif(v_item ->> 'text', '');
    v_author := nullif(trim(v_item ->> 'author_label'), '');
    v_hash := private.review_content_sha256(v_rating, v_text);

    v_business := null;
    select i.business_id into v_business from public.business_identifiers i
    where i.organisation_id = v_imp.organisation_id and i.kind = 'provider_id' and i.namespace = v_cfg.key
      and i.value = v_place
    limit 1;
    if v_business is not null then
      v_business := private.resolve_business(v_business);
    end if;
    if v_business is null or not exists (
      select 1 from public.businesses b where b.id = v_business and b.status = 'active' and not b.is_synthetic
    ) then
      v_no_business := v_no_business + 1;
      continue;
    end if;

    select * into v_r from public.review_retrievals rr
    where rr.business_id = v_business and rr.status in ('queued', 'running')
    for update;
    if found and (v_r.provider_config_id <> v_cfg.id or v_r.correlation_id <> v_imp.correlation_id) then
      v_busy := v_busy + 1;
      continue;
    end if;
    if not found then
      insert into public.review_retrievals (
        organisation_id, business_id, provider_config_id, provider_key, provider_business_id, trigger, max_pages,
        reported_review_count, requested_by, correlation_id, is_synthetic
      ) values (
        v_imp.organisation_id, v_business, v_cfg.id, v_cfg.key, v_place, 'staff', 1,
        (select x.review_count from public.external_business_snapshots x
         where x.business_id = v_business and x.provider_config_id = v_cfg.id and x.retain_until > now()
         order by x.fetched_at desc limit 1),
        v_user, v_imp.correlation_id, false
      )
      returning * into v_r;
      update public.review_retrievals set status = 'running', started_at = now(), pages_fetched = 1
      where id = v_r.id
      returning * into v_r;
      perform private.publish_event(
        v_imp.organisation_id, 'review.analysis_requested', 'review_retrieval', v_r.id,
        jsonb_build_object('business_id', v_business, 'provider_key', v_cfg.key, 'trigger', 'staff'),
        'review.analysis_requested:' || v_r.id::text, 'user', v_user::text, 'reviews', v_imp.correlation_id,
        null, null, null, false
      );
    end if;

    select * into v_existing from public.review_cache c
    where c.business_id = v_business and c.provider_config_id = v_cfg.id and c.provider_review_id = v_review_key
    for update;
    v_is_new := not found;
    v_is_changed := false;
    if v_is_new then
      insert into public.review_cache (
        organisation_id, business_id, provider_config_id, provider_key, provider_review_id, rating, review_text,
        content_sha256, author_label, published_at, permitted_uses, fetched_at, retain_until, is_synthetic
      ) values (
        v_imp.organisation_id, v_business, v_cfg.id, v_cfg.key, v_review_key, v_rating, v_text, v_hash, v_author,
        v_published, v_cap.permitted_uses, now(), now() + make_interval(days => v_cap.retention_days), false
      )
      returning id into v_review_id;
    else
      v_is_changed := v_existing.content_sha256 <> v_hash;
      update public.review_cache set
        rating = v_rating,
        review_text = v_text,
        content_sha256 = v_hash,
        author_label = v_author,
        published_at = v_published,
        permitted_uses = v_cap.permitted_uses,
        last_seen_at = now(),
        last_observation = 'returned',
        last_observed_at = now(),
        fetched_at = now(),
        retain_until = now() + make_interval(days => v_cap.retention_days),
        -- Edited text needs a fresh assessment; the old one stays in history.
        content_changed_at = case when v_is_changed then now() else content_changed_at end,
        current_assessment_id = case when v_is_changed then null else current_assessment_id end
      where id = v_existing.id;
      v_review_id := v_existing.id;
    end if;

    insert into public.review_observations (organisation_id, review_id, retrieval_id, observation)
    values (v_imp.organisation_id, v_review_id, v_r.id, 'returned')
    on conflict (retrieval_id, review_id) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      -- The same review twice in the file: stored once.
      v_repeated := v_repeated + 1;
      continue;
    end if;
    update public.review_retrievals set
      reviews_returned = reviews_returned + 1,
      reviews_new = reviews_new + case when v_is_new then 1 else 0 end,
      reviews_changed = reviews_changed + case when v_is_changed then 1 else 0 end
    where id = v_r.id;
    v_stored := v_stored + 1;
    v_new := v_new + case when v_is_new then 1 else 0 end;
    v_changed := v_changed + case when v_is_changed then 1 else 0 end;
  end loop;

  v_counts := jsonb_build_object(
    'seq', p_seq, 'items', jsonb_array_length(p_items), 'reviews_stored', v_stored, 'reviews_new', v_new,
    'reviews_changed', v_changed, 'reviews_no_business', v_no_business, 'reviews_busy', v_busy,
    'reviews_repeated', v_repeated, 'reviews_invalid', v_invalid
  );
  insert into public.business_import_batches (import_id, seq, organisation_id, items, result)
  values (p_import_id, p_seq, v_imp.organisation_id, jsonb_array_length(p_items), v_counts);

  update public.business_imports set
    batches_received = batches_received + 1,
    reviews_received = reviews_received + jsonb_array_length(p_items),
    reviews_stored = reviews_stored + v_stored,
    reviews_skipped = reviews_skipped + v_no_business + v_busy + v_repeated + v_invalid
  where id = p_import_id;

  return v_counts || jsonb_build_object('duplicate', false);
end;
$$;

-- As in 20261212000600; the audit record now also carries the review counts.
create or replace function public.finish_business_import(p_import_id uuid, p_status text, p_reason text default null)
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
                       'businesses_enriched', v_imp.businesses_enriched, 'items_invalid', v_imp.items_invalid,
                       'reviews_received', v_imp.reviews_received, 'reviews_stored', v_imp.reviews_stored,
                       'reviews_skipped', v_imp.reviews_skipped),
    v_imp.correlation_id, 'imports'
  );
  return jsonb_build_object('import_id', v_imp.id, 'status', v_imp.status, 'duplicate', false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Grants
-- -----------------------------------------------------------------------------
revoke execute on function
  public.import_scraped_listings(uuid, int, jsonb),
  public.import_scraped_reviews(uuid, int, jsonb)
from public, anon;

grant execute on function
  public.import_scraped_listings(uuid, int, jsonb),
  public.import_scraped_reviews(uuid, int, jsonb)
to authenticated;
