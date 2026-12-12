-- Server-side sorting and statistics for the large, server-paged lists.
--
-- 1. Indexes for the new sort orders.
-- 2. private.business_search_ids: the business search, shared by the list and its statistics.
-- 3. list_businesses: sort by created, name or first seen, either direction (keyset cursor {k, id}).
-- 4. list_review_assessments: newest or oldest first.
-- 5. list_email_messages and list_conversations: either direction, plus a capped total.
-- 6. get_list_statistics: breakdowns and totals for the rows matching a list's filters.
--
-- Statistics are exact for up to 100,000 matching rows (50,000 for the
-- assessment, activity and audit lists). Beyond that they describe the most
-- recent rows and say so ("sampled"), so a statistics call never scans millions
-- of rows.

-- -----------------------------------------------------------------------------
-- 1. Indexes
-- -----------------------------------------------------------------------------
create index if not exists businesses_org_name_idx on public.businesses (organisation_id, normalised_name, id);
create index if not exists businesses_org_first_seen_idx on public.businesses (organisation_id, first_seen_at, id);
create index if not exists external_business_snapshots_business_fetched_idx
  on public.external_business_snapshots (business_id, fetched_at desc);

-- -----------------------------------------------------------------------------
-- 2. Business search
-- -----------------------------------------------------------------------------
-- Name (trigram), phone, website domain, postcode or ABN; at most 10,000 ids.
-- Null when there is nothing to search for.
create function private.business_search_ids(p_organisation_id uuid, p_q text)
returns uuid[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_q text := nullif(trim(p_q), '');
  v_norm text;
  v_phone text;
  v_abn text;
  v_ids uuid[];
begin
  if v_q is null then
    return null;
  end if;
  v_norm := private.normalise_business_name(v_q);
  v_phone := private.normalise_phone_au(v_q);
  v_abn := case when private.is_valid_abn(regexp_replace(v_q, '\s', '', 'g')) then regexp_replace(v_q, '\s', '', 'g') end;
  select coalesce(array_agg(id), '{}'::uuid[]) into v_ids from (
    select m.id from (
      select b.id from public.businesses b
      where b.organisation_id = p_organisation_id and coalesce(v_norm, '') <> '' and b.normalised_name like '%' || v_norm || '%'
      union
      select b.id from public.businesses b
      where b.organisation_id = p_organisation_id and v_phone is not null and b.phone_e164 = v_phone
      union
      select b.id from public.businesses b
      where b.organisation_id = p_organisation_id and b.website_domain = lower(v_q)
      union
      select b.id from public.businesses b
      where b.organisation_id = p_organisation_id and b.postcode = v_q
      union
      select b.id from public.businesses b
      join public.legal_entities le on le.id = b.legal_entity_id
      where b.organisation_id = p_organisation_id and v_abn is not null
        and le.organisation_id = p_organisation_id and le.abn = v_abn
    ) m
    limit 10000
  ) s;
  return v_ids;
end;
$$;

revoke all on function private.business_search_ids(uuid, text) from public;

-- -----------------------------------------------------------------------------
-- 3. Businesses
-- -----------------------------------------------------------------------------
create or replace function public.list_businesses(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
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
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'active');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_sort text := coalesce(nullif(v_filters ->> 'sort', ''), 'created');
  v_dir text;
  v_col text;
  v_type text;
  v_cursor_k text;
  v_cursor_id uuid;
  v_matches uuid[];
  v_ids uuid[];
  v_keys text[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'businesses.read');
  v_dir := coalesce(nullif(v_filters ->> 'dir', ''), case when v_sort = 'name' then 'asc' else 'desc' end);
  if v_status not in ('active', 'merged', 'archived', 'all')
     or v_synthetic not in ('all', 'synthetic', 'real')
     or v_sort not in ('created', 'name', 'first_seen')
     or v_dir not in ('asc', 'desc') then
    raise exception 'Unknown business filter.' using errcode = '22023';
  end if;
  if length(v_q) > 200 then
    raise exception 'Search text is too long.' using errcode = '22023';
  end if;
  -- Whitelisted sort expressions only; never text from the request.
  v_col := case v_sort when 'name' then 'b.normalised_name' when 'first_seen' then 'b.first_seen_at' else 'b.created_at' end;
  v_type := case v_sort when 'name' then 'text' else 'timestamptz' end;
  if v_filters ? 'cursor' then
    v_cursor_k := coalesce(v_filters #>> '{cursor,k}', v_filters #>> '{cursor,created_at}');
    v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    if v_cursor_k is null or v_cursor_id is null then
      raise exception 'Unknown business filter.' using errcode = '22023';
    end if;
    if v_type = 'timestamptz' then
      begin
        perform v_cursor_k::timestamptz;
      exception when others then
        raise exception 'Unknown business filter.' using errcode = '22023';
      end;
    end if;
  end if;

  v_matches := private.business_search_ids(p_organisation_id, v_q);

  -- The page's ids first, in index order; JSON is built only for these rows.
  execute format($q$
    select array_agg(x.id order by x.k %1$s, x.id %1$s), array_agg(x.k::text order by x.k %1$s, x.id %1$s)
    from (
      select b.id, %2$s as k
      from public.businesses b
      where b.organisation_id = $1
        and ($2 = 'all' or b.status = $2)
        and ($3 = 'all' or b.is_synthetic = ($3 = 'synthetic'))
        and ($4::text is null or b.state = $4)
        and ($5::text is null or b.industry_key = $5)
        and ($6::uuid[] is null or b.id = any ($6))
        and ($7::text is null or (%2$s, b.id) %3$s ($7::%4$s, $8::uuid))
      order by %2$s %1$s, b.id %1$s
      limit $9
    ) x
  $q$, v_dir, v_col, case v_dir when 'asc' then '>' else '<' end, v_type)
  into v_ids, v_keys
  using p_organisation_id, v_status, v_synthetic, v_state, v_industry, v_matches, v_cursor_k, v_cursor_id, v_limit + 1;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, jsonb_build_object(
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
    from unnest(coalesce(v_ids[1:v_limit], '{}'::uuid[])) with ordinality as ids(id, o)
    join public.businesses b on b.id = ids.id
    left join lateral (
      select x.rating, x.review_count, x.provider_key, x.fetched_at, x.completeness
      from public.external_business_snapshots x
      where x.business_id = b.id and x.retain_until > now()
      order by x.fetched_at desc limit 1
    ) s on true
  ) page;

  select count(*) into v_total from (
      select 1 from public.businesses b
      where b.organisation_id = p_organisation_id
        and (v_status = 'all' or b.status = v_status)
        and (v_synthetic = 'all' or b.is_synthetic = (v_synthetic = 'synthetic'))
        and (v_state is null or b.state = v_state)
        and (v_industry is null or b.industry_key = v_industry)
        and (v_matches is null or b.id = any (v_matches))
      limit 10001
    ) x;

  return jsonb_build_object(
    'rows', v_rows,
    'next_cursor', case when coalesce(cardinality(v_ids), 0) > v_limit then
                     jsonb_build_object('k', v_keys[v_limit], 'id', v_ids[v_limit]) end,
    'total', least(v_total, 10000),
    'total_capped', coalesce(v_total > 10000, false),
    'sort', v_sort,
    'dir', v_dir
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Review assessments: newest or oldest first
-- -----------------------------------------------------------------------------
create or replace function public.list_review_assessments(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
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
  v_dir text := coalesce(nullif(v_filters ->> 'dir', ''), 'desc');
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_ids uuid[];
  v_keys timestamptz[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'reviews.read');
  if v_queue not in ('all', 'verification')
     or v_verif not in ('all', 'unverified', 'confirmed', 'corrected')
     or v_synthetic not in ('all', 'synthetic', 'real')
     or v_dir not in ('asc', 'desc')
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

  execute format($q$
    select array_agg(x.id order by x.assessed_at %1$s, x.id %1$s), array_agg(x.assessed_at order by x.assessed_at %1$s, x.id %1$s)
    from (
      select a.id, a.assessed_at
      from public.review_assessments a
      where a.organisation_id = $1
        and exists (select 1 from public.review_cache c where c.current_assessment_id = a.id and c.retain_until > now())
        and ($2 = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
        and ($3::text is null or coalesce(a.verified_classification, a.classification) = $3)
        and ($4::text is null or coalesce(a.verified_eligibility, a.eligibility) = $4)
        and ($5 = 'all' or a.verification_status = $5)
        and ($6 = 'all' or a.is_synthetic = ($6 = 'synthetic'))
        and ($7::uuid is null or a.business_id = $7)
        and ($8::timestamptz is null or (a.assessed_at, a.id) %2$s ($8, $9::uuid))
      order by a.assessed_at %1$s, a.id %1$s
      limit $10
    ) x
  $q$, v_dir, case v_dir when 'asc' then '>' else '<' end)
  into v_ids, v_keys
  using p_organisation_id, v_queue, v_class, v_elig, v_verif, v_synthetic, v_business, v_cursor_at, v_cursor_id, v_limit + 1;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, private.assessment_json(a) || jsonb_build_object(
      'review_id', c.id, 'rating', c.rating, 'text', c.review_text, 'published_at', c.published_at,
      'author_label', c.author_label, 'provider_key', c.provider_key, 'is_synthetic', a.is_synthetic,
      'business', private.business_summary(c.business_id)
    ) as r
    from unnest(coalesce(v_ids[1:v_limit], '{}'::uuid[])) with ordinality as ids(id, o)
    join public.review_assessments a on a.id = ids.id
    join public.review_cache c on c.current_assessment_id = a.id
  ) page;

  -- Exact up to 1,000: each counted row also checks its review, so the cap is lower here.
  select count(*) into v_total from (
      select 1
      from public.review_assessments a
      where a.organisation_id = p_organisation_id
        and exists (select 1 from public.review_cache c where c.current_assessment_id = a.id and c.retain_until > now())
        and (v_queue = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
        and (v_class is null or coalesce(a.verified_classification, a.classification) = v_class)
        and (v_elig is null or coalesce(a.verified_eligibility, a.eligibility) = v_elig)
        and (v_verif = 'all' or a.verification_status = v_verif)
        and (v_synthetic = 'all' or a.is_synthetic = (v_synthetic = 'synthetic'))
        and (v_business is null or a.business_id = v_business)
      limit 1001
    ) x;

  return jsonb_build_object(
    'rows', v_rows,
    'next_cursor', case when coalesce(cardinality(v_ids), 0) > v_limit then
                     jsonb_build_object('assessed_at', v_keys[v_limit], 'id', v_ids[v_limit]) end,
    'total', least(v_total, 1000),
    'total_capped', coalesce(v_total > 1000, false),
    'dir', v_dir
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Email queue and inbox: either direction, capped total
-- -----------------------------------------------------------------------------
create or replace function public.list_email_messages(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'all');
  v_campaign uuid := private.try_uuid(nullif(v_filters ->> 'campaign_id', ''));
  v_dir text := coalesce(nullif(v_filters ->> 'dir', ''), 'desc');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_ids uuid[];
  v_keys timestamptz[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  if v_status not in ('all', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'blocked', 'cancelled', 'failed')
     or v_dir not in ('asc', 'desc') then
    raise exception 'Unknown message filter.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_at := (v_filters #>> '{cursor,created_at}')::timestamptz;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown message filter.' using errcode = '22023';
    end;
  end if;

  execute format($q$
    select array_agg(x.id order by x.created_at %1$s, x.id %1$s), array_agg(x.created_at order by x.created_at %1$s, x.id %1$s)
    from (
      select m.id, m.created_at
      from public.email_messages m
      where m.organisation_id = $1
        and ($2 = 'all' or m.status = $2)
        and ($3::uuid is null or m.campaign_id = $3)
        and ($4::timestamptz is null or (m.created_at, m.id) %2$s ($4, $5::uuid))
      order by m.created_at %1$s, m.id %1$s
      limit $6
    ) x
  $q$, v_dir, case v_dir when 'asc' then '>' else '<' end)
  into v_ids, v_keys
  using p_organisation_id, v_status, v_campaign, v_cursor_at, v_cursor_id, v_limit + 1;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, jsonb_build_object(
      'id', m.id, 'kind', m.kind, 'status', m.status, 'campaign_id', m.campaign_id, 'campaign_name', c.name,
      'step_number', m.step_number, 'business_id', m.business_id, 'business_name', b.display_name,
      'conversation_id', m.conversation_id, 'to_address', m.to_address, 'subject', m.subject,
      'send_after', m.send_after, 'waiting_reason', m.waiting_reason, 'block_reason', m.block_reason,
      'block_detail', m.block_detail, 'sent_at', m.sent_at, 'delivered_at', m.delivered_at, 'bounce_type', m.bounce_type,
      'complained_at', m.complained_at, 'cancelled_reason', m.cancelled_reason, 'cost_micros', m.cost_micros,
      'is_synthetic', m.is_synthetic, 'created_at', m.created_at
    ) as r
    from unnest(coalesce(v_ids[1:v_limit], '{}'::uuid[])) with ordinality as ids(id, o)
    join public.email_messages m on m.id = ids.id
    left join public.email_campaigns c on c.id = m.campaign_id
    left join public.businesses b on b.id = m.business_id
  ) page;

  select count(*) into v_total from (
    select 1 from public.email_messages m
    where m.organisation_id = p_organisation_id
      and (v_status = 'all' or m.status = v_status)
      and (v_campaign is null or m.campaign_id = v_campaign)
    limit 10001
  ) x;

  return jsonb_build_object(
    'rows', v_rows,
    'next_cursor', case when coalesce(cardinality(v_ids), 0) > v_limit then
                     jsonb_build_object('created_at', v_keys[v_limit], 'id', v_ids[v_limit]) end,
    'total', least(v_total, 10000),
    'total_capped', coalesce(v_total > 10000, false)
  );
end;
$$;

create or replace function public.list_conversations(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_view text := coalesce(nullif(v_filters ->> 'view', ''), 'all');
  v_q text := nullif(lower(btrim(v_filters ->> 'q')), '');
  v_dir text := coalesce(nullif(v_filters ->> 'dir', ''), 'desc');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_ids uuid[];
  v_keys timestamptz[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'inbox.read');
  if v_view not in ('all', 'unread', 'needs_attention', 'awaiting_us', 'awaiting_customer', 'taken_over', 'closed')
     or v_dir not in ('asc', 'desc')
     or (v_q is not null and char_length(v_q) > 120) then
    raise exception 'Unknown inbox filter.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_at := (v_filters #>> '{cursor,at}')::timestamptz;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown inbox filter.' using errcode = '22023';
    end;
  end if;

  execute format($q$
    select array_agg(x.id order by x.sort_at %1$s, x.id %1$s), array_agg(x.sort_at order by x.sort_at %1$s, x.id %1$s)
    from (
      select c.id, coalesce(c.last_message_at, c.created_at) as sort_at
      from public.conversations c
      join public.businesses b on b.id = c.business_id
      where c.organisation_id = $1
        and ($2 = 'all' and c.status <> 'closed'
             or $2 = 'unread' and c.unread_count > 0
             or $2 = 'needs_attention' and c.status = 'needs_attention'
             or $2 = 'awaiting_us' and c.awaiting = 'us' and c.status <> 'closed'
             or $2 = 'awaiting_customer' and c.awaiting = 'customer' and c.status <> 'closed'
             or $2 = 'taken_over' and c.automation_paused
             or $2 = 'closed' and c.status = 'closed')
        and ($3::text is null or strpos(lower(b.display_name), $3) > 0 or strpos(c.contact_address, $3) > 0)
        and ($4::timestamptz is null or (coalesce(c.last_message_at, c.created_at), c.id) %2$s ($4, $5::uuid))
      order by coalesce(c.last_message_at, c.created_at) %1$s, c.id %1$s
      limit $6
    ) x
  $q$, v_dir, case v_dir when 'asc' then '>' else '<' end)
  into v_ids, v_keys
  using p_organisation_id, v_view, v_q, v_cursor_at, v_cursor_id, v_limit + 1;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, jsonb_build_object(
      'id', c.id, 'status', c.status, 'subject', c.subject, 'contact_address', c.contact_address,
      'unread_count', c.unread_count, 'awaiting', c.awaiting, 'automation_paused', c.automation_paused,
      'last_category', c.last_category, 'last_message_at', c.last_message_at, 'last_inbound_at', c.last_inbound_at,
      'is_synthetic', c.is_synthetic, 'business', private.business_summary(c.business_id)
    ) as r
    from unnest(coalesce(v_ids[1:v_limit], '{}'::uuid[])) with ordinality as ids(id, o)
    join public.conversations c on c.id = ids.id
  ) page;

  select count(*) into v_total from (
    select 1
    from public.conversations c
    join public.businesses b on b.id = c.business_id
    where c.organisation_id = p_organisation_id
      and (v_view = 'all' and c.status <> 'closed'
           or v_view = 'unread' and c.unread_count > 0
           or v_view = 'needs_attention' and c.status = 'needs_attention'
           or v_view = 'awaiting_us' and c.awaiting = 'us' and c.status <> 'closed'
           or v_view = 'awaiting_customer' and c.awaiting = 'customer' and c.status <> 'closed'
           or v_view = 'taken_over' and c.automation_paused
           or v_view = 'closed' and c.status = 'closed')
      and (v_q is null or strpos(lower(b.display_name), v_q) > 0 or strpos(c.contact_address, v_q) > 0)
    limit 10001
  ) x;

  return jsonb_build_object(
    'rows', v_rows,
    'next_cursor', case when coalesce(cardinality(v_ids), 0) > v_limit then
                     jsonb_build_object('at', v_keys[v_limit], 'id', v_ids[v_limit]) end,
    'total', least(v_total, 10000),
    'total_capped', coalesce(v_total > 10000, false)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Statistics for server-paged lists
-- -----------------------------------------------------------------------------
-- Breakdown helper: [{key, count}] largest first.
create function private.count_breakdown(p_keys text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', k, 'count', n) order by n desc, k), '[]'::jsonb)
  from (select coalesce(k, 'none') as k, count(*) as n from unnest(p_keys) as t(k) group by 1) g;
$$;

-- Daily counts for the last p_days days in the company's time zone: [{day, count}].
create function private.daily_counts(p_times timestamptz[], p_tz text, p_days int)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with days as (
    select generate_series((now() at time zone p_tz)::date - (p_days - 1), (now() at time zone p_tz)::date, interval '1 day')::date as day
  ), counts as (
    select (t at time zone p_tz)::date as day, count(*) as n from unnest(p_times) as u(t) group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', coalesce(c.n, 0)) order by d.day), '[]'::jsonb)
  from days d left join counts c on c.day = d.day;
$$;

revoke all on function private.count_breakdown(text[]) from public;
revoke all on function private.daily_counts(timestamptz[], text, int) from public;

create function public.get_list_statistics(p_organisation_id uuid, p_list text, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_user uuid;
  v_tz text;
  v_cap int := 100000;
  v_n int;
  v_result jsonb;
  -- businesses
  v_q text;
  v_status text;
  v_synthetic text;
  v_state text;
  v_industry text;
  v_matches uuid[];
  -- assessments
  v_queue text;
  v_class text;
  v_elig text;
  v_verif text;
  v_business uuid;
  -- opportunities
  v_view text;
  v_compliance text;
  v_owner text;
  v_owner_id uuid;
  -- email
  v_campaign uuid;
  -- activity / audit
  v_domain text;
  v_entity text;
  v_actor text;
  v_action text;
begin
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;

  if p_list = 'businesses' then
    perform private.require_permission(p_organisation_id, 'businesses.read');
    v_q := nullif(trim(v_filters ->> 'q'), '');
    v_status := coalesce(nullif(v_filters ->> 'status', ''), 'active');
    v_synthetic := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
    v_state := nullif(v_filters ->> 'state', '');
    v_industry := nullif(v_filters ->> 'industry_key', '');
    if v_status not in ('active', 'merged', 'archived', 'all') or v_synthetic not in ('all', 'synthetic', 'real') or length(v_q) > 200 then
      raise exception 'Unknown business filter.' using errcode = '22023';
    end if;
    v_matches := private.business_search_ids(p_organisation_id, v_q);
    with s_all as materialized (
      select b.id, b.status, b.state, b.industry_key, b.structure, b.is_synthetic,
             b.phone_e164 is not null as has_phone, b.website_domain is not null as has_site, b.first_seen_at
      from public.businesses b
      where b.organisation_id = p_organisation_id
        and (v_status = 'all' or b.status = v_status)
        and (v_synthetic = 'all' or b.is_synthetic = (v_synthetic = 'synthetic'))
        and (v_state is null or b.state = v_state)
        and (v_industry is null or b.industry_key = v_industry)
        and (v_matches is null or b.id = any (v_matches))
      order by b.created_at desc, b.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap),
    -- Ratings for at most 20,000 of them (one index lookup each).
    r as (
      select x.rating, x.review_count
      from (select id from s limit 20000) sb
      cross join lateral (
        select es.rating, es.review_count from public.external_business_snapshots es
        where es.business_id = sb.id and es.retain_until > now()
        order by es.fetched_at desc limit 1
      ) x
      where x.rating is not null
    )
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_status', (select private.count_breakdown(array_agg(status)) from s),
      'by_state', (select private.count_breakdown(array_agg(state)) from s),
      'by_industry', (select private.count_breakdown(array_agg(industry_key)) from s),
      'by_structure', (select private.count_breakdown(array_agg(structure)) from s),
      'by_source', (select private.count_breakdown(array_agg(case when is_synthetic then 'synthetic' else 'real' end)) from s),
      'with_phone', (select count(*) filter (where has_phone) from s),
      'with_website', (select count(*) filter (where has_site) from s),
      'rating', (select jsonb_build_object(
          'rated', count(*),
          'rating_sampled', (select count(*) > 20000 from s),
          'mean', round(avg(rating)::numeric, 2),
          'median', round((percentile_cont(0.5) within group (order by rating))::numeric, 2),
          'review_count_total', coalesce(sum(review_count), 0),
          'bands', private.count_breakdown(array_agg(case
              when rating < 2 then '1–1.9' when rating < 3 then '2–2.9' when rating < 4 then '3–3.9'
              when rating < 4.5 then '4–4.4' else '4.5–5' end))) from r),
      'first_seen_daily', (select private.daily_counts(array_agg(first_seen_at), v_tz, 30) from s)
    ) into v_result;
    return v_result;

  elsif p_list = 'assessments' then
    perform private.require_permission(p_organisation_id, 'reviews.read');
    v_cap := 50000;
    v_queue := coalesce(nullif(v_filters ->> 'queue', ''), 'all');
    v_class := nullif(v_filters ->> 'classification', '');
    v_elig := nullif(v_filters ->> 'eligibility', '');
    v_verif := coalesce(nullif(v_filters ->> 'verification', ''), 'all');
    v_synthetic := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
    v_business := private.try_uuid(nullif(v_filters ->> 'business_id', ''));
    if v_queue not in ('all', 'verification') or v_verif not in ('all', 'unverified', 'confirmed', 'corrected')
       or v_synthetic not in ('all', 'synthetic', 'real')
       or (v_class is not null and not (v_class = any (private.review_classifications())))
       or (v_elig is not null and v_elig not in ('potentially_eligible', 'needs_review', 'not_eligible')) then
      raise exception 'Unknown assessment filter.' using errcode = '22023';
    end if;
    with s_all as materialized (
      select coalesce(a.verified_classification, a.classification) as cls,
             coalesce(a.verified_eligibility, a.eligibility) as elig,
             a.verification_status, a.sentiment, a.confidence, c.rating, a.assessed_at
      from public.review_assessments a
      join public.review_cache c on c.current_assessment_id = a.id and c.retain_until > now()
      where a.organisation_id = p_organisation_id
        and (v_queue = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
        and (v_class is null or coalesce(a.verified_classification, a.classification) = v_class)
        and (v_elig is null or coalesce(a.verified_eligibility, a.eligibility) = v_elig)
        and (v_verif = 'all' or a.verification_status = v_verif)
        and (v_synthetic = 'all' or a.is_synthetic = (v_synthetic = 'synthetic'))
        and (v_business is null or a.business_id = v_business)
      order by a.assessed_at desc, a.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_classification', (select private.count_breakdown(array_agg(cls)) from s),
      'by_eligibility', (select private.count_breakdown(array_agg(elig)) from s),
      'by_verification', (select private.count_breakdown(array_agg(verification_status)) from s),
      'by_sentiment', (select private.count_breakdown(array_agg(sentiment)) from s),
      'by_confidence', (select private.count_breakdown(array_agg(confidence)) from s),
      'by_rating', (select private.count_breakdown(array_agg(rating::text)) from s),
      'mean_rating', (select round(avg(rating)::numeric, 2) from s),
      'assessed_daily', (select private.daily_counts(array_agg(assessed_at), v_tz, 30) from s)
    ) into v_result;
    return v_result;

  elsif p_list = 'opportunities' then
    v_user := private.require_permission(p_organisation_id, 'opportunities.read');
    v_view := coalesce(nullif(v_filters ->> 'view', ''), 'opportunities');
    v_status := coalesce(nullif(v_filters ->> 'status', ''), 'open');
    v_compliance := coalesce(nullif(v_filters ->> 'compliance', ''), 'all');
    v_state := nullif(v_filters ->> 'state', '');
    v_industry := nullif(v_filters ->> 'industry_key', '');
    v_owner := nullif(v_filters ->> 'owner', '');
    v_synthetic := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
    if v_view not in ('opportunities', 'leads')
       or v_status not in ('open', 'all', 'identified', 'assessed', 'qualified', 'disqualified')
       or v_compliance not in ('all', 'eligible', 'needs_review', 'ineligible')
       or v_synthetic not in ('all', 'synthetic', 'real') then
      raise exception 'Unknown opportunity filter.' using errcode = '22023';
    end if;
    if v_owner = 'me' then
      v_owner_id := v_user;
    elsif v_owner is not null then
      v_owner_id := private.try_uuid(v_owner);
      if v_owner_id is null then
        raise exception 'Unknown opportunity filter.' using errcode = '22023';
      end if;
    end if;
    with s_all as materialized (
      select o.status, o.compliance_status, o.score, o.expected_value_micros, o.expected_revenue_micros,
             o.next_action_due_at, o.owner_id, b.state, b.industry_key, o.created_at
      from public.opportunities o
      join public.businesses b on b.id = o.business_id
      where o.organisation_id = p_organisation_id
        and (v_view = 'opportunities' or o.status = 'qualified')
        and (v_status = 'all' or (v_status = 'open' and o.status <> 'disqualified') or o.status = v_status)
        and (v_compliance = 'all' or o.compliance_status = v_compliance)
        and (v_state is null or b.state = v_state)
        and (v_industry is null or b.industry_key = v_industry)
        and (v_owner_id is null or o.owner_id = v_owner_id)
        and (v_synthetic = 'all' or o.is_synthetic = (v_synthetic = 'synthetic'))
      order by o.created_at desc, o.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_status', (select private.count_breakdown(array_agg(status)) from s),
      'by_compliance', (select private.count_breakdown(array_agg(compliance_status)) from s),
      'by_state', (select private.count_breakdown(array_agg(state)) from s),
      'by_industry', (select private.count_breakdown(array_agg(industry_key)) from s),
      'score_bands', (select private.count_breakdown(array_agg(case
          when score is null then 'Unscored' when score < 20 then '0–19' when score < 40 then '20–39'
          when score < 60 then '40–59' when score < 80 then '60–79' else '80–100' end)) from s),
      'mean_score', (select round(avg(score)::numeric, 1) from s),
      'expected_value_micros', (select coalesce(sum(expected_value_micros), 0) from s),
      'expected_revenue_micros', (select coalesce(sum(expected_revenue_micros), 0) from s),
      'overdue_actions', (select count(*) from s where next_action_due_at < now()),
      'unassigned', (select count(*) from s where owner_id is null)
    ) into v_result;
    return v_result;

  elsif p_list = 'email_messages' then
    perform private.require_permission(p_organisation_id, 'campaigns.read');
    v_status := coalesce(nullif(v_filters ->> 'status', ''), 'all');
    v_campaign := private.try_uuid(nullif(v_filters ->> 'campaign_id', ''));
    if v_status not in ('all', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'blocked', 'cancelled', 'failed') then
      raise exception 'Unknown message filter.' using errcode = '22023';
    end if;
    with s_all as materialized (
      select m.status, m.kind, c.name as campaign_name, m.cost_micros, m.created_at, m.sent_at
      from public.email_messages m
      left join public.email_campaigns c on c.id = m.campaign_id
      where m.organisation_id = p_organisation_id
        and (v_status = 'all' or m.status = v_status)
        and (v_campaign is null or m.campaign_id = v_campaign)
      order by m.created_at desc, m.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_status', (select private.count_breakdown(array_agg(status)) from s),
      'by_kind', (select private.count_breakdown(array_agg(kind)) from s),
      'by_campaign', (select private.count_breakdown(array_agg(coalesce(campaign_name, 'No campaign'))) from s),
      'cost_micros', (select coalesce(sum(cost_micros), 0) from s),
      'sent_daily', (select private.daily_counts(array_agg(sent_at) filter (where sent_at is not null), v_tz, 30) from s)
    ) into v_result;
    return v_result;

  elsif p_list = 'conversations' then
    perform private.require_permission(p_organisation_id, 'inbox.read');
    v_view := coalesce(nullif(v_filters ->> 'view', ''), 'all');
    v_q := nullif(lower(btrim(v_filters ->> 'q')), '');
    if v_view not in ('all', 'unread', 'needs_attention', 'awaiting_us', 'awaiting_customer', 'taken_over', 'closed')
       or (v_q is not null and char_length(v_q) > 120) then
      raise exception 'Unknown inbox filter.' using errcode = '22023';
    end if;
    with s_all as materialized (
      select c.status, c.awaiting, c.unread_count, c.automation_paused, c.last_category, c.last_inbound_at
      from public.conversations c
      join public.businesses b on b.id = c.business_id
      where c.organisation_id = p_organisation_id
        and (v_view = 'all' and c.status <> 'closed'
             or v_view = 'unread' and c.unread_count > 0
             or v_view = 'needs_attention' and c.status = 'needs_attention'
             or v_view = 'awaiting_us' and c.awaiting = 'us' and c.status <> 'closed'
             or v_view = 'awaiting_customer' and c.awaiting = 'customer' and c.status <> 'closed'
             or v_view = 'taken_over' and c.automation_paused
             or v_view = 'closed' and c.status = 'closed')
        and (v_q is null or strpos(lower(b.display_name), v_q) > 0 or strpos(c.contact_address, v_q) > 0)
      order by coalesce(c.last_message_at, c.created_at) desc, c.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_status', (select private.count_breakdown(array_agg(status)) from s),
      'by_awaiting', (select private.count_breakdown(array_agg(awaiting)) from s),
      'by_category', (select private.count_breakdown(array_agg(last_category)) from s),
      'unread_messages', (select coalesce(sum(unread_count), 0) from s),
      'taken_over', (select count(*) from s where automation_paused),
      'inbound_daily', (select private.daily_counts(array_agg(last_inbound_at) filter (where last_inbound_at is not null), v_tz, 30) from s)
    ) into v_result;
    return v_result;

  elsif p_list = 'activity' then
    perform private.require_permission(p_organisation_id, 'events.read');
    v_cap := 50000;
    v_domain := nullif(v_filters ->> 'domain', '');
    v_entity := nullif(v_filters ->> 'entity_type', '');
    v_actor := nullif(v_filters ->> 'actor_type', '');
    if length(v_domain) > 60 or length(v_entity) > 60 or length(v_actor) > 60 then
      raise exception 'Unknown activity filter.' using errcode = '22023';
    end if;
    with s_all as materialized (
      select e.event_type, e.entity_type, e.actor_type, e.occurred_at
      from public.domain_events e
      where e.organisation_id = p_organisation_id
        and (v_domain is null or split_part(e.event_type, '.', 1) = v_domain)
        and (v_entity is null or e.entity_type = v_entity)
        and (v_actor is null or e.actor_type = v_actor)
      order by e.seq desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_domain', (select private.count_breakdown(array_agg(split_part(event_type, '.', 1))) from s),
      'by_event_type', (select private.count_breakdown(array_agg(event_type)) from s),
      'by_entity_type', (select private.count_breakdown(array_agg(entity_type)) from s),
      'by_actor_type', (select private.count_breakdown(array_agg(actor_type)) from s),
      'daily', (select private.daily_counts(array_agg(occurred_at), v_tz, 30) from s)
    ) into v_result;
    return v_result;

  elsif p_list = 'audit' then
    perform private.require_permission(p_organisation_id, 'audit.read');
    v_cap := 50000;
    v_action := nullif(v_filters ->> 'action', '');
    v_entity := nullif(v_filters ->> 'entity_type', '');
    v_actor := nullif(v_filters ->> 'actor_type', '');
    if length(v_action) > 120 or length(v_entity) > 60 or length(v_actor) > 60 then
      raise exception 'Unknown audit filter.' using errcode = '22023';
    end if;
    with s_all as materialized (
      select l.action, l.entity_type, l.actor_type, l.occurred_at
      from public.audit_logs l
      where l.organisation_id = p_organisation_id
        and (v_action is null or l.action = v_action)
        and (v_entity is null or l.entity_type = v_entity)
        and (v_actor is null or l.actor_type = v_actor)
      order by l.id desc
      limit v_cap + 1
    ), s as materialized (select * from s_all limit v_cap)
    select jsonb_build_object(
      'count', (select count(*) from s),
      'sampled', (select count(*) > v_cap from s_all),
      'by_action', (select private.count_breakdown(array_agg(action)) from s),
      'by_entity_type', (select private.count_breakdown(array_agg(entity_type)) from s),
      'by_actor_type', (select private.count_breakdown(array_agg(actor_type)) from s),
      'daily', (select private.daily_counts(array_agg(occurred_at), v_tz, 30) from s)
    ) into v_result;
    return v_result;
  end if;

  raise exception 'Unknown list.' using errcode = '22023';
end;
$$;

revoke execute on function public.get_list_statistics(uuid, text, jsonb) from public;
grant execute on function public.get_list_statistics(uuid, text, jsonb) to authenticated;
