-- =============================================================================
-- Query performance: fixes for slow calls measured on the hosted development
-- project on 2026-12-12 (one organisation: 54,491 review assessments and cached
-- reviews, 21,304 domain events and outbox rows, 5,127 audit rows).
--
-- Method: EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) of each statement, and each
-- function body timed in a read-only DO block, old and new side by side. The
-- instance is small (shared_buffers 224 MB, work_mem 2 MB): the first call
-- after a quiet minute ran 10-28x slower than the next one (dashboard trends
-- 1.5-2.5 s, then 0.1 s), in proportion to the pages and temporary files it
-- touched. The fixes below cut those, as well as warm time.
--
-- 1. Indexes
--    a. review_assessments_verification_queue_idx: the review queue page
--       (list_review_assessments with queue = verification) walked
--       review_assessments_org_assessed_idx and discarded 6,311 rows to fill a
--       page of 26 (3,645 buffers); its capped count seq-scanned all 54,491
--       assessments (2,543 pages) to find 262.
--    b. review_assessments_org_assessed_cover_idx: get_dashboard_trends read the
--       heap of every assessment in its 30-day window (2,543 pages) twice, for
--       the daily counts and for the eligibility breakdown.
--    c. review_cache_current_assessment_cover_idx: the "current, still retained
--       review" check and the rating come from the index instead of the heap
--       (3,204 pages in the assessment statistics' hash join, which cannot use
--       the existing partial index, and one heap visit per checked row in
--       list_review_assessments).
--    d. domain_events_org_seq_cover_idx: the activity statistics fetched 1,938
--       heap pages for four short columns.
--    e. outbox_events_org_open_idx: get_control_centre_snapshot seq-scanned all
--       21,304 outbox rows (329 pages) to count pending and failed ones (none).
--
-- 2. get_list_statistics, assessments / activity / audit branches. Each copied
--    its rows into two materialised CTEs (s_all, then s) and re-read them once
--    per breakdown (8-11 scans), building an array per breakdown. At 2 MB
--    work_mem the copies spilled to disk: assessments wrote 1,910 and read 5,731
--    temporary blocks per call plus a 5.6 MB on-disk sort and took 0.65-0.71 s
--    warm, 3-19 s cold; activity read 1,053 temporary blocks (0.11 s warm,
--    1.0-1.3 s cold). Now one pass numbers the newest cap + 1 rows and groups
--    them once with GROUPING SETS: assessments 0.23-0.41 s, activity 0.06 s,
--    audit 0.016 s (was 0.026 s) before the new indexes. The returned JSON is
--    byte-identical: checked against the old function on the hosted data for
--    14 filter combinations and on 55,000 synthetic rows for every list.
--    The businesses branch is the one from 20261212000400 (its filters, stages
--    and website checks), unchanged: this migration runs after it. A later
--    migration that redefines get_list_statistics must keep all of them.
--
-- 3. get_dashboard_trends: one pass over the window's assessments feeds both
--    the daily series and assessments_by_eligibility (0.10 s -> 0.075 s warm
--    before the covering index; identical output).
--
-- Not changed: the PostgREST selects on terms_versions (1 row), clients,
-- review_retrievals, background_jobs and dead_letter_jobs, and
-- get_executive_summary, execute in 1-35 ms in the database
-- (pg_stat_statements mean 0.6-7 ms for the selects); their page-level latency
-- is not query cost.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Indexes
-- -----------------------------------------------------------------------------
-- a. Review queue: unverified flags that may be grounds for a dispute (262 of
--    54,491 assessments). Matches the queue filter in list_review_assessments
--    and get_list_statistics, which both plan it with the filter values known.
create index if not exists review_assessments_verification_queue_idx
  on public.review_assessments (organisation_id, assessed_at desc, id desc)
  where verification_status = 'unverified' and eligibility <> 'not_eligible';

-- b. Same keys as review_assessments_org_assessed_idx plus the eligibility the
--    dashboard counts, so its 30-day pass is index-only (about 500 index pages
--    instead of 2,543 heap pages). review_assessments_org_assessed_idx is now
--    redundant and can be dropped once this is live.
create index if not exists review_assessments_org_assessed_cover_idx
  on public.review_assessments (organisation_id, assessed_at desc, id desc)
  include (eligibility, verified_eligibility);

-- c. Current-review check and rating without the review_cache heap. Not
--    partial, so hash joins (statistics) can use it as well as the per-row
--    checks in list_review_assessments. Supersedes
--    review_cache_current_assessment_idx, which can be dropped once this is live.
create index if not exists review_cache_current_assessment_cover_idx
  on public.review_cache (current_assessment_id)
  include (retain_until, rating);

-- d. Activity statistics: newest events first, with the four columns they
--    count, index-only. Supersedes domain_events_org_seq_idx.
create index if not exists domain_events_org_seq_cover_idx
  on public.domain_events (organisation_id, seq desc)
  include (event_type, entity_type, actor_type, occurred_at);

-- e. Control centre outbox counts: only undispatched rows are indexed.
create index if not exists outbox_events_org_open_idx
  on public.outbox_events (organisation_id, status, created_at)
  where status in ('pending', 'failed');

-- -----------------------------------------------------------------------------
-- 2. List statistics: one pass for assessments, activity and audit
-- -----------------------------------------------------------------------------
-- Unchanged: signature, SECURITY DEFINER, search_path, permission checks,
-- filter validation and errors, the businesses, opportunities, email_messages
-- and conversations branches, and every returned key and value.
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
              and ($2 = 'all' or (a.verification_status = 'unverified' and a.eligibility <> 'not_eligible'))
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

revoke execute on function public.get_list_statistics(uuid, text, jsonb) from public;
grant execute on function public.get_list_statistics(uuid, text, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Dashboard trends: one pass over the window's assessments
-- -----------------------------------------------------------------------------
create or replace function public.get_dashboard_trends(p_organisation_id uuid, p_days int default 30)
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
  v_by_eligibility jsonb;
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
  -- One pass over the window's assessments (index-only through
  -- review_assessments_org_assessed_cover_idx), by day and effective
  -- eligibility. It feeds both the daily series and assessments_by_eligibility,
  -- which used to read every assessment in the window a second time.
  assessed as materialized (
    select (a.assessed_at at time zone v_tz)::date as day, coalesce(a.verified_eligibility, a.eligibility) as e, count(*) as n
    from public.review_assessments a where a.organisation_id = p_organisation_id and a.assessed_at >= v_from group by 1, 2
  ),
  assessments as (
    select x.day, sum(x.n)::bigint as n,
           coalesce(sum(x.n) filter (where x.e <> 'not_eligible'), 0)::bigint as flagged
    from assessed x group by x.day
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
  ) order by d.day), '[]'::jsonb),
  (select coalesce(jsonb_agg(jsonb_build_object('eligibility', x.e, 'count', x.n) order by x.n desc), '[]'::jsonb)
   from (select y.e, sum(y.n)::bigint as n from assessed y group by y.e) x)
  into v_series, v_by_eligibility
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
    'assessments_by_eligibility', v_by_eligibility
  );
end;
$$;

revoke execute on function public.get_dashboard_trends(uuid, int) from public;
grant execute on function public.get_dashboard_trends(uuid, int) to authenticated;
