-- =============================================================================
-- Outreach programme: faster audience classification
-- =============================================================================
-- private.outreach_classify fills and appends to a programme's queue and backs the planner
-- (public.preview_outreach_programme). At 440,000 businesses almost all of its time went on
-- three regular expressions run against every row: the name keywords (one alternation of
-- every keyword), the website domain and the chosen contact's email domain (one alternation
-- of every domain rule, anchored at the end). The planner took about 13 s, past the 8 s limit
-- on signed-in requests.
--
-- Same rules, same order, same results; only the matching changes:
--   - name keywords: one lookup per keyword through the trigram index on normalised_name
--     (businesses_name_trgm_idx) instead of one large expression per business. Keywords are
--     words of [a-z0-9] separated by single spaces (a table check), so "(^| )kw( |$)" on the
--     name equals "( )kw( )" on the space-padded name;
--   - domains: a domain matches a rule when it, or what follows one of its dots, equals the
--     rule. Each domain is split into those suffixes, which are joined to the rules on
--     equality (a hash join) instead of matched by an expression;
--   - the email domain is computed inline (private.email_domain cannot be inlined: it sets
--     search_path), with the identical expression.
-- Where several rules match, the reason is the same as before: the first by rank, then by
-- reason key. private.outreach_exclusion_reason (the per-business re-check at take time) is
-- unchanged, and tests/db/outreach-programme.test.ts checks the two agree.
-- private.outreach_refresh_rule_counts (below) uses the same matching.
-- -----------------------------------------------------------------------------

create or replace function private.outreach_classify(p_organisation_id uuid, p_audience jsonb)
returns table (business_id uuid, state text, skip_reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_states text[] := array(select jsonb_array_elements_text(coalesce(p_audience -> 'states', '[]'::jsonb)));
  v_industries text[] := array(select jsonb_array_elements_text(coalesce(p_audience -> 'industry_keys', '[]'::jsonb)));
  v_rs record;
begin
  select * into v_rs from private.outreach_rule_set(p_organisation_id);
  return query
  with
  r as (
    select x.kind, x.value, x.reason_key,
           coalesce(array_position(array['law_firm', 'government', 'education', 'enterprise', 'chain'], x.reason_key), 99) as rank
    from public.outreach_exclusion_rules x
    where x.organisation_id = p_organisation_id and x.active and x.kind in ('name_keyword', 'domain', 'domain_suffix')
  ),
  b as (
    select b.id, b.state, b.industry_key, b.website_domain
    from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active'
      and (cardinality(v_states) = 0 or b.state = any (v_states))
      and (cardinality(v_industries) = 0 or b.industry_key = any (v_industries))
  ),
  ct as (
    select c.business_id, c.value, c.created_at, c.id, (sa.id is not null or sd.id is not null) as suppressed
    from public.business_contacts c
    left join public.suppression_entries sa on sa.organisation_id = c.organisation_id and sa.removed_at is null
      and sa.kind = 'address' and sa.value = c.value
    left join public.suppression_entries sd on sd.organisation_id = c.organisation_id and sd.removed_at is null
      and sd.kind = 'domain' and sd.value = nullif(split_part(lower(c.value), '@', 2), '')
    where c.organisation_id = p_organisation_id and c.kind = 'email' and c.status = 'active' and not c.is_harvested
  ),
  cta as (
    select ct.business_id,
           (array_agg(ct.value order by ct.created_at, ct.id) filter (where not ct.suppressed))[1] as usable_value
    from ct group by ct.business_id
  ),
  -- Name keywords: one trigram-index lookup per keyword. Only the name test is inside the
  -- lookup (offset 0 keeps the other filters out), so it is always the trigram index.
  nh as (
    select distinct on (h.id) h.id, r.reason_key
    from r
    cross join lateral (
      select b2.id, b2.organisation_id from public.businesses b2
      where b2.normalised_name ~ ('(^| )' || r.value || '( |$)')
      offset 0
    ) h
    where r.kind = 'name_keyword' and h.organisation_id = p_organisation_id
    order by h.id, r.rank, r.reason_key
  ),
  -- Website domain: the domain and every part after one of its dots, joined to the rules.
  wh as (
    select distinct on (b.id) b.id, r.reason_key
    from b
    cross join lateral (select string_to_array(b.website_domain, '.') as labels) l
    cross join lateral generate_series(1, cardinality(l.labels) - 1) s(n)
    join r on r.kind in ('domain', 'domain_suffix') and r.value = array_to_string(l.labels[s.n:], '.')
    where b.website_domain is not null
    order by b.id, r.rank, r.reason_key
  ),
  -- The email domain of the address the business would be emailed at, the same way.
  eh as (
    select distinct on (cta.business_id) cta.business_id, r.reason_key
    from cta
    cross join lateral (select string_to_array(nullif(split_part(lower(cta.usable_value), '@', 2), ''), '.') as labels) l
    cross join lateral generate_series(1, cardinality(l.labels) - 1) s(n)
    join r on r.kind in ('domain', 'domain_suffix') and r.value = array_to_string(l.labels[s.n:], '.')
    where cta.usable_value is not null
    order by cta.business_id, r.rank, r.reason_key
  ),
  rp as (
    select distinct i.business_id from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched'
      and not i.is_test and i.duplicate_of is null
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office')
      and not (i.category is null and i.auto_submitted)
  ),
  od as (
    select distinct o.business_id from public.review_orders o where o.organisation_id = p_organisation_id and not o.is_test
  ),
  ch as (
    select b2.website_domain from public.businesses b2
    where v_rs.chain_min is not null and b2.organisation_id = p_organisation_id and b2.status = 'active'
      and b2.website_domain is not null
    group by b2.website_domain having count(*) >= v_rs.chain_min
  )
  select b.id, coalesce(b.state, ''),
    case
      when cta.business_id is null then 'no_email'
      when cta.usable_value is null then 'suppressed'
      when b.industry_key is not null and v_rs.industries ? b.industry_key then 'excluded:' || (v_rs.industries ->> b.industry_key)
      when nh.id is not null then 'excluded:' || nh.reason_key
      when wh.id is not null then 'excluded:' || wh.reason_key
      when eh.business_id is not null then 'excluded:' || eh.reason_key
      when ch.website_domain is not null then 'excluded:' || v_rs.chain_reason
      when rp.business_id is not null then 'replied'
      when od.business_id is not null then 'ordered'
    end
  from b
  left join cta on cta.business_id = b.id
  left join nh on nh.id = b.id
  left join wh on wh.id = b.id
  left join eh on eh.business_id = b.id
  left join ch on ch.website_domain = b.website_domain
  left join rp on rp.business_id = b.id
  left join od on od.business_id = b.id;
end;
$$;

-- Exclusion rule match counts (refreshed once a day per organisation by the email
-- scheduler), with the same matching: each rule is counted on its own, so a business that
-- matches two rules (say "lawyers" and "solicitors") counts towards both, as "businesses the
-- rule matches" says; the single expression credited it to one. Chain counts are unchanged.
create or replace function private.outreach_refresh_rule_counts(p_organisation_id uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rs record;
  v_count int;
begin
  select * into v_rs from private.outreach_rule_set(p_organisation_id);
  with
  r as (
    select x.id, x.kind, x.value from public.outreach_exclusion_rules x
    where x.organisation_id = p_organisation_id and x.active and x.kind <> 'chain'
  ),
  -- Every active business's website domain and contact email domains...
  dm as (
    select b.id, b.website_domain as d from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active' and b.website_domain is not null
    union
    select c.business_id, nullif(split_part(lower(c.value), '@', 2), '')
    from public.business_contacts c
    join public.businesses b on b.id = c.business_id and b.status = 'active'
    where c.organisation_id = p_organisation_id and c.kind = 'email' and c.status = 'active' and not c.is_harvested
  ),
  -- ...as the domain and every part after one of its dots.
  ds as (
    select distinct dm.id, array_to_string(l.labels[s.n:], '.') as sfx
    from dm
    cross join lateral (select string_to_array(dm.d, '.') as labels) l
    cross join lateral generate_series(1, cardinality(l.labels) - 1) s(n)
    where dm.d is not null
  ),
  -- Computed once (the update below looks each rule up in it).
  hits as materialized (
    select r.id, count(*)::int as n
    from r join public.businesses b on b.organisation_id = p_organisation_id and b.status = 'active' and b.industry_key = r.value
    where r.kind = 'industry' group by r.id
    union all
    select r.id, count(*)::int
    from r cross join lateral (
      select b2.id, b2.organisation_id, b2.status from public.businesses b2
      where b2.normalised_name ~ ('(^| )' || r.value || '( |$)')
      offset 0
    ) h
    where r.kind = 'name_keyword' and h.organisation_id = p_organisation_id and h.status = 'active'
    group by r.id
    union all
    select r.id, count(distinct ds.id)::int
    from r join ds on ds.sfx = r.value
    where r.kind in ('domain', 'domain_suffix') group by r.id
  ),
  ch as (
    select b2.website_domain from public.businesses b2
    where v_rs.chain_min is not null and b2.organisation_id = p_organisation_id and b2.status = 'active'
      and b2.website_domain is not null
    group by b2.website_domain having count(*) >= v_rs.chain_min
  ),
  chain_n as (
    select count(*)::int as n from public.businesses b join ch on ch.website_domain = b.website_domain
    where b.organisation_id = p_organisation_id and b.status = 'active'
  )
  update public.outreach_exclusion_rules x set
    match_count = case when not x.active then null
                       when x.kind = 'chain' then (select chain_n.n from chain_n)
                       else coalesce((select h.n from hits h where h.id = x.id), 0) end,
    counted_at = now()
  where x.organisation_id = p_organisation_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
