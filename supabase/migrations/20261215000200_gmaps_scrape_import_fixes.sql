-- =============================================================================
-- Google Maps scrape import: fixes (2026-12-15)
--
-- 20261215000100 checked place and review IDs with regular expressions such
-- as '^[A-Za-z0-9_-]{10,300}$'. PostgreSQL allows a repetition count of at
-- most 255, so every batch failed with 2201B ("invalid repetition count")
-- and the first real import stopped at its first batch. The lengths are now
-- checked separately. Otherwise the functions are unchanged; grants carry
-- over with create or replace.
-- =============================================================================

create or replace function public.import_scraped_listings(p_import_id uuid, p_seq int, p_items jsonb)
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
    if v_pid is null or char_length(v_pid) not between 10 and 300 or v_pid !~ '^[A-Za-z0-9_-]+$'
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

create or replace function public.import_scraped_reviews(p_import_id uuid, p_seq int, p_items jsonb)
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
       or coalesce(char_length(v_item ->> 'place_id'), 0) not between 10 and 300
       or (v_item ->> 'place_id') !~ '^[A-Za-z0-9_-]+$'
       or coalesce(char_length(v_item ->> 'provider_review_id'), 0) not between 1 and 300
       or (v_item ->> 'provider_review_id') !~ '^[A-Za-z0-9_-]+$'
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
