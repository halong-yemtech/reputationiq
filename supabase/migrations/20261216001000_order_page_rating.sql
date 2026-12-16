-- The website order page shows the business's overall Google rating and
-- review count, as on its listing (owner request of 2026-12-16, after the
-- page was redesigned as a three-step checkout).
--
-- get_order_page gains business.rating and business.review_count, from the
-- newest retained listing snapshot whose licence allows display. Without
-- one both are null and the page leaves them out. Nothing else changes:
-- create or replace keeps the function's grants (the anonymous role only).

create or replace function public.get_order_page(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype := private.order_page_business(p_business_id);
  v_p public.pricing_versions%rowtype;
  v_rating numeric;
  v_review_count int;
begin
  if v_b.id is null then
    return null;
  end if;
  v_p := private.active_pricing_version(v_b.organisation_id);
  select x.rating, x.review_count into v_rating, v_review_count
  from public.external_business_snapshots x
  where x.business_id = v_b.id and x.retain_until > now() and 'display' = any (x.permitted_uses)
  order by x.fetched_at desc
  limit 1;
  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name', v_b.display_name, 'location', nullif(concat_ws(' ', v_b.suburb, v_b.state), ''),
      -- The overall rating and review count from the newest retained listing snapshot whose
      -- licence allows display; left out otherwise (fail closed).
      'rating', v_rating, 'review_count', v_review_count),
    'price', jsonb_build_object(
      'unit_price_cents', private.order_unit_price(v_p, v_b.industry_key), 'currency', 'AUD',
      'gst_registered', v_p.gst_registered, 'gst_rate_bps', case when v_p.gst_registered then v_p.gst_rate_bps else 0 end),
    -- Only reviews rated 1 to 3 stars, newest first, while retained and still shown on Google.
    'reviews', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', c.id, 'rating', c.rating, 'text', c.review_text, 'author', c.author_label,
          'published_at', c.published_at,
          'flagged', coalesce(coalesce(a.verified_eligibility, a.eligibility) <> 'not_eligible', false),
          'ordered', private.review_already_ordered(c.id)
        ) order by c.published_at desc, c.id), '[]'::jsonb)
      from (select * from public.review_cache c
            where c.business_id = v_b.id and c.rating <= 3 and c.retain_until > now() and c.last_observation = 'returned'
            order by c.published_at desc, c.id limit 100) c
      left join public.review_assessments a on a.id = c.current_assessment_id),
    'open_order', (
      select jsonb_build_object('number', o.order_number, 'item_count', o.item_count, 'received_at', o.created_at)
      from public.review_orders o
      where o.business_id = v_b.id and o.status in ('received', 'in_review')
      order by o.created_at desc limit 1),
    'is_synthetic', v_b.is_synthetic
  );
end;
$$;
