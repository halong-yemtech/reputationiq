-- =============================================================================
-- Phase 8: quantitative analytics (specification §24–33, STATISTICAL_MODELS.md)
--
-- private.funnel_units: one row per unit and funnel metric, with its anchor,
--   outcome (s / f / p) and event time. The single source for:
--     * the Phase 3 stage estimates (statistics_outcome_counts now observes
--       every stage), the funnel, cohorts and durations (time-to-event);
--   experiments: deterministic assignment at the business level, wired into a
--     campaign's first email; results and guardrails per arm;
--   forecast runs: an inputs snapshot from measured data, simulated by the
--     forecast.run job (Monte Carlo in TypeScript), stored with seed and model;
--   executive summary, unit economics and profitability read models.
-- Synthetic data never enters a live organisation's analytics.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and settings
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('experiments.manage', 'analytics', 'Design, start, stop and conclude A/B experiments on approved templates.', false),
  ('forecasts.run', 'analytics', 'Run Monte Carlo forecasts (background jobs).', false);

insert into public.role_permissions (role_key, permission_key) values
  ('owner', 'experiments.manage'), ('owner', 'forecasts.run'),
  ('admin', 'experiments.manage'), ('admin', 'forecasts.run'),
  ('analyst', 'experiments.manage'), ('analyst', 'forecasts.run'),
  ('finance', 'forecasts.run');

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('analytics.horizons',
   'Days after the anchor event within which each funnel outcome counts, and after which a cohort is mature.',
   'object',
   '{"qualification": 30, "delivery": 3, "reply": 30, "positive_reply": 14, "agreement": 45, "case_submission": 60, "dispute_success": 120, "payment": 60, "end_to_end": 180}'),
  ('analytics.labour',
   'Labour assumptions for forecasts: minutes of staff time per review case and the loaded hourly rate in cents.',
   'object', '{"minutes_per_case": 45, "rate_cents_per_hour": 5000}'),
  ('analytics.forecast_max_iterations', 'Upper limit on Monte Carlo iterations per forecast run (100–50,000).', 'number', '20000'),
  ('experiments.guardrails',
   'Guardrail thresholds per arm: an experiment stops when an arm''s rate exceeds the threshold with posterior probability above "probability".',
   'object', '{"complaint": 0.003, "unsubscribe": 0.02, "bounce": 0.05, "probability": 0.95}');

-- Horizon for a metric, from settings, bounded.
create function private.analytics_horizon(p_organisation_id uuid, p_metric text)
returns int language sql stable security definer set search_path = '' as $$
  select least(730, greatest(1, coalesce(
    case when (private.get_setting(p_organisation_id, 'analytics.horizons') ->> p_metric) ~ '^[0-9]{1,4}$'
         then (private.get_setting(p_organisation_id, 'analytics.horizons') ->> p_metric)::int end,
    case p_metric when 'qualification' then 30 when 'delivery' then 3 when 'reply' then 30 when 'positive_reply' then 14
                  when 'agreement' then 45 when 'case_submission' then 60 when 'dispute_success' then 120
                  when 'payment' then 60 when 'end_to_end' then 180 else 30 end)));
$$;

create function private.positive_reply_categories()
returns text[] language sql immutable set search_path = '' as $$
  select array['interested', 'asking_for_price', 'requesting_information', 'ready_to_proceed', 'negotiating', 'counteroffer'];
$$;

create function private.funnel_metrics()
returns text[] language sql immutable set search_path = '' as $$
  select array['qualification', 'delivery', 'reply', 'positive_reply', 'agreement', 'case_submission', 'dispute_success',
               'payment', 'end_to_end'];
$$;

create function private.org_is_live(p_organisation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select o.execution_mode = 'live' from public.organisations o where o.id = p_organisation_id), false);
$$;

-- -----------------------------------------------------------------------------
-- 2. Funnel units (STATISTICAL_MODELS.md §3–4)
-- -----------------------------------------------------------------------------
-- Units per metric: qualification (opportunity), delivery (message), reply,
-- positive_reply, agreement and end_to_end (business), case_submission and
-- dispute_success (review case), payment (invoice). Outcome 's', 'f' or 'p'
-- (pending); null rows are not part of the metric's population.
create function private.funnel_units(p_organisation_id uuid)
returns table (metric text, unit_id uuid, business_id uuid, anchor_at timestamptz, outcome text, event_at timestamptz,
               industry_key text, state text, amount_cents bigint, paid_cents bigint, is_synthetic boolean)
language sql stable security definer set search_path = '' as $$
  with
  cfg as (
    select private.analytics_horizon(p_organisation_id, 'reply') as reply_days,
           private.analytics_horizon(p_organisation_id, 'agreement') as agreement_days,
           private.analytics_horizon(p_organisation_id, 'end_to_end') as e2e_days,
           coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id), 'Australia/Sydney') as tz
  ),
  delivered as (
    select m.business_id, min(coalesce(m.delivered_at, m.sent_at)) as first_delivery, bool_or(m.is_synthetic) as syn
    from public.email_messages m
    where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.business_id is not null
      and m.status in ('delivered', 'complained')
    group by m.business_id
  ),
  replies as (
    select i.business_id, min(i.received_at) as first_reply,
           min(i.received_at) filter (where i.category = any (private.positive_reply_categories())) as first_positive,
           bool_or(i.category is null) as unclassified, bool_or(i.is_synthetic) as syn
    from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched'
      and i.duplicate_of is null and not i.auto_submitted
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office', 'potential_security_threat')
    group by i.business_id
  ),
  accepted as (
    select a.business_id, min(a.accepted_at) as accepted_at
    from public.agreements a where a.organisation_id = p_organisation_id and a.accepted_at is not null
    group by a.business_id
  ),
  declined as (
    select n.business_id, max(n.state_entered_at) as declined_at
    from public.negotiations n where n.organisation_id = p_organisation_id
    group by n.business_id having bool_and(n.status = 'declined')
  ),
  paid as (
    select i.business_id, min(i.state_entered_at) as paid_at
    from public.invoices i where i.organisation_id = p_organisation_id and i.status = 'paid'
    group by i.business_id
  )
  select 'qualification', o.id, o.business_id, o.created_at,
         case when o.status = 'qualified' then 's'
              when o.status = 'disqualified' and o.disqualified_by is not null
                   and coalesce(o.disqualification_code, '') <> 'duplicate' then 'f'
              when o.status in ('identified', 'assessed') then 'p' end,
         case when o.status = 'qualified' then o.qualified_at when o.status = 'disqualified' then o.disqualified_at end,
         b.industry_key, b.state, null::bigint, null::bigint, o.is_synthetic
  from public.opportunities o join public.businesses b on b.id = o.business_id
  where o.organisation_id = p_organisation_id
  union all
  select 'delivery', m.id, m.business_id, m.sent_at,
         case when m.status in ('delivered', 'complained') then 's' when m.status = 'bounced' then 'f'
              when m.status = 'sent' then 'p' end,
         coalesce(m.delivered_at, m.bounced_at), b.industry_key, b.state, null, null, m.is_synthetic
  from public.email_messages m join public.businesses b on b.id = m.business_id
  where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null
  union all
  select 'reply', d.business_id, d.business_id, d.first_delivery,
         case when r.first_reply is not null and r.first_reply <= d.first_delivery + make_interval(days => cfg.reply_days) then 's'
              when now() > d.first_delivery + make_interval(days => cfg.reply_days) then 'f' else 'p' end,
         case when r.first_reply <= d.first_delivery + make_interval(days => cfg.reply_days) then r.first_reply end,
         b.industry_key, b.state, null, null, d.syn
  from delivered d cross join cfg join public.businesses b on b.id = d.business_id
  left join replies r on r.business_id = d.business_id
  union all
  select 'positive_reply', r.business_id, r.business_id, r.first_reply,
         case when r.first_positive is not null then 's' when not r.unclassified then 'f' else 'p' end,
         r.first_positive, b.industry_key, b.state, null, null, r.syn
  from replies r join public.businesses b on b.id = r.business_id
  union all
  select 'agreement', r.business_id, r.business_id, r.first_positive,
         case when a.accepted_at is not null and a.accepted_at <= r.first_positive + make_interval(days => cfg.agreement_days) then 's'
              when x.declined_at is not null or now() > r.first_positive + make_interval(days => cfg.agreement_days) then 'f'
              else 'p' end,
         coalesce(case when a.accepted_at <= r.first_positive + make_interval(days => cfg.agreement_days) then a.accepted_at end,
                  x.declined_at),
         b.industry_key, b.state, null, null, r.syn
  from replies r cross join cfg join public.businesses b on b.id = r.business_id
  left join accepted a on a.business_id = r.business_id
  left join declined x on x.business_id = r.business_id
  where r.first_positive is not null
  union all
  select 'case_submission', c.id, c.business_id, c.created_at,
         case when c.submitted_at is not null then 's' when c.status in ('closed_unsuccessful', 'not_eligible') then 'f' else 'p' end,
         coalesce(c.submitted_at, case when c.status in ('closed_unsuccessful', 'not_eligible') then c.state_entered_at end),
         b.industry_key, b.state, null, null, c.is_synthetic
  from public.review_cases c join public.businesses b on b.id = c.business_id
  where c.organisation_id = p_organisation_id
  union all
  select 'dispute_success', c.id, c.business_id, c.submitted_at,
         case when c.status in ('removal_verified', 'closed_successful') or c.outcome = 'removed' then 's'
              when c.status = 'closed_unsuccessful' then 'f' else 'p' end,
         case when c.status in ('removal_verified', 'closed_successful') or c.outcome = 'removed' then c.outcome_verified_at
              when c.status = 'closed_unsuccessful' then c.state_entered_at end,
         b.industry_key, b.state, null, null, c.is_synthetic
  from public.review_cases c join public.businesses b on b.id = c.business_id
  where c.organisation_id = p_organisation_id and c.submitted_at is not null
  union all
  select 'payment', i.id, i.business_id, (i.issue_date::timestamp) at time zone cfg.tz,
         case when i.status = 'paid' then 's' when i.status = 'written_off' then 'f' else 'p' end,
         case when i.status in ('paid', 'written_off') then i.state_entered_at end,
         b.industry_key, b.state, i.total_cents, i.paid_cents, i.is_synthetic
  from public.invoices i cross join cfg join public.businesses b on b.id = i.business_id
  where i.organisation_id = p_organisation_id and i.issue_date is not null and i.status not in ('draft', 'cancelled')
  union all
  select 'end_to_end', b.id, b.id, b.first_seen_at,
         case when p.paid_at is not null and p.paid_at <= b.first_seen_at + make_interval(days => cfg.e2e_days) then 's'
              when now() > b.first_seen_at + make_interval(days => cfg.e2e_days) then 'f' else 'p' end,
         case when p.paid_at <= b.first_seen_at + make_interval(days => cfg.e2e_days) then p.paid_at end,
         b.industry_key, b.state, null, null, b.is_synthetic
  from public.businesses b cross join cfg left join paid p on p.business_id = b.id
  where b.organisation_id = p_organisation_id and b.status <> 'merged';
$$;

-- -----------------------------------------------------------------------------
-- 3. Stage estimates now observe every stage (replaces the Phase 3 version)
-- -----------------------------------------------------------------------------
create or replace function public.statistics_outcome_counts(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_m public.scoring_model_versions%rowtype := private.active_scoring_model(v_job.organisation_id);
  -- Synthetic outcomes never feed a live organisation's estimates (STATISTICAL_MODELS.md §1.6).
  v_live boolean := private.org_is_live(v_job.organisation_id);
  v_stages jsonb;
  v_synthetic boolean;
begin
  if v_m.id is null then
    return jsonb_build_object('action', 'skip', 'reason', 'no_active_model');
  end if;

  with obs as (
    select 'suitable_prospect'::text as stage, f.industry_key, f.state, f.outcome, f.is_synthetic
    from private.funnel_units(v_job.organisation_id) f
    where f.metric = 'qualification' and not (v_live and f.is_synthetic)
    union all
    select case f.metric when 'delivery' then 'email_delivery' else f.metric end, f.industry_key, f.state, f.outcome, f.is_synthetic
    from private.funnel_units(v_job.organisation_id) f
    where f.metric in ('delivery', 'reply', 'positive_reply', 'agreement', 'dispute_success', 'payment')
      and not (v_live and f.is_synthetic)
    union all
    select 'flag_confirmation', b.industry_key, b.state,
           case when a.verification_status = 'unverified' then 'p'
                when a.verified_eligibility = 'potentially_eligible' then 's' else 'f' end,
           a.is_synthetic
    from public.review_assessments a join public.businesses b on b.id = a.business_id
    where a.organisation_id = v_job.organisation_id and a.eligibility = 'potentially_eligible'
      and not (v_live and a.is_synthetic)
  ),
  counted as (select * from obs where outcome is not null)
  select
    coalesce((select bool_or(c.is_synthetic) from counted c), false),
    (select jsonb_agg(jsonb_build_object(
       'stage', st.key,
       'has_data_source', true,
       'organisation', (select jsonb_build_object(
                          'successes', count(*) filter (where x.outcome = 's'),
                          'failures', count(*) filter (where x.outcome = 'f'),
                          'pending', count(*) filter (where x.outcome = 'p'))
                        from counted x where x.stage = st.key),
       'industries', (select coalesce(jsonb_agg(jsonb_build_object('key', g.k, 'successes', g.s, 'failures', g.f,
                                                                   'pending', g.p) order by g.k), '[]'::jsonb)
                      from (select x.industry_key as k, count(*) filter (where x.outcome = 's') as s,
                                   count(*) filter (where x.outcome = 'f') as f,
                                   count(*) filter (where x.outcome = 'p') as p
                            from counted x where x.stage = st.key and x.industry_key is not null
                            group by x.industry_key) g),
       'states', (select coalesce(jsonb_agg(jsonb_build_object('key', g.k, 'successes', g.s, 'failures', g.f,
                                                               'pending', g.p) order by g.k), '[]'::jsonb)
                  from (select x.state as k, count(*) filter (where x.outcome = 's') as s,
                               count(*) filter (where x.outcome = 'f') as f,
                               count(*) filter (where x.outcome = 'p') as p
                        from counted x where x.stage = st.key and x.state is not null
                        group by x.state) g)
     ) order by st.ord)
     from unnest(private.probability_stages()) with ordinality as st(key, ord))
  into v_synthetic, v_stages;

  return jsonb_build_object('action', 'compute', 'model_version_id', v_m.id, 'config', v_m.config,
                            'stages', v_stages, 'is_synthetic', v_synthetic);
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Funnel, cohorts and durations (user RPCs, analytics.read)
-- -----------------------------------------------------------------------------
create function public.get_funnel(p_organisation_id uuid, p_from date, p_to date, p_segment text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_segment not in ('none', 'industry', 'state') then
    raise exception 'Choose no segment, industry or state.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  -- Dates are calendar days in the organisation's time zone; the default is the 90 days to today.
  p_to := coalesce(p_to, (now() at time zone v_tz)::date);
  p_from := coalesce(p_from, p_to - 89);
  if p_to < p_from or p_to - p_from > 3660 then
    raise exception 'Choose a period of up to ten years.' using errcode = '22023';
  end if;
  with u as (
    select f.*, case p_segment when 'industry' then f.industry_key when 'state' then f.state end as seg
    from private.funnel_units(p_organisation_id) f
    where f.outcome is not null and not (v_live and f.is_synthetic)
      and f.anchor_at >= (p_from::timestamp) at time zone v_tz and f.anchor_at < ((p_to + 1)::timestamp) at time zone v_tz
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'as_of', now(), 'segment', p_segment,
    'is_synthetic', coalesce((select bool_or(u.is_synthetic) from u), false),
    'metrics', (
      select jsonb_agg(jsonb_build_object(
        'metric', m.key,
        'horizon_days', private.analytics_horizon(p_organisation_id, m.key),
        'successes', (select count(*) from u where u.metric = m.key and u.outcome = 's'),
        'failures', (select count(*) from u where u.metric = m.key and u.outcome = 'f'),
        'pending', (select count(*) from u where u.metric = m.key and u.outcome = 'p'),
        'amount_cents', (select coalesce(sum(u.amount_cents), 0) from u where u.metric = m.key),
        'paid_cents', (select coalesce(sum(u.paid_cents), 0) from u where u.metric = m.key),
        'segments', case when p_segment = 'none' then '[]'::jsonb else (
          select coalesce(jsonb_agg(jsonb_build_object('key', g.seg, 'successes', g.s, 'failures', g.f, 'pending', g.p)
                                    order by g.s + g.f + g.p desc), '[]'::jsonb)
          from (select u.seg, count(*) filter (where u.outcome = 's') as s, count(*) filter (where u.outcome = 'f') as f,
                       count(*) filter (where u.outcome = 'p') as p
                from u where u.metric = m.key and u.seg is not null group by u.seg) g) end
      ) order by m.ord)
      from unnest(private.funnel_metrics()) with ordinality as m(key, ord)
    )
  ) into v_result;
  return v_result;
end;
$$;

-- Monthly cohorts by anchor month: successes within the horizon, and maturity.
create function public.get_cohorts(p_organisation_id uuid, p_metric text, p_months int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_h int;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_metric is null or not (p_metric = any (private.funnel_metrics())) then
    raise exception 'Unknown metric.' using errcode = '22023';
  end if;
  if p_months is null or p_months not between 1 and 36 then
    raise exception 'Choose between 1 and 36 months.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  v_h := private.analytics_horizon(p_organisation_id, p_metric);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  with u as (
    select date_trunc('month', f.anchor_at at time zone v_tz)::date as cohort, f.*
    from private.funnel_units(p_organisation_id) f
    where f.metric = p_metric and f.outcome is not null and not (v_live and f.is_synthetic)
      and f.anchor_at >= (date_trunc('month', now() at time zone v_tz) - make_interval(months => p_months - 1)) at time zone v_tz
  )
  select jsonb_build_object(
    'metric', p_metric, 'horizon_days', v_h, 'as_of', now(),
    'is_synthetic', coalesce((select bool_or(u.is_synthetic) from u), false),
    'cohorts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'cohort', g.cohort, 'units', g.units, 'successes_within_horizon', g.sw, 'successes', g.s, 'failures', g.f,
        'pending', g.p,
        -- Mature when every unit has had the full horizon: the month has ended at least h days ago.
        'mature', ((g.cohort + interval '1 month')::timestamp at time zone v_tz) + make_interval(days => v_h) <= now()
      ) order by g.cohort)
      from (select u.cohort, count(*) as units,
                   count(*) filter (where u.outcome = 's' and u.event_at <= u.anchor_at + make_interval(days => v_h)) as sw,
                   count(*) filter (where u.outcome = 's') as s, count(*) filter (where u.outcome = 'f') as f,
                   count(*) filter (where u.outcome = 'p') as p
            from u group by u.cohort) g), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

-- Durations for time-to-event analysis (§7.1): [days, outcome or null when censored], newest 20,000 units.
create function public.get_durations(p_organisation_id uuid, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_rows jsonb;
  v_synthetic boolean;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_kind not in ('email_to_reply', 'reply_to_agreement', 'agreement_to_submission', 'submission_to_decision',
                    'verified_to_invoice', 'invoice_to_payment') then
    raise exception 'Unknown duration.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;

  with spans as (
    -- start, end (event or censoring time), outcome (null = censored)
    select d.first_delivery as started, coalesce(least(f.event_at, e.stopped_at), now()) as ended,
           case when f.event_at is not null and (e.stopped_at is null or f.event_at <= e.stopped_at) then 'reply'
                when e.stopped_at is not null then e.reason end as outcome, d.syn as is_synthetic
    from (select m.business_id, min(coalesce(m.delivered_at, m.sent_at)) as first_delivery, bool_or(m.is_synthetic) as syn
          from public.email_messages m
          where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.status in ('delivered', 'complained')
            and m.business_id is not null
          group by m.business_id) d
    left join lateral (select min(i.received_at) as event_at from public.inbound_emails i
                       where i.organisation_id = p_organisation_id and i.business_id = d.business_id
                         and i.match_status = 'matched' and i.duplicate_of is null and not i.auto_submitted
                         and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office', 'potential_security_threat')
                         and i.received_at >= d.first_delivery) f on true
    left join lateral (select min(ce.finished_at) as stopped_at,
                              (array_agg(case ce.stop_reason when 'unsubscribed' then 'unsubscribed' else 'complaint' end
                                         order by ce.finished_at))[1] as reason
                       from public.campaign_enrolments ce
                       where ce.business_id = d.business_id and ce.stop_reason in ('unsubscribed', 'complaint')
                         and ce.finished_at >= d.first_delivery) e on true
    where p_kind = 'email_to_reply'
    union all
    select f.anchor_at, coalesce(f.event_at, now()),
           case f.outcome when 's' then 'agreement' when 'f' then case when f.event_at is not null then 'declined' end end,
           f.is_synthetic
    from private.funnel_units(p_organisation_id) f
    where p_kind = 'reply_to_agreement' and f.metric = 'agreement'
    union all
    select c.created_at, coalesce(c.submitted_at, case when c.status in ('closed_unsuccessful', 'not_eligible') then c.state_entered_at end, now()),
           case when c.submitted_at is not null then 'submitted'
                when c.status in ('closed_unsuccessful', 'not_eligible') then 'closed' end,
           c.is_synthetic
    from public.review_cases c
    where p_kind = 'agreement_to_submission' and c.organisation_id = p_organisation_id
    union all
    select c.submitted_at,
           coalesce(c.official_decision_at, case when c.outcome_method = 'agreed_verification' then c.outcome_verified_at end, now()),
           case when c.official_decision_at is not null then 'decision_' || c.official_decision
                when c.outcome_method = 'agreed_verification' and c.outcome_verified_at is not null then 'decision_removed' end,
           c.is_synthetic
    from public.review_cases c
    where p_kind = 'submission_to_decision' and c.organisation_id = p_organisation_id and c.submitted_at is not null
    union all
    select o.verified_at, coalesce(inv.issued_at, now()), case when inv.issued_at is not null then 'invoiced' end, o.is_synthetic
    from public.case_outcomes o
    left join lateral (select min((i.issue_date::timestamp) at time zone v_tz) as issued_at
                       from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
                       where l.case_outcome_id = o.id and not l.released and i.issue_date is not null) inv on true
    where p_kind = 'verified_to_invoice' and o.organisation_id = p_organisation_id
    union all
    select (i.issue_date::timestamp) at time zone v_tz,
           case when i.status in ('paid', 'written_off', 'disputed', 'cancelled') then i.state_entered_at else now() end,
           case i.status when 'paid' then 'paid' when 'written_off' then 'written_off' end,
           i.is_synthetic
    from public.invoices i
    where p_kind = 'invoice_to_payment' and i.organisation_id = p_organisation_id and i.issue_date is not null
      and i.status <> 'draft'
  )
  select coalesce(jsonb_agg(jsonb_build_array(round((extract(epoch from (s.ended - s.started)) / 86400.0)::numeric, 3), s.outcome)), '[]'::jsonb),
         coalesce(bool_or(s.is_synthetic), false)
  into v_rows, v_synthetic
  from (select * from spans where started is not null and ended >= started and not (v_live and is_synthetic)
        order by started desc limit 20000) s;

  return jsonb_build_object('kind', p_kind, 'as_of', now(), 'rows', v_rows, 'is_synthetic', v_synthetic);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Executive summary, unit economics, profitability
-- -----------------------------------------------------------------------------
create function public.get_executive_summary(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_today timestamptz;
  v_month timestamptz;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  v_live := private.org_is_live(p_organisation_id);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_month := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  select jsonb_build_object(
    'as_of', now(),
    'is_live', v_live,
    'businesses_today', (select count(*) from public.businesses b where b.organisation_id = p_organisation_id
                           and b.first_seen_at >= v_today and not (v_live and b.is_synthetic)),
    'businesses_month', (select count(*) from public.businesses b where b.organisation_id = p_organisation_id
                           and b.first_seen_at >= v_month and not (v_live and b.is_synthetic)),
    'api_requests_today', (select count(*) from public.provider_requests r where r.organisation_id = p_organisation_id
                             and r.requested_at >= v_today),
    'api_cost_micros_month', (select coalesce(sum(c.amount_micros), 0) from public.cost_events c
                                where c.organisation_id = p_organisation_id and c.occurred_at >= v_month
                                  and c.category_key like '%\_api' and not (v_live and c.is_synthetic)),
    'qualified_opportunities', (select count(*) from public.opportunities o where o.organisation_id = p_organisation_id
                                  and o.status = 'qualified' and not (v_live and o.is_synthetic)),
    'emails_queued', (select count(*) from public.email_messages m where m.organisation_id = p_organisation_id
                        and m.status = 'queued' and not (v_live and m.is_synthetic)),
    'emails_sent_today', (select count(*) from public.email_messages m where m.organisation_id = p_organisation_id
                            and m.sent_at >= v_today and not (v_live and m.is_synthetic)),
    'emails_delivered_today', (select count(*) from public.email_messages m where m.organisation_id = p_organisation_id
                                 and m.delivered_at >= v_today and not (v_live and m.is_synthetic)),
    'replies_today', (select count(*) from public.inbound_emails i where i.organisation_id = p_organisation_id
                        and i.received_at >= v_today and i.match_status = 'matched' and not i.auto_submitted
                        and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office')
                        and not (v_live and i.is_synthetic)),
    'positive_replies_today', (select count(*) from public.inbound_emails i where i.organisation_id = p_organisation_id
                                 and i.received_at >= v_today and i.category = any (private.positive_reply_categories())
                                 and not (v_live and i.is_synthetic)),
    'active_negotiations', (select count(*) from public.negotiations n where n.organisation_id = p_organisation_id
                              and n.status not in ('accepted', 'declined') and not (v_live and n.is_synthetic)),
    'agreements_month', (select count(*) from public.agreements a where a.organisation_id = p_organisation_id
                           and a.accepted_at >= v_month and not (v_live and a.is_synthetic)),
    'active_cases', (select count(*) from public.review_cases c where c.organisation_id = p_organisation_id
                       and c.status not in ('closed_successful', 'closed_unsuccessful', 'not_eligible')
                       and not (v_live and c.is_synthetic)),
    'cases_awaiting_verification', (select count(*) from public.review_cases c where c.organisation_id = p_organisation_id
                                      and c.status = 'under_verification' and not (v_live and c.is_synthetic)),
    'cases_submitted_month', (select count(*) from public.review_cases c where c.organisation_id = p_organisation_id
                                and c.submitted_at >= v_month and not (v_live and c.is_synthetic)),
    'cases_verified_month', (select count(*) from public.review_cases c where c.organisation_id = p_organisation_id
                               and c.outcome_verified_at >= v_month and c.outcome = 'removed' and not (v_live and c.is_synthetic)),
    'cases_rejected_month', (select count(*) from public.review_cases c where c.organisation_id = p_organisation_id
                               and c.official_decision = 'rejected' and c.official_decision_at >= v_month
                               and not (v_live and c.is_synthetic)),
    'invoices_issued_month', (select count(*) from public.invoices i where i.organisation_id = p_organisation_id
                                and i.issue_date >= (v_month at time zone v_tz)::date and i.status not in ('draft', 'cancelled')
                                and not (v_live and i.is_synthetic)),
    'receivables_cents', (select coalesce(sum(i.total_cents - i.paid_cents), 0) from public.invoices i
                            where i.organisation_id = p_organisation_id
                              and i.status in ('issued', 'sent', 'partially_paid', 'overdue', 'disputed')
                              and not (v_live and i.is_synthetic)),
    'collected_cents_month', (select coalesce(sum(a.amount_cents), 0) from public.payment_allocations a
                                join public.invoices i on i.id = a.invoice_id
                                where i.organisation_id = p_organisation_id and a.created_at >= v_month
                                  and not (v_live and i.is_synthetic)),
    'invoiced_ex_gst_cents_month', (select coalesce(sum(i.subtotal_cents), 0) from public.invoices i
                                      where i.organisation_id = p_organisation_id
                                        and i.issue_date >= (v_month at time zone v_tz)::date
                                        and i.status not in ('draft', 'cancelled') and not (v_live and i.is_synthetic)),
    'costs_micros_month', (select coalesce(sum(c.amount_micros), 0) from public.cost_events c
                             where c.organisation_id = p_organisation_id and c.occurred_at >= v_month
                               and not (v_live and c.is_synthetic)),
    'expected_revenue_micros', (select coalesce(sum(o.expected_revenue_micros), 0) from public.opportunities o
                                  where o.organisation_id = p_organisation_id and o.status in ('assessed', 'qualified')
                                    and not (v_live and o.is_synthetic)),
    'jobs_succeeded_24h', (select count(*) from public.background_jobs j where j.organisation_id = p_organisation_id
                             and j.status = 'succeeded' and j.completed_at >= now() - interval '24 hours'),
    'jobs_failed_24h', (select count(*) from public.background_jobs j where j.organisation_id = p_organisation_id
                          and j.status = 'dead_lettered' and j.completed_at >= now() - interval '24 hours'),
    'open_exceptions', (select count(*) from public.exception_records e where e.organisation_id = p_organisation_id
                          and e.status in ('open', 'acknowledged'))
  ) into v_result;
  return v_result;
end;
$$;

-- Monthly revenue ex GST, collected cash ex GST, GST and costs (§27, FINANCIAL_LOGIC.md §8).
create function public.get_profitability(p_organisation_id uuid, p_months int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_start timestamptz;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_months is null or p_months not between 1 and 36 then
    raise exception 'Choose between 1 and 36 months.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_start := (date_trunc('month', now() at time zone v_tz) - make_interval(months => p_months - 1)) at time zone v_tz;
  with months as (
    select generate_series(date_trunc('month', v_start at time zone v_tz), date_trunc('month', now() at time zone v_tz),
                           interval '1 month')::date as m
  ),
  inv as (
    select date_trunc('month', i.issue_date)::date as m, sum(i.subtotal_cents) as ex_gst, sum(i.gst_cents) as gst
    from public.invoices i
    where i.organisation_id = p_organisation_id and i.issue_date >= (v_start at time zone v_tz)::date
      and i.status not in ('draft', 'cancelled') and not (v_live and i.is_synthetic)
    group by 1
  ),
  cash as (
    -- Collected cash ex GST: each allocation scaled by its invoice's subtotal / total.
    select date_trunc('month', a.created_at at time zone v_tz)::date as m, sum(a.amount_cents) as gross,
           sum(round(a.amount_cents::numeric * i.subtotal_cents / nullif(i.total_cents, 0)))::bigint as ex_gst
    from public.payment_allocations a join public.invoices i on i.id = a.invoice_id
    where i.organisation_id = p_organisation_id and a.created_at >= v_start and not (v_live and i.is_synthetic)
    group by 1
  ),
  costs as (
    select date_trunc('month', c.occurred_at at time zone v_tz)::date as m, sum(c.amount_micros) as micros,
           sum(c.amount_micros) filter (where c.category_key like '%\_api' or c.category_key = 'outbound_email') as acquisition_micros,
           sum(c.amount_micros) filter (where c.category_key like 'ai\_%') as ai_micros,
           sum(c.amount_micros) filter (where c.category_key like 'human\_%' or c.category_key = 'customer_support') as labour_micros
    from public.cost_events c
    where c.organisation_id = p_organisation_id and c.occurred_at >= v_start and not (v_live and c.is_synthetic)
    group by 1
  )
  select jsonb_build_object('as_of', now(), 'months', coalesce(jsonb_agg(jsonb_build_object(
      'month', months.m,
      'invoiced_ex_gst_cents', coalesce(inv.ex_gst, 0), 'gst_cents', coalesce(inv.gst, 0),
      'collected_cents', coalesce(cash.gross, 0), 'collected_ex_gst_cents', coalesce(cash.ex_gst, 0),
      'costs_micros', coalesce(costs.micros, 0), 'acquisition_micros', coalesce(costs.acquisition_micros, 0),
      'ai_micros', coalesce(costs.ai_micros, 0), 'labour_micros', coalesce(costs.labour_micros, 0)
    ) order by months.m), '[]'::jsonb))
  into v_result
  from months left join inv on inv.m = months.m left join cash on cash.m = months.m left join costs on costs.m = months.m;
  return v_result;
end;
$$;

-- Counts at each stage and costs by group over a window (period-based unit economics, §6.3).
create function public.get_unit_economics(p_organisation_id uuid, p_days int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_since timestamptz;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_days is null or p_days not between 7 and 730 then
    raise exception 'Choose a window between 7 and 730 days.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  v_since := now() - make_interval(days => p_days);
  with f as (
    select * from private.funnel_units(p_organisation_id) f where not (v_live and f.is_synthetic)
  )
  select jsonb_build_object(
    'days', p_days, 'as_of', now(),
    'counts', jsonb_build_object(
      'discovered', (select count(*) from public.businesses b where b.organisation_id = p_organisation_id
                       and b.first_seen_at >= v_since and b.status <> 'merged' and not (v_live and b.is_synthetic)),
      'qualified', (select count(*) from f where f.metric = 'qualification' and f.outcome = 's' and f.event_at >= v_since),
      'delivered_emails', (select count(*) from f where f.metric = 'delivery' and f.outcome = 's' and f.event_at >= v_since),
      'replies', (select count(*) from f where f.metric = 'positive_reply' and f.anchor_at >= v_since),
      'positive_replies', (select count(*) from f where f.metric = 'positive_reply' and f.outcome = 's' and f.event_at >= v_since),
      'agreements', (select count(*) from f where f.metric = 'agreement' and f.outcome = 's' and f.event_at >= v_since),
      'submitted_cases', (select count(*) from f where f.metric = 'dispute_success' and f.anchor_at >= v_since),
      'verified_cases', (select count(*) from f where f.metric = 'dispute_success' and f.outcome = 's' and f.event_at >= v_since),
      'paying_customers', (select count(distinct f.business_id) from f where f.metric = 'payment' and f.outcome = 's'
                             and f.event_at >= v_since)
    ),
    'costs_micros', (select coalesce(jsonb_object_agg(g.k, g.micros), '{}'::jsonb) from (
      select case when c.category_key in ('discovery_api', 'business_details_api', 'contact_data_api', 'review_retrieval_api')
                    then 'acquisition_data'
                  when c.category_key = 'outbound_email' then 'email'
                  when c.category_key like 'ai\_%' then 'ai'
                  when c.category_key in ('review_monitoring_api', 'human_assessment', 'human_reporting') then 'service_delivery'
                  when c.category_key = 'payment_processing' then 'collection'
                  else 'other' end as k, sum(c.amount_micros) as micros
      from public.cost_events c
      where c.organisation_id = p_organisation_id and c.occurred_at >= v_since and not (v_live and c.is_synthetic)
      group by 1) g),
    'invoiced_ex_gst_cents', (select coalesce(sum(i.subtotal_cents), 0) from public.invoices i
                                where i.organisation_id = p_organisation_id and i.issue_date >= v_since::date
                                  and i.status not in ('draft', 'cancelled') and not (v_live and i.is_synthetic)),
    'collected_ex_gst_cents', (select coalesce(sum(round(a.amount_cents::numeric * i.subtotal_cents / nullif(i.total_cents, 0))), 0)::bigint
                                 from public.payment_allocations a join public.invoices i on i.id = a.invoice_id
                                 where i.organisation_id = p_organisation_id and a.created_at >= v_since
                                   and not (v_live and i.is_synthetic)),
    'is_synthetic', coalesce((select bool_or(f.is_synthetic) from f), false)
  ) into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Experiments (STATISTICAL_MODELS.md §8)
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'experiment',
  'A pre-registered A/B experiment. Registration locks when it starts; it completes only after the planned sample size and duration.',
  array['draft'],
  array['completed', 'stopped', 'cancelled'],
  array[['draft', 'running'], ['draft', 'cancelled'], ['running', 'completed'], ['running', 'stopped']]
);

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 120),
  -- Units are in at most one active experiment per layer.
  layer text not null default 'outreach_copy' check (layer in ('outreach_copy')),
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  hypothesis text not null check (char_length(hypothesis) between 10 and 2000),
  primary_metric text not null check (primary_metric in ('reply', 'positive_reply', 'agreement')),
  secondary_metrics text[] not null default '{}'::text[]
    check (secondary_metrics <@ array['reply', 'positive_reply', 'agreement']::text[]),
  baseline_rate numeric(6, 5) not null check (baseline_rate > 0 and baseline_rate < 1),
  minimum_detectable_effect numeric(6, 5) not null check (minimum_detectable_effect > 0),
  alpha numeric(4, 3) not null default 0.05 check (alpha in (0.01, 0.05, 0.1)),
  power numeric(3, 2) not null default 0.8 check (power in (0.8, 0.9)),
  sample_size_per_arm int not null check (sample_size_per_arm between 1 and 10000000),
  min_duration_days int not null default 7 check (min_duration_days between 7 and 180),
  -- [{key, label, weight, template_version_id}], the first arm is the control.
  arms jsonb not null check (jsonb_typeof(arms) = 'array' and jsonb_array_length(arms) between 2 and 4),
  status text not null default 'draft',
  status_reason text check (status_reason is null or char_length(status_reason) <= 1000),
  started_at timestamptz,
  ended_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  started_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (baseline_rate + minimum_detectable_effect < 1)
);

create unique index experiments_one_running_per_campaign_idx on public.experiments (campaign_id) where status = 'running';
create index experiments_org_idx on public.experiments (organisation_id, created_at desc);

create trigger experiments_state_machine before insert or update of status on public.experiments
  for each row execute function private.enforce_state_machine('experiment');
create trigger experiments_set_updated_at before update on public.experiments
  for each row execute function private.set_updated_at();

-- Registration is locked once the experiment leaves draft.
create function private.protect_experiment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (to_jsonb(new) - array['status', 'status_reason', 'started_at', 'ended_at', 'started_by',
                                                       'state_entered_at', 'updated_at'])
     is distinct from (to_jsonb(old) - array['status', 'status_reason', 'started_at', 'ended_at', 'started_by',
                                              'state_entered_at', 'updated_at']) then
    raise exception 'A started experiment''s registration cannot change.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger experiments_protect before update on public.experiments
  for each row execute function private.protect_experiment();

create table public.experiment_assignments (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  experiment_id uuid not null references public.experiments (id) on delete cascade,
  layer text not null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  arm_key text not null check (arm_key ~ '^[A-D]$'),
  hash_value numeric(20, 18) not null check (hash_value >= 0 and hash_value < 1),
  active boolean not null default true,
  assigned_at timestamptz not null default now(),
  exposed_at timestamptz,
  is_synthetic boolean not null default false,
  unique (experiment_id, business_id)
);
create unique index experiment_assignments_layer_idx on public.experiment_assignments (organisation_id, layer, business_id) where active;
create index experiment_assignments_experiment_idx on public.experiment_assignments (experiment_id, arm_key);

-- Per-arm sample size for two proportions (§8.3) with the allowed α and power.
create function private.experiment_sample_size(p_baseline numeric, p_mde numeric, p_alpha numeric, p_power numeric)
returns int language sql immutable set search_path = '' as $$
  select ceil((
    (case p_alpha when 0.01 then 2.5758293035489 when 0.05 then 1.9599639845401 else 1.6448536269515 end)
      * sqrt(2 * ((2 * p_baseline + p_mde) / 2) * (1 - (2 * p_baseline + p_mde) / 2))
    + (case p_power when 0.9 then 1.2815515655446 else 0.8416212335729 end)
      * sqrt(p_baseline * (1 - p_baseline) + (p_baseline + p_mde) * (1 - p_baseline - p_mde))
  ) ^ 2 / (p_mde ^ 2) - 1e-9)::int;
$$;

-- Deterministic arm (§8.1): first 52 bits of SHA-256(experiment ‖ ":" ‖ unit) / 2^52 against cumulative weights.
create function private.experiment_arm_for(p_experiment_id uuid, p_business_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_e public.experiments%rowtype;
  v_arm text;
  v_u numeric;
  v_total numeric;
  v_cum numeric := 0;
  v_a jsonb;
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id;
  if not found or v_e.status <> 'running' then
    return null;
  end if;
  select a.arm_key into v_arm from public.experiment_assignments a where a.experiment_id = v_e.id and a.business_id = p_business_id;
  if found then
    return v_arm;
  end if;
  -- Already in another active experiment of this layer: not part of this one (no conflicting variants).
  if exists (select 1 from public.experiment_assignments a where a.organisation_id = v_e.organisation_id and a.layer = v_e.layer
             and a.business_id = p_business_id and a.active) then
    return null;
  end if;
  v_u := (('x' || left(encode(sha256(convert_to(v_e.id::text || ':' || p_business_id::text, 'UTF8')), 'hex'), 13))::bit(52)::bigint)::numeric
         / 4503599627370496;
  select sum((x ->> 'weight')::numeric) into v_total from jsonb_array_elements(v_e.arms) x;
  for v_a in select x from jsonb_array_elements(v_e.arms) x loop
    v_cum := v_cum + (v_a ->> 'weight')::numeric / v_total;
    if v_u < v_cum then
      v_arm := v_a ->> 'key';
      exit;
    end if;
  end loop;
  v_arm := coalesce(v_arm, v_e.arms -> -1 ->> 'key');
  insert into public.experiment_assignments (organisation_id, experiment_id, layer, business_id, arm_key, hash_value, is_synthetic)
  values (v_e.organisation_id, v_e.id, v_e.layer, p_business_id, v_arm, v_u,
          coalesce((select b.is_synthetic from public.businesses b where b.id = p_business_id), false))
  on conflict do nothing;
  return v_arm;
end;
$$;

-- A running experiment chooses the template of the campaign's first email for each business.
create function private.apply_experiment_variant()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_e public.experiments%rowtype;
  v_arm text;
  v_tv uuid;
begin
  if new.kind <> 'campaign' or new.step_number is distinct from 1 or new.business_id is null or new.campaign_id is null then
    return new;
  end if;
  select * into v_e from public.experiments e where e.campaign_id = new.campaign_id and e.status = 'running';
  if not found then
    return new;
  end if;
  v_arm := private.experiment_arm_for(v_e.id, new.business_id);
  if v_arm is null then
    return new;
  end if;
  select (x ->> 'template_version_id')::uuid into v_tv from jsonb_array_elements(v_e.arms) x where x ->> 'key' = v_arm;
  if v_tv is not null then
    new.template_version_id := v_tv;
  end if;
  return new;
end;
$$;
create trigger email_messages_experiment_variant before insert on public.email_messages
  for each row execute function private.apply_experiment_variant();

-- Exposure is logged when the variant is actually sent.
create function private.log_experiment_exposure()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'campaign' and new.step_number = 1 and new.status = 'sent' and old.status is distinct from 'sent' then
    update public.experiment_assignments a set exposed_at = coalesce(a.exposed_at, now())
    where a.business_id = new.business_id
      and a.experiment_id in (select e.id from public.experiments e where e.campaign_id = new.campaign_id);
  end if;
  return new;
end;
$$;
create trigger email_messages_experiment_exposure after update of status on public.email_messages
  for each row execute function private.log_experiment_exposure();

insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('experiment.status_changed', 1, 'experiment', 'An experiment started, completed, was stopped (by staff or a guardrail) or cancelled.', true),
  ('forecast.requested', 1, 'forecast_run', 'A Monte Carlo forecast was requested.', false),
  ('forecast.completed', 1, 'forecast_run', 'A Monte Carlo forecast finished or failed.', true);

create function private.set_experiment_status(p_experiment_id uuid, p_status text, p_reason text, p_actor_type text, p_actor_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_e public.experiments%rowtype;
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id for update;
  update public.experiments set status = p_status, status_reason = p_reason,
    started_at = case when p_status = 'running' then now() else started_at end,
    started_by = case when p_status = 'running' and p_actor_type = 'user' then p_actor_id::uuid else started_by end,
    ended_at = case when p_status in ('completed', 'stopped', 'cancelled') then now() else ended_at end
  where id = v_e.id;
  if p_status in ('completed', 'stopped', 'cancelled') then
    update public.experiment_assignments set active = false where experiment_id = v_e.id and active;
  end if;
  perform private.publish_event(v_e.organisation_id, 'experiment.status_changed', 'experiment', v_e.id,
    jsonb_build_object('from', v_e.status, 'to', p_status), 'experiment.status_changed:' || v_e.id::text || ':' || p_status,
    p_actor_type, p_actor_id, 'analytics', null, null, null, null, v_e.is_synthetic);
end;
$$;

-- Counts per arm since assignment (intention to treat): primary, secondary and guardrail metrics.
create function private.experiment_arm_counts(p_experiment_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with e as (select * from public.experiments where id = p_experiment_id),
  a as (
    select x.arm_key, x.business_id, x.assigned_at, x.exposed_at,
      exists (select 1 from public.inbound_emails i where i.business_id = x.business_id and i.received_at >= x.assigned_at
              and i.match_status = 'matched' and i.duplicate_of is null and not i.auto_submitted
              and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office', 'potential_security_threat')) as reply,
      exists (select 1 from public.inbound_emails i where i.business_id = x.business_id and i.received_at >= x.assigned_at
              and i.category = any (private.positive_reply_categories())) as positive_reply,
      exists (select 1 from public.agreements g where g.business_id = x.business_id and g.accepted_at >= x.assigned_at) as agreement,
      exists (select 1 from public.campaign_enrolments ce, e where ce.campaign_id = e.campaign_id and ce.business_id = x.business_id
              and ce.stop_reason = 'unsubscribed') as unsubscribe,
      exists (select 1 from public.email_messages m, e where m.campaign_id = e.campaign_id and m.business_id = x.business_id
              and m.status = 'complained') as complaint,
      exists (select 1 from public.email_messages m, e where m.campaign_id = e.campaign_id and m.business_id = x.business_id
              and m.status = 'bounced') as bounce
    from public.experiment_assignments x where x.experiment_id = p_experiment_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'key', arm ->> 'key', 'label', arm ->> 'label', 'weight', (arm ->> 'weight')::numeric,
      'template_version_id', arm ->> 'template_version_id',
      'assigned', (select count(*) from a where a.arm_key = arm ->> 'key'),
      'exposed', (select count(*) from a where a.arm_key = arm ->> 'key' and a.exposed_at is not null),
      'reply', (select count(*) from a where a.arm_key = arm ->> 'key' and a.reply),
      'positive_reply', (select count(*) from a where a.arm_key = arm ->> 'key' and a.positive_reply),
      'agreement', (select count(*) from a where a.arm_key = arm ->> 'key' and a.agreement),
      'unsubscribe', (select count(*) from a where a.arm_key = arm ->> 'key' and a.unsubscribe),
      'complaint', (select count(*) from a where a.arm_key = arm ->> 'key' and a.complaint),
      'bounce', (select count(*) from a where a.arm_key = arm ->> 'key' and a.bounce)
    ) order by ord), '[]'::jsonb)
  from e, jsonb_array_elements(e.arms) with ordinality as t(arm, ord);
$$;

create function public.create_experiment(p_organisation_id uuid, p_details jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'experiments.manage');
  v_c public.email_campaigns%rowtype;
  v_control uuid;
  v_arm jsonb;
  v_keys text[] := '{}';
  v_tv public.email_template_versions%rowtype;
  v_baseline numeric;
  v_mde numeric;
  v_alpha numeric := coalesce((p_details ->> 'alpha')::numeric, 0.05);
  v_power numeric := coalesce((p_details ->> 'power')::numeric, 0.8);
  v_id uuid;
begin
  if p_details is null or jsonb_typeof(p_details) <> 'object' then
    raise exception 'Experiment details are missing.' using errcode = '22023';
  end if;
  select * into v_c from public.email_campaigns c
  where c.id = (p_details ->> 'campaign_id')::uuid and c.organisation_id = p_organisation_id;
  if not found then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if v_c.status in ('completed', 'cancelled') then
    raise exception 'Choose a campaign that is still sending or yet to start.' using errcode = '23514';
  end if;
  select s.template_version_id into v_control from public.email_sequence_steps s where s.campaign_id = v_c.id and s.step_number = 1;
  if jsonb_typeof(p_details -> 'arms') <> 'array' or jsonb_array_length(p_details -> 'arms') not between 2 and 4 then
    raise exception 'An experiment has two to four arms.' using errcode = '22023';
  end if;
  for v_arm in select x from jsonb_array_elements(p_details -> 'arms') x loop
    if coalesce(v_arm ->> 'key', '') !~ '^[A-D]$' or (v_arm ->> 'key') = any (v_keys) then
      raise exception 'Arms are labelled A to D, each once.' using errcode = '22023';
    end if;
    v_keys := v_keys || (v_arm ->> 'key');
    if coalesce((v_arm ->> 'weight')::numeric, 0) <= 0 then
      raise exception 'Every arm needs a positive allocation weight.' using errcode = '22023';
    end if;
    select v.* into v_tv from public.email_template_versions v join public.email_templates t on t.id = v.template_id
    where v.id = (v_arm ->> 'template_version_id')::uuid and t.organisation_id = p_organisation_id;
    if not found or v_tv.status <> 'approved' then
      raise exception 'Only approved template versions can be tested.' using errcode = '23514';
    end if;
  end loop;
  if (p_details -> 'arms' -> 0 ->> 'template_version_id')::uuid is distinct from v_control then
    raise exception 'The first arm is the control: the campaign''s current first email.' using errcode = '22023';
  end if;
  v_baseline := (p_details ->> 'baseline_rate')::numeric;
  v_mde := (p_details ->> 'minimum_detectable_effect')::numeric;
  if v_baseline is null or v_baseline <= 0 or v_baseline >= 1 or v_mde is null or v_mde <= 0 or v_baseline + v_mde >= 1 then
    raise exception 'The baseline rate and the minimum detectable effect must describe two rates between 0 and 1.' using errcode = '22023';
  end if;
  if v_alpha not in (0.01, 0.05, 0.1) or v_power not in (0.8, 0.9) then
    raise exception 'Choose α of 0.01, 0.05 or 0.10 and power of 0.8 or 0.9.' using errcode = '22023';
  end if;
  insert into public.experiments (organisation_id, name, campaign_id, hypothesis, primary_metric, secondary_metrics, baseline_rate,
    minimum_detectable_effect, alpha, power, sample_size_per_arm, min_duration_days, arms, created_by, is_synthetic)
  values (p_organisation_id, btrim(p_details ->> 'name'), v_c.id, btrim(p_details ->> 'hypothesis'), p_details ->> 'primary_metric',
    coalesce(array(select jsonb_array_elements_text(p_details -> 'secondary_metrics')), '{}'::text[]), v_baseline, v_mde,
    v_alpha, v_power, private.experiment_sample_size(v_baseline, v_mde, v_alpha, v_power),
    coalesce((p_details ->> 'min_duration_days')::int, 7),
    (select jsonb_agg(jsonb_build_object('key', x ->> 'key', 'label', left(coalesce(x ->> 'label', ''), 80),
                                         'weight', (x ->> 'weight')::numeric, 'template_version_id', x ->> 'template_version_id'))
     from jsonb_array_elements(p_details -> 'arms') x),
    v_user, v_c.is_synthetic)
  returning id into v_id;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'experiment.created', 'experiment', v_id::text, null, null,
                              p_details, null, 'analytics');
  return v_id;
end;
$$;

create function public.update_experiment_status(p_experiment_id uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_e public.experiments%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id for update;
  if not found then
    raise exception 'Experiment not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'experiments.manage');
  if p_action = 'start' then
    if v_e.status <> 'draft' then
      raise exception 'Only a draft experiment can start.' using errcode = '23514';
    end if;
    if exists (select 1 from public.experiments e where e.campaign_id = v_e.campaign_id and e.status = 'running') then
      raise exception 'This campaign already has a running experiment.' using errcode = '23514';
    end if;
    perform private.set_experiment_status(v_e.id, 'running', v_reason, 'user', v_user::text);
  elsif p_action = 'complete' then
    if v_e.status <> 'running' then
      raise exception 'Only a running experiment can complete.' using errcode = '23514';
    end if;
    -- No premature winners (§8.5): the planned sample in every arm and the minimum duration.
    if now() < v_e.started_at + make_interval(days => v_e.min_duration_days)
       or exists (select 1 from jsonb_array_elements(v_e.arms) x
                  where (select count(*) from public.experiment_assignments a
                         where a.experiment_id = v_e.id and a.arm_key = x ->> 'key') < v_e.sample_size_per_arm) then
      raise exception 'The planned sample size and minimum duration are not reached yet. Stop the experiment instead if it must end.'
        using errcode = '23514';
    end if;
    perform private.set_experiment_status(v_e.id, 'completed', v_reason, 'user', v_user::text);
  elsif p_action in ('stop', 'cancel') then
    if coalesce(char_length(v_reason), 0) < 5 then
      raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
    end if;
    if (p_action = 'stop' and v_e.status <> 'running') or (p_action = 'cancel' and v_e.status <> 'draft') then
      raise exception 'A running experiment is stopped; a draft is cancelled.' using errcode = '23514';
    end if;
    perform private.set_experiment_status(v_e.id, case p_action when 'stop' then 'stopped' else 'cancelled' end, v_reason,
                                          'user', v_user::text);
  else
    raise exception 'Unknown experiment action.' using errcode = '22023';
  end if;
  perform private.write_audit(v_e.organisation_id, 'user', v_user::text, 'experiment.' || p_action, 'experiment', v_e.id::text,
                              v_reason, jsonb_build_object('status', v_e.status), null, null, 'analytics');
end;
$$;

create function public.get_experiment_results(p_experiment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_e public.experiments%rowtype;
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id;
  if not found then
    raise exception 'Experiment not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_e.organisation_id, 'analytics.read');
  return jsonb_build_object(
    'experiment', to_jsonb(v_e) - 'organisation_id',
    'campaign_name', (select c.name from public.email_campaigns c where c.id = v_e.campaign_id),
    'arms', private.experiment_arm_counts(v_e.id),
    -- Repeated-testing context (§8.6): experiments on the same layer and primary metric.
    'prior_tests_same_metric', (select count(*) from public.experiments e where e.organisation_id = v_e.organisation_id
                                  and e.layer = v_e.layer and e.primary_metric = v_e.primary_metric and e.id <> v_e.id
                                  and e.status in ('running', 'completed', 'stopped')),
    'guardrails', private.get_setting(v_e.organisation_id, 'experiments.guardrails'),
    'as_of', now()
  );
end;
$$;

-- Guardrail job: counts for a running experiment, and stopping it on harm.
create function public.experiment_guardrail_counts(p_experiment_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_e public.experiments%rowtype;
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id and e.organisation_id = v_job.organisation_id;
  if not found or v_e.status <> 'running' then
    return jsonb_build_object('action', 'skip');
  end if;
  return jsonb_build_object('action', 'check', 'arms', private.experiment_arm_counts(v_e.id),
                            'guardrails', private.get_setting(v_e.organisation_id, 'experiments.guardrails'));
end;
$$;

create function public.experiment_guardrail_stop(p_experiment_id uuid, p_job_id uuid, p_lease_token uuid, p_arm text,
                                                 p_metric text, p_probability numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_e public.experiments%rowtype;
  v_reason text;
begin
  select * into v_e from public.experiments e where e.id = p_experiment_id and e.organisation_id = v_job.organisation_id for update;
  if not found or v_e.status <> 'running' then
    return;
  end if;
  if p_metric not in ('complaint', 'unsubscribe', 'bounce') or p_probability is null or p_probability < 0 or p_probability > 1 then
    raise exception 'Invalid guardrail result.' using errcode = '22023';
  end if;
  v_reason := format('Guardrail: arm %s %s rate above the threshold with probability %s.', p_arm, p_metric, round(p_probability, 3));
  perform private.set_experiment_status(v_e.id, 'stopped', v_reason, 'automation', 'experiments.check_guardrails');
  perform private.raise_exception_record(v_e.organisation_id, 'analytics.guardrail_breached', 'warning',
    'Experiment stopped: ' || v_e.name, v_reason || ' Review the variant before testing it again.',
    jsonb_build_object('experiment_id', v_e.id, 'arm', p_arm, 'metric', p_metric), 'experiment', v_e.id,
    'guardrail:' || v_e.id::text, null);
end;
$$;

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('experiments.check_guardrails', 'Stops an experiment when an arm''s complaint, unsubscribe or bounce rate is harmful.',
   'business', 'jobs_default', 5, 30, 1800, 60, '{all_automation}', null),
  ('forecast.run', 'Runs a Monte Carlo forecast from its stored inputs snapshot and seed.',
   'business', 'jobs_default', 3, 30, 600, 120, '{all_automation}', null);

-- -----------------------------------------------------------------------------
-- 7. Forecast runs (STATISTICAL_MODELS.md §9)
-- -----------------------------------------------------------------------------
create table public.forecast_runs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 120),
  scenario text not null check (scenario in ('baseline', 'conservative', 'optimistic')),
  iterations int not null check (iterations between 100 and 50000),
  -- Below 2^53 so it travels through JSON exactly.
  seed bigint not null check (seed >= 0 and seed < 9007199254740992),
  inputs jsonb not null check (jsonb_typeof(inputs) = 'object'),
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed')),
  results jsonb check (results is null or jsonb_typeof(results) = 'object'),
  error text check (error is null or char_length(error) <= 1000),
  model_version text not null default 'mc-1',
  requested_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  check ((status = 'completed') = (results is not null))
);
create index forecast_runs_org_idx on public.forecast_runs (organisation_id, created_at desc);

-- Inputs snapshot from measured data; anything assumed is listed in "assumptions".
create function private.forecast_inputs(p_organisation_id uuid, p_discovered int, p_scenario text, p_target_cents bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean := private.org_is_live(p_organisation_id);
  v_m public.scoring_model_versions%rowtype := private.active_scoring_model(p_organisation_id);
  v_rates jsonb := '{}'::jsonb;
  v_assume text[] := '{}';
  v_stage record;
  v_est record;
  v_s bigint;
  v_f bigint;
  v_msgs numeric;
  v_cases jsonb;
  v_prices jsonb;
  v_since timestamptz := now() - interval '90 days';
  v_costs jsonb;
  v_labour jsonb := private.get_setting(p_organisation_id, 'analytics.labour');
  v_n bigint;
begin
  for v_stage in select * from (values ('qualification', 'suitable_prospect'), ('delivery', 'email_delivery'), ('reply', 'reply'),
                                       ('positive_reply', 'positive_reply'), ('agreement', 'agreement'),
                                       ('case_success', 'dispute_success'), ('payment', 'payment')) t(k, stage) loop
    select e.posterior_alpha, e.posterior_beta, e.successes + e.failures as n, e.data_status into v_est
    from public.probability_estimates e
    where e.organisation_id = p_organisation_id and e.model_version_id = v_m.id and e.stage = v_stage.stage
      and e.segment_type = 'organisation';
    if v_est is null or v_est.posterior_alpha is null then
      v_rates := v_rates || jsonb_build_object(v_stage.k, jsonb_build_object('alpha', 1, 'beta', 1, 'n', 0));
      v_assume := v_assume || format('%s: no estimate yet, uniform prior', v_stage.k);
    else
      v_rates := v_rates || jsonb_build_object(v_stage.k, jsonb_build_object('alpha', v_est.posterior_alpha,
                                                                           'beta', v_est.posterior_beta, 'n', v_est.n));
      if v_est.n = 0 then
        v_assume := v_assume || format('%s: configured prior only (no outcomes yet)', v_stage.k);
      end if;
    end if;
  end loop;

  -- Contactable: qualified opportunities with an email contact.
  select count(*) filter (where exists (select 1 from public.business_contacts c where c.business_id = o.business_id and c.kind = 'email')),
         count(*) filter (where not exists (select 1 from public.business_contacts c where c.business_id = o.business_id and c.kind = 'email'))
  into v_s, v_f
  from public.opportunities o
  where o.organisation_id = p_organisation_id and o.status = 'qualified' and not (v_live and o.is_synthetic);
  v_rates := v_rates || jsonb_build_object('contactable', jsonb_build_object('alpha', 1 + v_s, 'beta', 1 + v_f, 'n', v_s + v_f));
  if v_s + v_f = 0 then
    v_assume := v_assume || 'contactable: no qualified opportunities yet, uniform prior'::text;
  end if;

  select avg(cnt) into v_msgs from (select count(*) as cnt from public.email_messages m
                                    where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null
                                      and not (v_live and m.is_synthetic) group by m.enrolment_id) x;
  if v_msgs is null then
    v_assume := v_assume || 'messages per prospect: no campaign emails yet, assumed 1'::text;
  end if;

  select jsonb_agg(cnt) into v_cases from (
    select count(c.id)::int as cnt from public.agreements a join public.review_cases c on c.agreement_id = a.id
    where a.organisation_id = p_organisation_id and a.accepted_at is not null and not (v_live and a.is_synthetic)
    group by a.id order by max(a.accepted_at) desc limit 2000) x;
  if v_cases is null then
    v_cases := '[1]'::jsonb;
    v_assume := v_assume || 'cases per agreement: no accepted agreements yet, assumed 1'::text;
  end if;

  select jsonb_agg(price) into v_prices from (
    select i.unit_price_cents as price from public.agreement_items i join public.agreements a on a.id = i.agreement_id
    where a.organisation_id = p_organisation_id and a.accepted_at is not null and not (v_live and a.is_synthetic)
    order by a.accepted_at desc limit 2000) x;
  if v_prices is null then
    v_prices := '[25000]'::jsonb;
    v_assume := v_assume || 'unit price: no accepted agreements yet, assumed A$250 ex GST'::text;
  end if;

  -- Unit costs over the last 90 days (AUD micros per unit).
  with c as (
    select c.category_key, sum(c.amount_micros) as micros from public.cost_events c
    where c.organisation_id = p_organisation_id and c.occurred_at >= v_since and not (v_live and c.is_synthetic)
    group by c.category_key
  )
  select jsonb_build_object(
    'discovery_per_business', coalesce((select sum(micros) from c where category_key in ('discovery_api', 'business_details_api',
                                         'contact_data_api', 'review_retrieval_api')), 0)::numeric
                              / greatest(1, (select count(*) from public.businesses b where b.organisation_id = p_organisation_id
                                               and b.first_seen_at >= v_since and not (v_live and b.is_synthetic))),
    'email', coalesce((select sum(micros) from c where category_key = 'outbound_email'), 0)::numeric
             / greatest(1, (select count(*) from public.email_messages m where m.organisation_id = p_organisation_id
                              and m.sent_at >= v_since and not (v_live and m.is_synthetic))),
    'ai_per_reply', coalesce((select sum(micros) from c where category_key like 'ai\_%'), 0)::numeric
                    / greatest(1, (select count(*) from public.inbound_emails i where i.organisation_id = p_organisation_id
                                     and i.received_at >= v_since and not (v_live and i.is_synthetic))),
    'monitoring_per_case', coalesce((select sum(micros) from c where category_key = 'review_monitoring_api'), 0)::numeric
                           / greatest(1, (select count(*) from public.review_cases rc where rc.organisation_id = p_organisation_id
                                            and rc.updated_at >= v_since and not (v_live and rc.is_synthetic))),
    'payment_processing_per_invoice', coalesce((select sum(micros) from c where category_key = 'payment_processing'), 0)::numeric
                                      / greatest(1, (select count(*) from public.invoices i where i.organisation_id = p_organisation_id
                                                       and i.status = 'paid' and i.state_entered_at >= v_since))
  ) into v_costs;
  select count(*) into v_n from public.cost_events c where c.organisation_id = p_organisation_id and c.occurred_at >= v_since;
  if v_n = 0 then
    v_assume := v_assume || 'unit costs: no costs recorded in the last 90 days'::text;
  end if;
  v_assume := v_assume || format('labour: %s minutes per case at %s cents per hour (settings)',
                                 coalesce(v_labour ->> 'minutes_per_case', '45'), coalesce(v_labour ->> 'rate_cents_per_hour', '5000'));

  return jsonb_build_object(
    'discovered', p_discovered,
    'rates', v_rates,
    'messages_per_prospect', round(least(10, greatest(1, coalesce(v_msgs, 1))), 4),
    'cases_per_agreement', v_cases,
    'unit_prices_cents', v_prices,
    'costs_micros', v_costs,
    'labour', jsonb_build_object('minutes_per_case', coalesce((v_labour ->> 'minutes_per_case')::numeric, 45),
                                 'rate_cents_per_hour', coalesce((v_labour ->> 'rate_cents_per_hour')::int, 5000)),
    'scenario', p_scenario,
    'target_contribution_cents', p_target_cents,
    'assumptions', to_jsonb(v_assume)
  );
end;
$$;

-- The measured inputs a forecast would use now (for the deterministic expected-value chain).
create function public.get_forecast_inputs(p_organisation_id uuid, p_discovered int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_discovered is null or p_discovered not between 1 and 1000000 then
    raise exception 'Businesses to discover must be between 1 and 1,000,000.' using errcode = '22023';
  end if;
  return private.forecast_inputs(p_organisation_id, p_discovered, 'baseline', null);
end;
$$;

create function public.request_forecast(p_organisation_id uuid, p_name text, p_discovered int, p_scenario text,
                                        p_iterations int, p_seed bigint, p_target_cents bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'forecasts.run');
  v_max int := private.setting_int(p_organisation_id, 'analytics.forecast_max_iterations', 100, 50000, 20000);
  v_seed bigint := coalesce(p_seed, floor(random() * 9007199254740991)::bigint);
  v_id uuid;
  v_synthetic boolean := not private.org_is_live(p_organisation_id);
begin
  if coalesce(char_length(btrim(p_name)), 0) < 3 then
    raise exception 'Name the forecast (3+ characters).' using errcode = '22023';
  end if;
  if p_discovered is null or p_discovered not between 1 and 1000000 then
    raise exception 'Businesses to discover must be between 1 and 1,000,000.' using errcode = '22023';
  end if;
  if p_scenario not in ('baseline', 'conservative', 'optimistic') then
    raise exception 'Choose the baseline, conservative or optimistic scenario.' using errcode = '22023';
  end if;
  if p_iterations is null or p_iterations < 100 or p_iterations > v_max then
    raise exception 'Iterations must be between 100 and %.', v_max using errcode = '22023';
  end if;
  if v_seed < 0 or v_seed >= 9007199254740992 then
    raise exception 'The seed must be between 0 and 2^53 − 1.' using errcode = '22023';
  end if;
  if (select count(*) from public.forecast_runs f where f.organisation_id = p_organisation_id and f.status in ('queued', 'running')) >= 3 then
    raise exception 'Three forecasts are already running. Wait for one to finish.' using errcode = '23514';
  end if;
  insert into public.forecast_runs (organisation_id, name, scenario, iterations, seed, inputs, requested_by, is_synthetic)
  values (p_organisation_id, btrim(p_name), p_scenario, p_iterations, v_seed,
          private.forecast_inputs(p_organisation_id, p_discovered, p_scenario, p_target_cents), v_user, v_synthetic)
  returning id into v_id;
  perform private.publish_event(p_organisation_id, 'forecast.requested', 'forecast_run', v_id,
    jsonb_build_object('scenario', p_scenario, 'iterations', p_iterations), 'forecast.requested:' || v_id::text,
    'user', v_user::text, 'analytics', null, null, null, null, v_synthetic);
  perform private.create_job(p_organisation_id, 'forecast.run', jsonb_build_object('run_id', v_id), 'forecast:' || v_id::text,
                             gen_random_uuid(), null, 0, null, v_synthetic);
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'forecast.requested', 'forecast_run', v_id::text, null, null,
                              jsonb_build_object('discovered', p_discovered, 'scenario', p_scenario, 'iterations', p_iterations,
                                                 'seed', v_seed), null, 'analytics');
  return v_id;
end;
$$;

create function public.forecast_run_begin(p_run_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_r public.forecast_runs%rowtype;
begin
  select * into v_r from public.forecast_runs f where f.id = p_run_id and f.organisation_id = v_job.organisation_id for update;
  if not found or v_r.status not in ('queued', 'running') then
    return jsonb_build_object('action', 'skip');
  end if;
  update public.forecast_runs set status = 'running', started_at = coalesce(started_at, now()) where id = v_r.id;
  return jsonb_build_object('action', 'run', 'inputs', v_r.inputs, 'iterations', v_r.iterations, 'seed', v_r.seed::text);
end;
$$;

create function public.forecast_run_finish(p_run_id uuid, p_job_id uuid, p_lease_token uuid, p_results jsonb, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_r public.forecast_runs%rowtype;
begin
  select * into v_r from public.forecast_runs f where f.id = p_run_id and f.organisation_id = v_job.organisation_id for update;
  if not found or v_r.status <> 'running' then
    return;
  end if;
  if p_results is not null and jsonb_typeof(p_results) <> 'object' then
    raise exception 'Invalid forecast results.' using errcode = '22023';
  end if;
  update public.forecast_runs
  set status = case when p_results is not null then 'completed' else 'failed' end,
      results = p_results, error = case when p_results is null then left(coalesce(p_error, 'Unknown error.'), 1000) end,
      completed_at = now()
  where id = v_r.id;
  perform private.publish_event(v_r.organisation_id, 'forecast.completed', 'forecast_run', v_r.id,
    jsonb_build_object('status', case when p_results is not null then 'completed' else 'failed' end),
    'forecast.completed:' || v_r.id::text, 'automation', 'forecast.run', 'analytics', null, null, null, null, v_r.is_synthetic);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Hourly analytics: guardrail checks for running experiments
-- -----------------------------------------------------------------------------
create function private.analytics_hourly()
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_e record;
  v_n int := 0;
  v_hour text := to_char(date_trunc('hour', now()), 'YYYYMMDDHH24');
begin
  for v_e in select e.id, e.organisation_id, e.is_synthetic from public.experiments e where e.status = 'running' limit 500 loop
    perform private.create_job(v_e.organisation_id, 'experiments.check_guardrails', jsonb_build_object('experiment_id', v_e.id),
                               'guardrails:' || v_e.id::text || ':' || v_hour, gen_random_uuid(), null, 0, null, v_e.is_synthetic);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

select cron.schedule('riq-analytics-hourly', '47 * * * *', 'select private.analytics_hourly()');

-- -----------------------------------------------------------------------------
-- 9. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.experiments enable row level security;
alter table public.experiment_assignments enable row level security;
alter table public.forecast_runs enable row level security;

create policy experiments_read on public.experiments for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('analytics.read')));
create policy experiment_assignments_read on public.experiment_assignments for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('analytics.read')));
create policy forecast_runs_read on public.forecast_runs for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('analytics.read')));

grant select on public.experiments, public.experiment_assignments, public.forecast_runs to authenticated;
grant all on public.experiments, public.experiment_assignments, public.forecast_runs to service_role;

revoke execute on function
  public.get_funnel(uuid, date, date, text), public.get_cohorts(uuid, text, int), public.get_durations(uuid, text),
  public.get_executive_summary(uuid), public.get_profitability(uuid, int), public.get_unit_economics(uuid, int),
  public.create_experiment(uuid, jsonb), public.update_experiment_status(uuid, text, text), public.get_experiment_results(uuid),
  public.experiment_guardrail_counts(uuid, uuid, uuid), public.experiment_guardrail_stop(uuid, uuid, uuid, text, text, numeric),
  public.request_forecast(uuid, text, int, text, int, bigint, bigint), public.get_forecast_inputs(uuid, int),
  public.forecast_run_begin(uuid, uuid, uuid), public.forecast_run_finish(uuid, uuid, uuid, jsonb, text)
from public, anon;

grant execute on function
  public.get_funnel(uuid, date, date, text), public.get_cohorts(uuid, text, int), public.get_durations(uuid, text),
  public.get_executive_summary(uuid), public.get_profitability(uuid, int), public.get_unit_economics(uuid, int),
  public.create_experiment(uuid, jsonb), public.update_experiment_status(uuid, text, text), public.get_experiment_results(uuid),
  public.request_forecast(uuid, text, int, text, int, bigint, bigint), public.get_forecast_inputs(uuid, int)
to authenticated;

grant execute on function
  public.experiment_guardrail_counts(uuid, uuid, uuid), public.experiment_guardrail_stop(uuid, uuid, uuid, text, text, numeric),
  public.forecast_run_begin(uuid, uuid, uuid), public.forecast_run_finish(uuid, uuid, uuid, jsonb, text)
to service_role;
