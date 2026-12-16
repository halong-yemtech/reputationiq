-- =============================================================================
-- Positive reviews are never cases (owner decision of 2026-12-16).
--
-- The business is our client and disputes reviews that harm it. A 4 or 5 star
-- review is never one: the rules assessor flagged glowing testimonials as
-- "potential fake engagement" or "potential legal issue", which made 17 of 24
-- opportunities noise. From now on only reviews rated 1 to 3 stars can:
--   * count as flagged, confirmed or needs-review on a business
--     (business_review_indicators, so they also stop creating opportunities);
--   * make an opportunity compliance-eligible (opportunity_compliance) or
--     count as a confirmed case (confirmed_cases, eligible_review_count);
--   * appear in the review verification queue.
-- An open opportunity whose only potential cases are positive reviews is
-- disqualified by the system ('no_legitimate_cases', no person), and reopened
-- automatically if a review rated 1 to 3 stars later becomes a potential case.
-- Assessments are not changed: they stay as recorded, and a person's
-- verification of a positive review is kept but no longer counts.
-- =============================================================================

create or replace function private.refresh_review_indicators(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_last public.review_retrievals%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    return;
  end if;
  if v_b.status = 'merged' then
    delete from public.business_review_indicators where business_id = v_b.id;
    return;
  end if;

  select * into v_last from public.review_retrievals r
  where r.business_id = v_b.id and r.status in ('completed', 'failed')
  order by r.finished_at desc nulls last, r.created_at desc limit 1;

  insert into public.business_review_indicators as i (
    business_id, organisation_id, reported_rating, reported_review_count, reported_provider_key, retrieved_count,
    dataset, star_1, star_2, star_3, star_4, star_5, negative_count, negative_share, recent_negative_count,
    latest_review_at, median_review_age_days, assessed_count, flagged_count, confirmed_count, needs_review_count,
    last_retrieved_at, last_assessed_at, is_synthetic, computed_at
  )
  select
    v_b.id, v_b.organisation_id, s.rating, s.review_count, s.provider_key, agg.n,
    case when agg.n = 0 then 'none'
         when v_last.status = 'completed' and v_last.completeness = 'complete' then 'complete'
         else 'sample' end,
    agg.s1, agg.s2, agg.s3, agg.s4, agg.s5, agg.s1 + agg.s2,
    case when agg.n > 0 then round((agg.s1 + agg.s2)::numeric / agg.n, 4) end,
    agg.recent_negative, agg.latest, agg.median_age, agg.assessed, agg.flagged, agg.confirmed, agg.needs_review,
    (select max(r.finished_at) from public.review_retrievals r where r.business_id = v_b.id and r.status = 'completed'),
    agg.last_assessed, v_b.is_synthetic, now()
  from (
    select
      count(*)::int as n,
      count(*) filter (where c.rating = 1)::int as s1,
      count(*) filter (where c.rating = 2)::int as s2,
      count(*) filter (where c.rating = 3)::int as s3,
      count(*) filter (where c.rating = 4)::int as s4,
      count(*) filter (where c.rating = 5)::int as s5,
      count(*) filter (where c.rating <= 2 and c.published_at > now() - interval '90 days')::int as recent_negative,
      max(c.published_at) as latest,
      round(percentile_cont(0.5) within group (
        order by extract(epoch from (now() - c.published_at)) / 86400))::int as median_age,
      count(a.id)::int as assessed,
      -- Potential cases: reviews rated 1 to 3 stars only (20261216000800).
      count(a.id) filter (where a.verification_status = 'unverified'
                            and a.eligibility = 'potentially_eligible' and c.rating <= 3)::int as flagged,
      count(a.id) filter (where a.verification_status <> 'unverified'
                            and a.verified_eligibility = 'potentially_eligible' and c.rating <= 3)::int as confirmed,
      count(a.id) filter (where coalesce(a.verified_eligibility, a.eligibility) = 'needs_review'
                            and c.rating <= 3)::int as needs_review,
      max(a.assessed_at) as last_assessed
    from public.review_cache c
    left join public.review_assessments a on a.id = c.current_assessment_id
    where c.business_id = v_b.id and c.retain_until > now()
  ) agg
  left join lateral (
    select x.rating, x.review_count, x.provider_key
    from public.external_business_snapshots x
    where x.business_id = v_b.id and x.retain_until > now()
    order by x.fetched_at desc limit 1
  ) s on true
  on conflict (business_id) do update set
    reported_rating = excluded.reported_rating,
    reported_review_count = excluded.reported_review_count,
    reported_provider_key = excluded.reported_provider_key,
    retrieved_count = excluded.retrieved_count,
    dataset = excluded.dataset,
    star_1 = excluded.star_1, star_2 = excluded.star_2, star_3 = excluded.star_3,
    star_4 = excluded.star_4, star_5 = excluded.star_5,
    negative_count = excluded.negative_count,
    negative_share = excluded.negative_share,
    recent_negative_count = excluded.recent_negative_count,
    latest_review_at = excluded.latest_review_at,
    median_review_age_days = excluded.median_review_age_days,
    assessed_count = excluded.assessed_count,
    flagged_count = excluded.flagged_count,
    confirmed_count = excluded.confirmed_count,
    needs_review_count = excluded.needs_review_count,
    last_retrieved_at = excluded.last_retrieved_at,
    last_assessed_at = excluded.last_assessed_at,
    is_synthetic = excluded.is_synthetic,
    computed_at = excluded.computed_at;
end;
$$;

create or replace function private.opportunity_compliance(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_assessed int;
  v_confirmed int;
  v_flagged int;
  v_review int;
  v_positive int;
begin
  select b.status into v_status from public.businesses b where b.id = p_business_id;
  if v_status is distinct from 'active' then
    return jsonb_build_object('status', 'ineligible', 'reasons', jsonb_build_array('The business is not active.'));
  end if;
  -- Only reviews rated 1 to 3 stars can be cases: a business never disputes its
  -- own positive reviews (20261216000800).
  select count(a.id),
         count(a.id) filter (where c.rating <= 3 and a.verification_status <> 'unverified'
                               and a.verified_eligibility = 'potentially_eligible'),
         count(a.id) filter (where c.rating <= 3 and a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'),
         count(a.id) filter (where c.rating <= 3 and a.verification_status <> 'unverified' and a.verified_eligibility = 'needs_review'),
         count(a.id) filter (where c.rating >= 4 and coalesce(a.verified_eligibility, a.eligibility) <> 'not_eligible')
  into v_assessed, v_confirmed, v_flagged, v_review, v_positive
  from public.review_cache c
  join public.review_assessments a on a.id = c.current_assessment_id
  where c.business_id = p_business_id and c.retain_until > now();

  -- Only reviews a person confirmed make a business eligible. Assessor flags,
  -- ratings and expected value never do.
  if v_confirmed > 0 then
    return jsonb_build_object('status', 'eligible', 'potential_cases', true, 'reasons', jsonb_build_array(
      format('%s review(s) confirmed by a person as potential policy violations.', v_confirmed)));
  end if;
  if v_flagged > 0 then
    return jsonb_build_object('status', 'needs_review', 'potential_cases', true, 'reasons', jsonb_build_array(
      format('%s flagged review(s) await human verification.', v_flagged)));
  end if;
  if v_review > 0 then
    return jsonb_build_object('status', 'needs_review', 'potential_cases', true, 'reasons', jsonb_build_array(
      format('%s review(s) need legal review or the business''s records before any dispute.', v_review)));
  end if;
  if v_positive > 0 then
    -- positive_only and potential_cases: read by refresh_opportunity_compliance, never stored.
    return jsonb_build_object('status', 'ineligible', 'positive_only', true, 'reasons', jsonb_build_array(
      format('Only positive reviews were flagged (%s, rated 4 or 5 stars). A business does not dispute its own positive reviews.',
             v_positive)));
  end if;
  if v_assessed = 0 then
    return jsonb_build_object('status', 'needs_review', 'reasons', jsonb_build_array('No reviews have been assessed.'));
  end if;
  return jsonb_build_object('status', 'ineligible', 'reasons', jsonb_build_array(
    'No review has an identifiable policy violation. Negative reviews alone are never grounds for a dispute.'));
end;
$$;

create or replace function private.refresh_opportunity_compliance(p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.opportunities%rowtype;
  v jsonb;
  v_positive_only boolean;
  v_next text;
  v_name text;
  v_auto_reason constant text := 'Only positive (4 or 5 star) reviews were flagged. A business does not dispute its own positive reviews.';
begin
  select * into v_o from public.opportunities o where o.business_id = p_business_id for update;
  if not found then
    return;
  end if;
  v := private.opportunity_compliance(p_business_id);
  v_positive_only := coalesce((v ->> 'positive_only')::boolean, false);
  v_next := case
    -- Nothing to dispute but positive reviews: set aside by the system.
    when v_positive_only and v_o.status in ('identified', 'assessed', 'qualified') then 'disqualified'
    -- Set aside by the system, and now a review rated 1 to 3 stars is a potential case.
    when v_o.status = 'disqualified' and v_o.disqualified_by is null and v_o.disqualification_code = 'no_legitimate_cases'
         and coalesce((v ->> 'potential_cases')::boolean, false) then 'assessed'
    when v_o.status = 'qualified' and v ->> 'status' <> 'eligible' then 'assessed'
    else v_o.status end;
  if v ->> 'status' = v_o.compliance_status and v -> 'reasons' = v_o.compliance_reasons and v_next = v_o.status then
    return;
  end if;
  -- One statement, so the qualified-requires-eligible check holds throughout.
  update public.opportunities set
    compliance_status = v ->> 'status',
    compliance_reasons = v -> 'reasons',
    compliance_checked_at = now(),
    status = v_next,
    disqualification_code = case when v_next = 'disqualified' and v_o.status <> 'disqualified' then 'no_legitimate_cases'
                                 when v_next <> 'disqualified' then null else disqualification_code end,
    disqualification_reason = case when v_next = 'disqualified' and v_o.status <> 'disqualified' then v_auto_reason
                                   when v_next <> 'disqualified' then null else disqualification_reason end,
    disqualified_by = case when v_next = 'disqualified' then disqualified_by end,
    disqualified_at = case when v_next = 'disqualified' and v_o.status <> 'disqualified' then now()
                           when v_next <> 'disqualified' then null else disqualified_at end
  where id = v_o.id;

  if v_next = v_o.status then
    return;
  end if;
  select b.display_name into v_name from public.businesses b where b.id = p_business_id;
  perform private.write_audit(
    v_o.organisation_id, 'system', null,
    case when v_next = 'disqualified' then 'opportunity.auto_disqualified'
         when v_o.status = 'disqualified' then 'opportunity.auto_reopened'
         else 'opportunity.compliance_lost' end,
    'opportunity', v_o.id::text,
    case when v_next = 'disqualified' then v_auto_reason
         when v_o.status = 'disqualified' then 'A review rated 1 to 3 stars became a potential case.'
         else 'Compliance eligibility changed after the opportunity was qualified.' end,
    jsonb_build_object('status', v_o.status, 'compliance_status', v_o.compliance_status),
    jsonb_build_object('status', v_next, 'compliance_status', v ->> 'status', 'reasons', v -> 'reasons'),
    null, 'opportunities'
  );
  if v_o.status = 'qualified' then
    perform private.raise_exception_record(
      v_o.organisation_id, 'opportunity.compliance_lost', 'warning',
      left('Qualified lead lost compliance eligibility: ' || coalesce(v_name, 'unknown business'), 300),
      case when v_next = 'disqualified' then 'The lead was set aside: ' || v_auto_reason
           else 'The lead went back to "assessed". ' || coalesce(v -> 'reasons' ->> 0, '') end,
      jsonb_build_object('opportunity_id', v_o.id, 'business_id', p_business_id),
      'opportunity', v_o.id, 'opportunity_compliance:' || v_o.id::text, null
    );
  end if;
  perform private.publish_event(
    v_o.organisation_id, 'opportunity.status_changed', 'opportunity', v_o.id,
    jsonb_build_object('business_id', p_business_id, 'from', v_o.status, 'to', v_next,
                       'reason_code', case when v_next = 'disqualified' then 'positive_reviews_only'
                                           when v_o.status = 'disqualified' then 'potential_case_found'
                                           else 'compliance_changed' end),
    'opportunity.status_changed:' || v_o.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'system', null, 'opportunities', null, null, null, null, v_o.is_synthetic
  );
end;
$$;

create or replace function private.confirmed_cases(p_business_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'assessment_id', a.id, 'review_id', c.id, 'provider_review_id', c.provider_review_id,
    'classification', a.verified_classification, 'rating', c.rating, 'published_at', c.published_at
  ) order by c.published_at desc), '[]'::jsonb)
  from public.review_cache c join public.review_assessments a on a.id = c.current_assessment_id
  where c.business_id = p_business_id and c.retain_until > now()
    and a.verification_status <> 'unverified' and a.verified_eligibility = 'potentially_eligible'
    and c.rating <= 3;
$$;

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
        and ($2 = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'
                            and exists (select 1 from public.review_cache q where q.current_assessment_id = a.id and q.rating <= 3)))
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
        and (v_queue = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'
                                 and exists (select 1 from public.review_cache q where q.current_assessment_id = a.id and q.rating <= 3)))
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
    -- One pass instead of two materialised copies read once per breakdown (see
    -- the header): the newest cap + 1 matching rows are numbered, grouped once
    -- by every breakdown at the same time (grouping sets), and the extra row
    -- only decides `sampled`. Only the ordering sort can still spill (about 6 MB
    -- at 54,000 rows, a quarter of the old temporary I/O). EXECUTE plans each
    -- call with the real filters, so the review queue reads its partial index
    -- (review_assessments_verification_queue_idx).
    execute $q$
      with g as (
        select grouping(s.cls) as g_cls, grouping(s.elig) as g_elig, grouping(s.verif) as g_verif,
               grouping(s.sentiment) as g_sentiment, grouping(s.confidence) as g_confidence,
               grouping(s.rating_key) as g_rating, grouping(s.day) as g_day,
               grouping(s.cls, s.elig, s.verif, s.sentiment, s.confidence, s.rating_key, s.day) = 127 as is_total,
               s.cls, s.elig, s.verif, s.sentiment, s.confidence, s.rating_key, s.day,
               count(*) filter (where s.rn <= $8) as n,
               count(*) as n_all,
               avg(s.rating) filter (where s.rn <= $8) as mean_rating
        from (
          select x.cls, x.elig, x.verif, x.sentiment, x.confidence, x.rating,
                 coalesce(x.rating::text, 'none') as rating_key,
                 (x.assessed_at at time zone $9)::date as day,
                 row_number() over (order by x.assessed_at desc, x.id desc) as rn
          from (
            select coalesce(a.verified_classification, a.classification, 'none') as cls,
                   coalesce(a.verified_eligibility, a.eligibility, 'none') as elig,
                   coalesce(a.verification_status, 'none') as verif,
                   coalesce(a.sentiment, 'none') as sentiment,
                   coalesce(a.confidence, 'none') as confidence,
                   c.rating, a.assessed_at, a.id
            from public.review_assessments a
            join public.review_cache c on c.current_assessment_id = a.id and c.retain_until > now()
            where a.organisation_id = $1
              and ($2 = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible' and c.rating <= 3))
              and ($3::text is null or coalesce(a.verified_classification, a.classification) = $3)
              and ($4::text is null or coalesce(a.verified_eligibility, a.eligibility) = $4)
              and ($5 = 'all' or a.verification_status = $5)
              and ($6 = 'all' or a.is_synthetic = ($6 = 'synthetic'))
              and ($7::uuid is null or a.business_id = $7)
            order by a.assessed_at desc, a.id desc
            limit $8 + 1
          ) x
        ) s
        group by grouping sets ((s.cls), (s.elig), (s.verif), (s.sentiment), (s.confidence), (s.rating_key), (s.day), ())
      )
      select jsonb_build_object(
        'count', (select g.n from g where g.is_total),
        'sampled', (select g.n_all > $8 from g where g.is_total),
        'by_classification', (select coalesce(jsonb_agg(jsonb_build_object('key', g.cls, 'count', g.n) order by g.n desc, g.cls), '[]'::jsonb)
                              from g where g.g_cls = 0 and g.n > 0),
        'by_eligibility', (select coalesce(jsonb_agg(jsonb_build_object('key', g.elig, 'count', g.n) order by g.n desc, g.elig), '[]'::jsonb)
                           from g where g.g_elig = 0 and g.n > 0),
        'by_verification', (select coalesce(jsonb_agg(jsonb_build_object('key', g.verif, 'count', g.n) order by g.n desc, g.verif), '[]'::jsonb)
                            from g where g.g_verif = 0 and g.n > 0),
        'by_sentiment', (select coalesce(jsonb_agg(jsonb_build_object('key', g.sentiment, 'count', g.n) order by g.n desc, g.sentiment), '[]'::jsonb)
                         from g where g.g_sentiment = 0 and g.n > 0),
        'by_confidence', (select coalesce(jsonb_agg(jsonb_build_object('key', g.confidence, 'count', g.n) order by g.n desc, g.confidence), '[]'::jsonb)
                          from g where g.g_confidence = 0 and g.n > 0),
        'by_rating', (select coalesce(jsonb_agg(jsonb_build_object('key', g.rating_key, 'count', g.n) order by g.n desc, g.rating_key), '[]'::jsonb)
                      from g where g.g_rating = 0 and g.n > 0),
        'mean_rating', (select round(g.mean_rating::numeric, 2) from g where g.is_total),
        'assessed_daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', coalesce(g.n, 0)) order by d.day), '[]'::jsonb)
                           from (select generate_series((now() at time zone $9)::date - 29, (now() at time zone $9)::date, interval '1 day')::date as day) d
                           left join g on g.g_day = 0 and g.day = d.day)
      )
    $q$
    into v_result
    using p_organisation_id, v_queue, v_class, v_elig, v_verif, v_synthetic, v_business, v_cap, v_tz;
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
    -- One pass over the newest cap + 1 events (index order, no sort), grouped
    -- once by every breakdown (grouping sets); no materialised copies.
    execute $q$
      with g as (
        select grouping(s.domain) as g_domain, grouping(s.event_type) as g_event_type,
               grouping(s.entity_type) as g_entity_type, grouping(s.actor_type) as g_actor_type,
               grouping(s.day) as g_day,
               grouping(s.domain, s.event_type, s.entity_type, s.actor_type, s.day) = 31 as is_total,
               s.domain, s.event_type, s.entity_type, s.actor_type, s.day,
               count(*) filter (where s.rn <= $5) as n,
               count(*) as n_all
        from (
          select coalesce(split_part(x.event_type, '.', 1), 'none') as domain,
                 coalesce(x.event_type, 'none') as event_type,
                 coalesce(x.entity_type, 'none') as entity_type,
                 coalesce(x.actor_type, 'none') as actor_type,
                 (x.occurred_at at time zone $6)::date as day,
                 row_number() over (order by x.seq desc) as rn
          from (
            select e.seq, e.event_type, e.entity_type, e.actor_type, e.occurred_at
            from public.domain_events e
            where e.organisation_id = $1
              and ($2::text is null or split_part(e.event_type, '.', 1) = $2)
              and ($3::text is null or e.entity_type = $3)
              and ($4::text is null or e.actor_type = $4)
            order by e.seq desc
            limit $5 + 1
          ) x
        ) s
        group by grouping sets ((s.domain), (s.event_type), (s.entity_type), (s.actor_type), (s.day), ())
      )
      select jsonb_build_object(
        'count', (select g.n from g where g.is_total),
        'sampled', (select g.n_all > $5 from g where g.is_total),
        'by_domain', (select coalesce(jsonb_agg(jsonb_build_object('key', g.domain, 'count', g.n) order by g.n desc, g.domain), '[]'::jsonb)
                      from g where g.g_domain = 0 and g.n > 0),
        'by_event_type', (select coalesce(jsonb_agg(jsonb_build_object('key', g.event_type, 'count', g.n) order by g.n desc, g.event_type), '[]'::jsonb)
                          from g where g.g_event_type = 0 and g.n > 0),
        'by_entity_type', (select coalesce(jsonb_agg(jsonb_build_object('key', g.entity_type, 'count', g.n) order by g.n desc, g.entity_type), '[]'::jsonb)
                           from g where g.g_entity_type = 0 and g.n > 0),
        'by_actor_type', (select coalesce(jsonb_agg(jsonb_build_object('key', g.actor_type, 'count', g.n) order by g.n desc, g.actor_type), '[]'::jsonb)
                          from g where g.g_actor_type = 0 and g.n > 0),
        'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', coalesce(g.n, 0)) order by d.day), '[]'::jsonb)
                  from (select generate_series((now() at time zone $6)::date - 29, (now() at time zone $6)::date, interval '1 day')::date as day) d
                  left join g on g.g_day = 0 and g.day = d.day)
      )
    $q$
    into v_result
    using p_organisation_id, v_domain, v_entity, v_actor, v_cap, v_tz;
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
    -- Same single pass as the activity statistics, over audit_logs (id order).
    execute $q$
      with g as (
        select grouping(s.action) as g_action, grouping(s.entity_type) as g_entity_type,
               grouping(s.actor_type) as g_actor_type, grouping(s.day) as g_day,
               grouping(s.action, s.entity_type, s.actor_type, s.day) = 15 as is_total,
               s.action, s.entity_type, s.actor_type, s.day,
               count(*) filter (where s.rn <= $5) as n,
               count(*) as n_all
        from (
          select coalesce(x.action, 'none') as action,
                 coalesce(x.entity_type, 'none') as entity_type,
                 coalesce(x.actor_type, 'none') as actor_type,
                 (x.occurred_at at time zone $6)::date as day,
                 row_number() over (order by x.id desc) as rn
          from (
            select l.id, l.action, l.entity_type, l.actor_type, l.occurred_at
            from public.audit_logs l
            where l.organisation_id = $1
              and ($2::text is null or l.action = $2)
              and ($3::text is null or l.entity_type = $3)
              and ($4::text is null or l.actor_type = $4)
            order by l.id desc
            limit $5 + 1
          ) x
        ) s
        group by grouping sets ((s.action), (s.entity_type), (s.actor_type), (s.day), ())
      )
      select jsonb_build_object(
        'count', (select g.n from g where g.is_total),
        'sampled', (select g.n_all > $5 from g where g.is_total),
        'by_action', (select coalesce(jsonb_agg(jsonb_build_object('key', g.action, 'count', g.n) order by g.n desc, g.action), '[]'::jsonb)
                      from g where g.g_action = 0 and g.n > 0),
        'by_entity_type', (select coalesce(jsonb_agg(jsonb_build_object('key', g.entity_type, 'count', g.n) order by g.n desc, g.entity_type), '[]'::jsonb)
                           from g where g.g_entity_type = 0 and g.n > 0),
        'by_actor_type', (select coalesce(jsonb_agg(jsonb_build_object('key', g.actor_type, 'count', g.n) order by g.n desc, g.actor_type), '[]'::jsonb)
                          from g where g.g_actor_type = 0 and g.n > 0),
        'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'count', coalesce(g.n, 0)) order by d.day), '[]'::jsonb)
                  from (select generate_series((now() at time zone $6)::date - 29, (now() at time zone $6)::date, interval '1 day')::date as day) d
                  left join g on g.g_day = 0 and g.day = d.day)
      )
    $q$
    into v_result
    using p_organisation_id, v_action, v_entity, v_actor, v_cap, v_tz;
    return v_result;
  end if;

  raise exception 'Unknown list.' using errcode = '22023';
end;
$$;

-- -----------------------------------------------------------------------------
-- Backfill: recount every business (the indicators trigger refreshes its
-- opportunity), then refresh every opportunity once more.
-- -----------------------------------------------------------------------------
do $$
declare
  v_id uuid;
begin
  for v_id in select i.business_id from public.business_review_indicators i loop
    perform private.refresh_review_indicators(v_id);
  end loop;
  for v_id in select o.business_id from public.opportunities o loop
    perform private.refresh_opportunity_compliance(v_id);
  end loop;
end;
$$;
