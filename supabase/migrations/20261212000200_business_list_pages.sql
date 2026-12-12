-- Businesses list, page by page.
--
-- 1. list_businesses_page: numbered pages with a chosen page size (offset
--    paging; the list's total is capped at 10,000, so the deepest page skips at
--    most that many index entries). Each row also carries what the table used
--    to read in a second round trip (street, ABN, record source, contacts,
--    retrieved reviews) and the business's relationship stage.
-- 2. Indexes the stage needs (one probe per table per row).
--
-- Relationship stage: the furthest step of the workflow the business has
-- reached, from what the database records (never from the absence of a
-- record; a missing review is never assumed removed):
--   none        no outreach sent
--   contacted   a campaign email was sent
--   replied     the business replied in a conversation
--   agreed      an agreement was accepted through the secure link
--   documents   authority to act was verified
--   submitted   a report was submitted to Google
--   processing  Google is deciding, or a submitted report has an outcome
--   invoiced    an invoice was issued (not draft or cancelled)
--   paid        a payment was received on an issued invoice
--   client      an active client with an invoice paid in full
-- Contacts and retrieved reviews are included only with contacts.read and
-- reviews.read; without them those keys are null (contacts) or absent (reviews).

create index if not exists email_messages_business_campaign_idx
  on public.email_messages (business_id)
  where kind = 'campaign' and sent_at is not null;
create index if not exists agreements_business_idx on public.agreements (business_id);
create index if not exists invoices_business_idx on public.invoices (business_id);

create or replace function private.business_stage(p_business_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (select 1 from public.clients c where c.business_id = p_business_id and c.status = 'active')
     and exists (select 1 from public.invoices i where i.business_id = p_business_id and i.status = 'paid') then 'client'
    when exists (select 1 from public.invoices i
                 where i.business_id = p_business_id and i.paid_cents > 0 and i.status not in ('draft', 'cancelled')) then 'paid'
    when exists (select 1 from public.invoices i
                 where i.business_id = p_business_id and i.status not in ('draft', 'cancelled')) then 'invoiced'
    when exists (select 1 from public.review_cases rc
                 where rc.business_id = p_business_id and rc.submitted_at is not null and rc.status <> 'submitted') then 'processing'
    when exists (select 1 from public.review_cases rc
                 where rc.business_id = p_business_id and rc.submitted_at is not null) then 'submitted'
    when exists (select 1 from public.agreements a
                 where a.business_id = p_business_id and a.authority_status = 'verified') then 'documents'
    when exists (select 1 from public.agreements a
                 where a.business_id = p_business_id and a.accepted_at is not null) then 'agreed'
    when exists (select 1 from public.conversations cv
                 where cv.business_id = p_business_id and cv.last_inbound_at is not null) then 'replied'
    when exists (select 1 from public.email_messages m
                 where m.business_id = p_business_id and m.kind = 'campaign' and m.sent_at is not null) then 'contacted'
    else 'none'
  end;
$$;

revoke execute on function private.business_stage(uuid) from public;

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
  v_dir text;
  v_col text;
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
  -- Pages end at the list's 10,000-row cap.
  v_page := least(v_page, ceil(10000.0 / v_size)::int);
  v_offset := (v_page - 1) * v_size;
  -- Whitelisted sort expressions only; never text from the request.
  v_col := case v_sort when 'name' then 'b.normalised_name' when 'first_seen' then 'b.first_seen_at' else 'b.created_at' end;

  v_matches := private.business_search_ids(p_organisation_id, v_q);

  execute format($q$
    select array_agg(x.id order by x.k %1$s, x.id %1$s)
    from (
      select b.id, %2$s as k
      from public.businesses b
      where b.organisation_id = $1
        and ($2 = 'all' or b.status = $2)
        and ($3 = 'all' or b.is_synthetic = ($3 = 'synthetic'))
        and ($4::text is null or b.state = $4)
        and ($5::text is null or b.industry_key = $5)
        and ($6::uuid[] is null or b.id = any ($6))
      order by %2$s %1$s, b.id %1$s
      offset $7 limit $8
    ) x
  $q$, v_dir, v_col)
  into v_ids
  using p_organisation_id, v_status, v_synthetic, v_state, v_industry, v_matches, v_offset, v_size;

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
      'stage', private.business_stage(b.id)
    ) || case when v_reviews then jsonb_build_object(
           'reviews', (select jsonb_build_object('dataset', ri.dataset, 'retrieved', ri.retrieved_count)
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
