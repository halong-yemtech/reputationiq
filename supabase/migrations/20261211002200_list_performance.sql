-- =============================================================================
-- List, search and dashboard performance at high volume.
--
-- 1. Indexes that match how list pages filter and sort, so a page of 50 rows
--    reads about 50 index entries however large the table grows.
-- 2. list_review_assessments: picks the page through the index first and
--    builds JSON only for that page (it previously joined and sorted every
--    stored review: 2.6 s at 54,000 reviews, 43 ms after).
-- 3. list_businesses: search runs through index-friendly lookups (trigram on
--    the normalised name, exact phone, domain, postcode, ABN) before the page
--    is ordered, instead of filtering every row.
-- 4. Both lists return `total`, an exact count with a cap (10,000 businesses,
--    1,000 assessments; `total_capped` is true beyond it), so pages can say
--    "1–50 of 1,860" without counting millions of rows.
-- 5. search_records: global search for the command palette.
-- 6. get_dashboard_trends: daily series and breakdowns for the dashboard,
--    read through date-range indexes.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Indexes
-- -----------------------------------------------------------------------------
create index if not exists review_assessments_org_assessed_idx
  on public.review_assessments (organisation_id, assessed_at desc, id desc);
create index if not exists review_cache_current_assessment_idx
  on public.review_cache (current_assessment_id) where current_assessment_id is not null;
create index if not exists businesses_org_created_idx
  on public.businesses (organisation_id, created_at desc, id desc);
create index if not exists businesses_name_trgm_idx
  on public.businesses using gin (normalised_name extensions.gin_trgm_ops);
create index if not exists agreements_org_created_idx on public.agreements (organisation_id, created_at desc);
create index if not exists clients_org_created_idx on public.clients (organisation_id, created_at desc);
create index if not exists invoices_org_created_idx on public.invoices (organisation_id, created_at desc);
create index if not exists invoices_org_issue_idx on public.invoices (organisation_id, issue_date);
create index if not exists quotations_org_created_idx on public.quotations (organisation_id, created_at desc);
create index if not exists case_outcomes_org_verified_idx on public.case_outcomes (organisation_id, verified_at desc);
create index if not exists exception_records_org_seen_idx on public.exception_records (organisation_id, last_seen_at desc);
create index if not exists email_messages_org_sent_idx
  on public.email_messages (organisation_id, sent_at) where sent_at is not null;
create index if not exists inbound_emails_org_received_idx on public.inbound_emails (organisation_id, received_at);
create index if not exists review_cases_org_submitted_idx
  on public.review_cases (organisation_id, submitted_at) where submitted_at is not null;
create index if not exists payment_allocations_org_created_idx on public.payment_allocations (organisation_id, created_at);

-- -----------------------------------------------------------------------------
-- 2. Review assessments: index-first page, capped total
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
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_ids uuid[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'reviews.read');
  if v_queue not in ('all', 'verification')
     or v_verif not in ('all', 'unverified', 'confirmed', 'corrected')
     or v_synthetic not in ('all', 'synthetic', 'real')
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

  -- The page first, read in index order; JSON is built only for these rows.
  select array_agg(id order by assessed_at desc, id desc) into v_ids
  from (
    select a.id, a.assessed_at
    from public.review_assessments a
    where a.organisation_id = p_organisation_id
      and exists (select 1 from public.review_cache c where c.current_assessment_id = a.id and c.retain_until > now())
      -- The verification queue: flags awaiting a person, most actionable first.
      and (v_queue = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
      and (v_class is null or coalesce(a.verified_classification, a.classification) = v_class)
      and (v_elig is null or coalesce(a.verified_eligibility, a.eligibility) = v_elig)
      and (v_verif = 'all' or a.verification_status = v_verif)
      and (v_synthetic = 'all' or a.is_synthetic = (v_synthetic = 'synthetic'))
      and (v_business is null or a.business_id = v_business)
      and (v_cursor_at is null or (a.assessed_at, a.id) < (v_cursor_at, v_cursor_id))
    order by a.assessed_at desc, a.id desc
    limit v_limit + 1
  ) page;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, private.assessment_json(a) || jsonb_build_object(
      'review_id', c.id, 'rating', c.rating, 'text', c.review_text, 'published_at', c.published_at,
      'author_label', c.author_label, 'provider_key', c.provider_key, 'is_synthetic', a.is_synthetic,
      'business', private.business_summary(c.business_id)
    ) as r
    from unnest(coalesce(v_ids, '{}'::uuid[])) with ordinality as ids(id, o)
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
    'rows', (select coalesce(jsonb_agg(e order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality as t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then
                     jsonb_build_object('assessed_at', v_rows -> (v_limit - 1) ->> 'assessed_at',
                                        'id', v_rows -> (v_limit - 1) ->> 'id') end,
    'total', least(v_total, 1000),
    'total_capped', coalesce(v_total > 1000, false)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Businesses: index-friendly search, capped total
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
  v_norm text;
  v_phone text;
  v_abn text;
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'active');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_matches uuid[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'businesses.read');
  if v_status not in ('active', 'merged', 'archived', 'all') or v_synthetic not in ('all', 'synthetic', 'real') then
    raise exception 'Unknown business filter.' using errcode = '22023';
  end if;
  if length(v_q) > 200 then
    raise exception 'Search text is too long.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    v_cursor_at := (v_filters #>> '{cursor,created_at}')::timestamptz;
    v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
  end if;

  -- Search: each branch can use its own index; at most 10,000 candidates.
  if v_q is not null then
    v_norm := private.normalise_business_name(v_q);
    v_phone := private.normalise_phone_au(v_q);
    v_abn := case when private.is_valid_abn(regexp_replace(v_q, '\s', '', 'g')) then regexp_replace(v_q, '\s', '', 'g') end;
    select coalesce(array_agg(id), '{}'::uuid[]) into v_matches from (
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
    from (
      select b.*
      from public.businesses b
      where b.organisation_id = p_organisation_id
        and (v_status = 'all' or b.status = v_status)
        and (v_synthetic = 'all' or b.is_synthetic = (v_synthetic = 'synthetic'))
        and (v_state is null or b.state = v_state)
        and (v_industry is null or b.industry_key = v_industry)
        and (v_matches is null or b.id = any (v_matches))
        and (v_cursor_at is null or (b.created_at, b.id) < (v_cursor_at, v_cursor_id))
      order by b.created_at desc, b.id desc
      limit v_limit + 1
    ) b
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
    'rows', (select coalesce(jsonb_agg(e order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality as t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then
                     jsonb_build_object('created_at', v_rows -> (v_limit - 1) ->> 'created_at',
                                        'id', v_rows -> (v_limit - 1) ->> 'id') end,
    'total', least(v_total, 10000),
    'total_capped', coalesce(v_total > 10000, false)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Global search (command palette)
-- -----------------------------------------------------------------------------
create function public.search_records(p_organisation_id uuid, p_query text, p_limit int default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(trim(p_query), '');
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 20);
  v_can_businesses boolean := private.has_permission(p_organisation_id, 'businesses.read');
  v_can_cases boolean := private.has_permission(p_organisation_id, 'cases.read');
  v_can_invoices boolean := private.has_permission(p_organisation_id, 'invoices.read');
  v_norm text;
  v_phone text;
  v_number int;
  v_businesses jsonb := '[]'::jsonb;
  v_cases jsonb := '[]'::jsonb;
  v_invoices jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if not (v_can_businesses or v_can_cases or v_can_invoices) then
    raise exception 'You do not have permission to search this organisation.' using errcode = '42501';
  end if;
  if length(v_q) > 100 then
    raise exception 'Search text is too long.' using errcode = '22023';
  end if;
  if v_q is null or length(v_q) < 2 then
    return jsonb_build_object('businesses', v_businesses, 'cases', v_cases, 'invoices', v_invoices);
  end if;

  v_norm := private.normalise_business_name(v_q);
  v_phone := private.normalise_phone_au(v_q);
  v_number := case when v_q ~ '^#?[0-9]{1,9}$' then ltrim(v_q, '#')::int end;

  if v_can_businesses and coalesce(v_norm, '') <> '' then
    -- Up to 200 trigram candidates, ranked by similarity: cheap at any size.
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'display_name', c.display_name, 'suburb', c.suburb, 'state', c.state,
             'industry_key', c.industry_key, 'status', c.status) order by c.rank desc, c.display_name), '[]'::jsonb)
    into v_businesses
    from (
      select m.*, extensions.similarity(m.normalised_name, v_norm) as rank
      from (
        select b.id, b.display_name, b.suburb, b.state, b.industry_key, b.status, b.normalised_name
        from public.businesses b
        where b.organisation_id = p_organisation_id and b.status <> 'merged'
          and (b.normalised_name like '%' || v_norm || '%' or b.phone_e164 = v_phone or b.website_domain = lower(v_q))
        limit 200
      ) m
      order by rank desc, m.display_name
      limit v_limit
    ) c;
  end if;

  if v_can_cases then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'case_number', x.case_number, 'status', x.status, 'business_name', x.display_name)
           order by x.case_number desc), '[]'::jsonb)
    into v_cases
    from (
      select rc.id, rc.case_number, rc.status, b.display_name
      from public.review_cases rc
      join public.businesses b on b.id = rc.business_id
      where rc.organisation_id = p_organisation_id
        and (rc.case_number = v_number or (v_number is null and b.normalised_name like '%' || v_norm || '%'))
      order by rc.case_number desc
      limit v_limit
    ) x;
  end if;

  if v_can_invoices then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'number_label', x.number_label, 'status', x.status, 'total_cents', x.total_cents,
             'business_name', x.business_name) order by x.invoice_number desc), '[]'::jsonb)
    into v_invoices
    from (
      select i.id, i.invoice_number, i.number_label, i.status, i.total_cents, i.customer ->> 'business_name' as business_name
      from public.invoices i
      where i.organisation_id = p_organisation_id
        and (i.invoice_number = v_number
             or i.number_label ilike '%' || v_q || '%'
             or i.payment_reference = upper(v_q)
             or (i.customer ->> 'business_name') ilike '%' || v_q || '%')
      order by i.invoice_number desc
      limit v_limit
    ) x;
  end if;

  return jsonb_build_object('businesses', v_businesses, 'cases', v_cases, 'invoices', v_invoices);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Dashboard trends
-- -----------------------------------------------------------------------------
create function public.get_dashboard_trends(p_organisation_id uuid, p_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 7), 365);
  v_tz text;
  v_today date;
  v_from_date date;
  v_from timestamptz;
  v_series jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_today := (now() at time zone v_tz)::date;
  v_from_date := v_today - (v_days - 1);
  v_from := v_from_date::timestamp at time zone v_tz;

  with days as (
    select d::date as day from generate_series(v_from_date, v_today, interval '1 day') d
  ),
  businesses as (
    select (b.created_at at time zone v_tz)::date as day, count(*) as n
    from public.businesses b where b.organisation_id = p_organisation_id and b.created_at >= v_from group by 1
  ),
  assessments as (
    select (a.assessed_at at time zone v_tz)::date as day, count(*) as n,
           count(*) filter (where coalesce(a.verified_eligibility, a.eligibility) <> 'not_eligible') as flagged
    from public.review_assessments a where a.organisation_id = p_organisation_id and a.assessed_at >= v_from group by 1
  ),
  sent as (
    select (m.sent_at at time zone v_tz)::date as day, count(*) as n
    from public.email_messages m where m.organisation_id = p_organisation_id and m.sent_at >= v_from group by 1
  ),
  replies as (
    select (e.received_at at time zone v_tz)::date as day, count(*) as n
    from public.inbound_emails e where e.organisation_id = p_organisation_id and e.received_at >= v_from group by 1
  ),
  submitted as (
    select (c.submitted_at at time zone v_tz)::date as day, count(*) as n
    from public.review_cases c where c.organisation_id = p_organisation_id and c.submitted_at >= v_from group by 1
  ),
  removals as (
    select (o.verified_at at time zone v_tz)::date as day, count(*) as n
    from public.case_outcomes o where o.organisation_id = p_organisation_id and o.verified_at >= v_from and o.status <> 'void' group by 1
  ),
  invoiced as (
    select i.issue_date as day, sum(i.total_cents) as cents
    from public.invoices i
    where i.organisation_id = p_organisation_id and i.issue_date >= v_from_date
      and i.status not in ('draft', 'cancelled') group by 1
  ),
  collected as (
    select (p.created_at at time zone v_tz)::date as day, sum(p.amount_cents) as cents
    from public.payment_allocations p where p.organisation_id = p_organisation_id and p.created_at >= v_from group by 1
  ),
  costs as (
    select (c.occurred_at at time zone v_tz)::date as day, sum(c.amount_micros) as micros
    from public.cost_events c where c.organisation_id = p_organisation_id and c.occurred_at >= v_from group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'date', d.day,
    'businesses', coalesce(b.n, 0),
    'assessments', coalesce(a.n, 0),
    'flagged', coalesce(a.flagged, 0),
    'emails_sent', coalesce(s.n, 0),
    'replies', coalesce(r.n, 0),
    'cases_submitted', coalesce(cs.n, 0),
    'removals', coalesce(rm.n, 0),
    'invoiced_cents', coalesce(iv.cents, 0),
    'collected_cents', coalesce(cl.cents, 0),
    'cost_micros', coalesce(ct.micros, 0)
  ) order by d.day), '[]'::jsonb)
  into v_series
  from days d
  left join businesses b on b.day = d.day
  left join assessments a on a.day = d.day
  left join sent s on s.day = d.day
  left join replies r on r.day = d.day
  left join submitted cs on cs.day = d.day
  left join removals rm on rm.day = d.day
  left join invoiced iv on iv.day = d.day
  left join collected cl on cl.day = d.day
  left join costs ct on ct.day = d.day;

  return jsonb_build_object(
    'from', v_from_date,
    'to', v_today,
    'series', v_series,
    'cases_by_status', (
      select coalesce(jsonb_agg(jsonb_build_object('status', x.status, 'count', x.n) order by x.n desc), '[]'::jsonb)
      from (select c.status, count(*) as n from public.review_cases c
            where c.organisation_id = p_organisation_id group by c.status) x),
    'opportunities_by_status', (
      select coalesce(jsonb_agg(jsonb_build_object('status', x.status, 'count', x.n) order by x.n desc), '[]'::jsonb)
      from (select o.status, count(*) as n from public.opportunities o
            where o.organisation_id = p_organisation_id group by o.status) x),
    'invoices_by_status', (
      select coalesce(jsonb_agg(jsonb_build_object('status', x.status, 'count', x.n, 'cents', x.cents) order by x.n desc), '[]'::jsonb)
      from (select i.status, count(*) as n, sum(i.total_cents) as cents from public.invoices i
            where i.organisation_id = p_organisation_id group by i.status) x),
    'assessments_by_eligibility', (
      select coalesce(jsonb_agg(jsonb_build_object('eligibility', x.e, 'count', x.n) order by x.n desc), '[]'::jsonb)
      from (select coalesce(a.verified_eligibility, a.eligibility) as e, count(*) as n
            from public.review_assessments a
            where a.organisation_id = p_organisation_id and a.assessed_at >= v_from group by 1) x)
  );
end;
$$;

revoke execute on function public.search_records(uuid, text, int) from public;
revoke execute on function public.get_dashboard_trends(uuid, int) from public;
grant execute on function public.search_records(uuid, text, int) to authenticated;
grant execute on function public.get_dashboard_trends(uuid, int) to authenticated;
