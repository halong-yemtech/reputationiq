-- Forecast price fallback: until an agreement is accepted, the forecast used a
-- fixed A$250 per review. It now uses the active pricing version's standard
-- unit price, so it follows the owner's price (AUD 19 per review since
-- 2026-12-15) and any later change. Only that block of the function changes;
-- create or replace keeps its privileges.

create or replace function private.forecast_inputs(p_organisation_id uuid, p_discovered int, p_scenario text, p_target_cents bigint)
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
  v_price bigint;
  v_gst boolean;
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
    -- No agreed prices yet: the active pricing version's standard price (what a quote would offer).
    select v.standard_unit_price_cents, v.gst_registered into v_price, v_gst
    from public.pricing_versions v where v.organisation_id = p_organisation_id and v.status = 'active';
    if v_price is not null then
      v_prices := jsonb_build_array(v_price);
      v_assume := v_assume || format('unit price: no accepted agreements yet, assumed the active price of A$%s%s',
                                     to_char(v_price / 100.0, 'FM999,999,990.00'),
                                     case when v_gst then ' ex GST' else ' (not registered for GST)' end);
    else
      v_prices := '[0]'::jsonb;
      v_assume := v_assume || 'unit price: no accepted agreements and no active pricing version, assumed A$0'::text;
    end if;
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
