-- Businesses list: sort by rating; filter by rating, low-rated reviews,
-- relationship stage, email, website and website status; website checks.
-- The statistics take the same filters, so the figures above the list always
-- describe the rows in it.
--
-- New list filters (p_filters keys), each optional:
--   rating    none | low (below 3.5) | mid (3.5-3.9) | good (4-4.4) | top (4.5+)
--   negative  yes | no   any 1-2 star review retrieved (needs reviews.read)
--   stage     a relationship stage (private.business_stage)
--   email     yes | no   an active email contact (needs contacts.read)
--   website   yes | no   a website address on record
--   site      active | inactive | not_found | unknown | none   website check
-- New sort: rating (lowest first by default; businesses without one last).
--
-- Website checks (public.website_checks): does the domain resolve, and does
-- the site respond? A real check makes requests to the business's site, which
-- simulation mode never does. So synthetic records get a simulated result
-- (deterministic from the domain, marked is_simulated) standing in for a
-- check of a real site, and real records stay 'unknown' (not checked) until
-- live checks are approved and a checker records their results. A trigger
-- keeps the rows in step with businesses.website_domain.

create table if not exists public.website_checks (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  domain text not null check (char_length(domain) <= 253),
  domain_status text not null check (domain_status in ('exists', 'not_found', 'unknown')),
  site_status text not null check (site_status in ('active', 'inactive', 'unknown')),
  http_status int check (http_status is null or http_status between 100 and 599),
  detail text check (detail is null or char_length(detail) <= 300),
  is_simulated boolean not null default false,
  checked_at timestamptz,
  updated_at timestamptz not null default now(),
  -- A domain that does not resolve has no working site.
  check (domain_status <> 'not_found' or site_status = 'inactive')
);
create index if not exists website_checks_org_idx on public.website_checks (organisation_id, site_status);

alter table public.website_checks enable row level security;
drop policy if exists website_checks_read on public.website_checks;
create policy website_checks_read on public.website_checks
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('businesses.read')));
grant select on public.website_checks to authenticated;
grant all on public.website_checks to service_role;

create or replace function private.refresh_website_check(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b record;
  v_host text;
  v_roll int;
begin
  select b.id, b.organisation_id, b.website_domain, b.is_synthetic into v_b
  from public.businesses b where b.id = p_business_id;
  v_host := lower(nullif(trim(coalesce(v_b.website_domain, '')), ''));
  if v_b.id is null or v_host is null then
    delete from public.website_checks where business_id = p_business_id;
    return;
  end if;
  if not v_b.is_synthetic then
    -- Real records are never checked in simulation; keep a recorded result while the domain is unchanged.
    insert into public.website_checks (business_id, organisation_id, domain, domain_status, site_status, detail, is_simulated, checked_at)
    values (v_b.id, v_b.organisation_id, v_host, 'unknown', 'unknown',
            'Not checked: live website checks are off in simulation mode.', false, null)
    on conflict (business_id) do update
      set domain = excluded.domain, domain_status = excluded.domain_status, site_status = excluded.site_status,
          http_status = null, detail = excluded.detail, is_simulated = false, checked_at = null, updated_at = now()
      where public.website_checks.domain is distinct from excluded.domain or public.website_checks.is_simulated;
    return;
  end if;
  -- Simulated outcome, the same every time for the same domain: 8% do not
  -- resolve, 14% resolve without a working site, the rest respond.
  v_roll := ('x' || substr(md5(v_host), 1, 4))::bit(16)::int % 100;
  insert into public.website_checks (business_id, organisation_id, domain, domain_status, site_status, http_status, detail, is_simulated, checked_at)
  values (
    v_b.id, v_b.organisation_id, v_host,
    case when v_roll < 8 then 'not_found' else 'exists' end,
    case when v_roll < 22 then 'inactive' else 'active' end,
    case when v_roll < 8 then null when v_roll < 22 then 503 else 200 end,
    case when v_roll < 8 then 'The domain did not resolve (simulated check).'
         when v_roll < 22 then 'The domain resolves but the site did not respond (simulated check).'
         else 'The site responded (simulated check).' end,
    true, now())
  on conflict (business_id) do update
    set domain = excluded.domain, domain_status = excluded.domain_status, site_status = excluded.site_status,
        http_status = excluded.http_status, detail = excluded.detail, is_simulated = true,
        checked_at = excluded.checked_at, updated_at = now();
end;
$$;

create or replace function private.businesses_website_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.refresh_website_check(new.id);
  return null;
end;
$$;

drop trigger if exists businesses_website_check on public.businesses;
create trigger businesses_website_check
  after insert or update of website_domain, is_synthetic on public.businesses
  for each row execute function private.businesses_website_check();

revoke execute on function private.refresh_website_check(uuid) from public;
revoke execute on function private.businesses_website_check() from public;

-- Existing businesses.
select private.refresh_website_check(b.id) from public.businesses b where b.website_domain is not null;

create or replace function private.business_rating(p_business_id uuid)
returns numeric
language sql
stable
set search_path = ''
as $$
  -- The rating the list shows: the latest provider snapshot still inside its retention period.
  select es.rating
  from public.external_business_snapshots es
  where es.business_id = p_business_id and es.retain_until > now()
  order by es.fetched_at desc
  limit 1;
$$;

-- Rejects unknown values (22023) and filters the person may not use (42501).
create or replace function private.check_business_filters(p_organisation_id uuid, p_filters jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_rating text := nullif(p_filters ->> 'rating', '');
  v_email text := nullif(p_filters ->> 'email', '');
  v_website text := nullif(p_filters ->> 'website', '');
  v_site text := nullif(p_filters ->> 'site', '');
  v_negative text := nullif(p_filters ->> 'negative', '');
  v_stage text := nullif(p_filters ->> 'stage', '');
begin
  if (v_rating is not null and v_rating not in ('none', 'low', 'mid', 'good', 'top'))
     or (v_email is not null and v_email not in ('yes', 'no'))
     or (v_website is not null and v_website not in ('yes', 'no'))
     or (v_site is not null and v_site not in ('active', 'inactive', 'not_found', 'unknown', 'none'))
     or (v_stage is not null and v_stage not in ('none', 'contacted', 'replied', 'agreed', 'documents', 'submitted',
                                                  'processing', 'invoiced', 'paid', 'client'))
     or (v_negative is not null and v_negative not in ('yes', 'no')) then
    raise exception 'Unknown business filter.' using errcode = '22023';
  end if;
  if v_email is not null and not private.has_permission(p_organisation_id, 'contacts.read') then
    raise exception 'Filtering by email needs permission to read contacts.' using errcode = '42501';
  end if;
  if v_negative is not null and not private.has_permission(p_organisation_id, 'reviews.read') then
    raise exception 'Filtering by low-rated reviews needs permission to read reviews.' using errcode = '42501';
  end if;
end;
$$;

-- Whether a business passes the optional filters above (callers skip it when none is set).
create or replace function private.business_extra_match(
  p_business_id uuid, p_domain text, p_rating text, p_email text, p_website text, p_site text, p_negative text, p_stage text
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    (p_rating is null or coalesce(case p_rating
        when 'none' then x.r is null
        when 'low' then x.r < 3.5
        when 'mid' then x.r >= 3.5 and x.r < 4
        when 'good' then x.r >= 4 and x.r < 4.5
        when 'top' then x.r >= 4.5
      end, false))
    and (p_email is null or (p_email = 'yes') = exists (
      select 1 from public.business_contacts bc
      where bc.business_id = p_business_id and bc.kind = 'email' and bc.status = 'active'))
    and (p_website is null or (p_website = 'yes') = (nullif(trim(p_domain), '') is not null))
    and (p_site is null or case p_site
        when 'none' then nullif(trim(p_domain), '') is null
        else exists (
          select 1 from public.website_checks wc
          where wc.business_id = p_business_id
            and case p_site
                  when 'active' then wc.site_status = 'active'
                  when 'inactive' then wc.site_status = 'inactive'
                  when 'not_found' then wc.domain_status = 'not_found'
                  else wc.site_status = 'unknown'
                end)
      end)
    and (p_negative is null or (p_negative = 'yes') = exists (
      select 1 from public.business_review_indicators ri
      where ri.business_id = p_business_id and ri.negative_count > 0))
    and (p_stage is null or private.business_stage(p_business_id) = p_stage)
  from (select case when p_rating is null then null else private.business_rating(p_business_id) end as r) x;
$$;

revoke execute on function private.business_rating(uuid) from public;
revoke execute on function private.check_business_filters(uuid, jsonb) from public;
revoke execute on function private.business_extra_match(uuid, text, text, text, text, text, text, text) from public;

create or replace function public.list_businesses_page(
  p_organisation_id uuid,
  p_filters jsonb default '{}'::jsonb,
  p_page int default 1,
  p_page_size int default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_size int := least(greatest(coalesce(p_page_size, 50), 10), 200);
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_offset int;
  v_q text := nullif(trim(v_filters ->> 'q'), '');
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'active');
  v_synthetic text := coalesce(nullif(v_filters ->> 'synthetic', ''), 'all');
  v_state text := nullif(v_filters ->> 'state', '');
  v_industry text := nullif(v_filters ->> 'industry_key', '');
  v_sort text := coalesce(nullif(v_filters ->> 'sort', ''), 'created');
  v_rating text := nullif(v_filters ->> 'rating', '');
  v_email text := nullif(v_filters ->> 'email', '');
  v_website text := nullif(v_filters ->> 'website', '');
  v_site text := nullif(v_filters ->> 'site', '');
  v_negative text := nullif(v_filters ->> 'negative', '');
  v_stage text := nullif(v_filters ->> 'stage', '');
  v_extra boolean;
  v_dir text;
  v_col text;
  v_nulls text;
  v_where text;
  v_contacts boolean;
  v_reviews boolean;
  v_matches uuid[];
  v_ids uuid[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'businesses.read');
  v_contacts := private.has_permission(p_organisation_id, 'contacts.read');
  v_reviews := private.has_permission(p_organisation_id, 'reviews.read');
  v_dir := coalesce(nullif(v_filters ->> 'dir', ''), case when v_sort in ('name', 'rating') then 'asc' else 'desc' end);
  if v_status not in ('active', 'merged', 'archived', 'all')
     or v_synthetic not in ('all', 'synthetic', 'real')
     or v_sort not in ('created', 'name', 'first_seen', 'rating')
     or v_dir not in ('asc', 'desc') then
    raise exception 'Unknown business filter.' using errcode = '22023';
  end if;
  if length(v_q) > 200 then
    raise exception 'Search text is too long.' using errcode = '22023';
  end if;
  perform private.check_business_filters(p_organisation_id, v_filters);
  v_extra := coalesce(v_rating, v_email, v_website, v_site, v_negative, v_stage) is not null;
  -- Pages end at the list's 10,000-row cap.
  v_page := least(v_page, ceil(10000.0 / v_size)::int);
  v_offset := (v_page - 1) * v_size;
  -- Whitelisted sort expressions only; never text from the request. Businesses
  -- without a rating sort last either way; the other keys are never null, and
  -- keep their index order.
  v_col := case v_sort
    when 'name' then 'b.normalised_name'
    when 'first_seen' then 'b.first_seen_at'
    when 'rating' then 'private.business_rating(b.id)'
    else 'b.created_at' end;
  v_nulls := case when v_sort = 'rating' then ' nulls last' else '' end;
  v_where := $w$
        b.organisation_id = $1
        and ($2 = 'all' or b.status = $2)
        and ($3 = 'all' or b.is_synthetic = ($3 = 'synthetic'))
        and ($4::text is null or b.state = $4)
        and ($5::text is null or b.industry_key = $5)
        and ($6::uuid[] is null or b.id = any ($6))
        and (not $9 or private.business_extra_match(b.id, b.website_domain, $10, $11, $12, $13, $14, $15))
  $w$;

  v_matches := private.business_search_ids(p_organisation_id, v_q);

  execute format($q$
    select array_agg(x.id order by x.k %1$s%4$s, x.id %1$s)
    from (
      select b.id, %2$s as k
      from public.businesses b
      where %3$s
      order by %2$s %1$s%4$s, b.id %1$s
      offset $7 limit $8
    ) x
  $q$, v_dir, v_col, v_where, v_nulls)
  into v_ids
  using p_organisation_id, v_status, v_synthetic, v_state, v_industry, v_matches, v_offset, v_size,
        v_extra, v_rating, v_email, v_website, v_site, v_negative, v_stage;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, jsonb_build_object(
      'id', b.id, 'display_name', b.display_name, 'industry_key', b.industry_key, 'street', b.street,
      'suburb', b.suburb, 'state', b.state, 'postcode', b.postcode, 'phone_e164', b.phone_e164,
      'website_domain', b.website_domain, 'status', b.status, 'structure', b.structure,
      'merged_into_id', b.merged_into_id, 'is_synthetic', b.is_synthetic, 'source', b.source,
      'first_seen_at', b.first_seen_at, 'last_seen_at', b.last_seen_at, 'created_at', b.created_at,
      'abn', le.abn,
      'rating', s.rating, 'review_count', s.review_count, 'snapshot_provider_key', s.provider_key,
      'snapshot_fetched_at', s.fetched_at, 'snapshot_completeness', s.completeness,
      'pending_candidates', (select count(*) from public.business_match_candidates mc
                             where mc.status = 'pending' and (mc.business_id = b.id or mc.candidate_business_id = b.id)),
      'emails', case when v_contacts then coalesce(
                  (select jsonb_agg(bc.value order by bc.created_at, bc.id) from public.business_contacts bc
                   where bc.business_id = b.id and bc.kind = 'email' and bc.status = 'active'), '[]'::jsonb) end,
      'phones', case when v_contacts then coalesce(
                  (select jsonb_agg(bc.value order by bc.created_at, bc.id) from public.business_contacts bc
                   where bc.business_id = b.id and bc.kind = 'phone' and bc.status = 'active'
                     and bc.value is distinct from b.phone_e164), '[]'::jsonb) end,
      'stage', private.business_stage(b.id),
      'website_check', (select jsonb_build_object('domain_status', wc.domain_status, 'site_status', wc.site_status,
                                                  'http_status', wc.http_status, 'detail', wc.detail,
                                                  'simulated', wc.is_simulated, 'checked_at', wc.checked_at)
                        from public.website_checks wc where wc.business_id = b.id)
    ) || case when v_reviews then jsonb_build_object(
           'reviews', (select jsonb_build_object('dataset', ri.dataset, 'retrieved', ri.retrieved_count,
                                                 'negative', ri.negative_count, 'flagged', ri.flagged_count)
                       from public.business_review_indicators ri where ri.business_id = b.id))
         else '{}'::jsonb end as r
    from unnest(coalesce(v_ids, '{}'::uuid[])) with ordinality as ids(id, o)
    join public.businesses b on b.id = ids.id
    left join public.legal_entities le on le.id = b.legal_entity_id
    left join lateral (
      select x.rating, x.review_count, x.provider_key, x.fetched_at, x.completeness
      from public.external_business_snapshots x
      where x.business_id = b.id and x.retain_until > now()
      order by x.fetched_at desc limit 1
    ) s on true
  ) page;

  execute format($q$
    select count(*) from (select 1 from public.businesses b where %1$s limit 10001) x
  $q$, v_where)
  into v_total
  using p_organisation_id, v_status, v_synthetic, v_state, v_industry, v_matches, v_offset, v_size,
        v_extra, v_rating, v_email, v_website, v_site, v_negative, v_stage;

  return jsonb_build_object(
    'version', 2,
    'rows', v_rows,
    'page', v_page,
    'page_size', v_size,
    'total', least(v_total, 10000),
    'total_capped', v_total > 10000,
    'sort', v_sort,
    'dir', v_dir
  );
end;
$$;

revoke execute on function public.list_businesses_page(uuid, jsonb, int, int) from public;
grant execute on function public.list_businesses_page(uuid, jsonb, int, int) to authenticated;

-- Statistics: the businesses list takes the same filters as list_businesses_page.
create or replace function public.get_list_statistics(p_organisation_id uuid, p_list text, p_filters jsonb default '{}'::jsonb)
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
  v_rating text;
  v_email text;
  v_website text;
  v_site text;
  v_negative text;
  v_stage text;
  v_extra boolean;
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
    perform private.check_business_filters(p_organisation_id, v_filters);
    v_rating := nullif(v_filters ->> 'rating', '');
    v_email := nullif(v_filters ->> 'email', '');
    v_website := nullif(v_filters ->> 'website', '');
    v_site := nullif(v_filters ->> 'site', '');
    v_negative := nullif(v_filters ->> 'negative', '');
    v_stage := nullif(v_filters ->> 'stage', '');
    v_extra := coalesce(v_rating, v_email, v_website, v_site, v_negative, v_stage) is not null;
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
        and (not v_extra or private.business_extra_match(b.id, b.website_domain, v_rating, v_email, v_website, v_site, v_negative, v_stage))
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
      'first_seen_daily', (select private.daily_counts(array_agg(first_seen_at), v_tz, 30) from s),
      -- Relationship stages for at most 20,000 of them (a few index lookups each).
      'by_stage', (select private.count_breakdown(array_agg(private.business_stage(x.id))) from (select id from s limit 20000) x),
      'site_active', (select count(*) from s join public.website_checks wc on wc.business_id = s.id where wc.site_status = 'active'),
      'site_inactive', (select count(*) from s join public.website_checks wc on wc.business_id = s.id where wc.site_status = 'inactive'),
      'site_unchecked', (select count(*) from s join public.website_checks wc on wc.business_id = s.id where wc.site_status = 'unknown')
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

