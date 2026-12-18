-- =============================================================================
-- Letter of authorisation (PDF) for each website order.
--
-- When a business places an order on the website it grants us authority to
-- report the selected Google reviews on its behalf (the checkout box "I grant
-- the authorisation and accept the Terms"). This migration keeps that grant
-- as a signed-style PDF between the two parties, made once per order, for
-- submitting to Google later (by hand; nothing here contacts Google).
--
--   submit_review_order -> order.received -> order.create_authorisation (worker)
--     -> order_authorisation_begin: the order's snapshot (or skip: exists)
--     -> renders the PDF in TypeScript (src/lib/documents/authorisation-pdf.tsx)
--     -> order_authorisation_record: checks the file is a PDF and that the
--        snapshot it was made from is still the order's (else retry), stores
--        the bytes with their SHA-256, audits and publishes
--        order.authorisation_created.
--   Staff (orders.manage) can make a missing one from the customer file with
--   the same snapshot and checks (get_order_authorisation_snapshot +
--   create_order_authorisation): the worker is not running everywhere yet.
--
-- The snapshot is built only from what the order fixed when it was placed
-- (who granted it, when, from which IP address, which reviews) plus our
-- company details. Review text is not copied: review text is kept only while
-- its source allows (review_cache.retain_until), and a stored document would
-- keep it for good. Each review is named by its author, date, stars and
-- Google review ID instead.
--
-- A document is never changed once stored (trigger); there is at most one
-- authorisation per order.
--
-- Previews: the website's checkout shows the letter before it is granted
-- (preview_order_authorisation, anonymous and read only: the same snapshot,
-- from the visitor's selection and details); staff open a stored letter in the
-- customer file; an owner previews a sample with the company details typed.
--
-- Our company on documents: the setting company.profile (brand, legal name,
-- ABN, address, email, phone, website), set by an owner with
-- set_company_profile. Empty fields fall back to the organisation's name,
-- legal name and ABN, or are left off the document.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Our company, as named on documents
-- -----------------------------------------------------------------------------
insert into public.setting_definitions (key, description, json_type, default_value) values
  ('company.profile',
   'Our company as named on documents such as the letter of authorisation: brand, legal name, ABN, address, email, phone and website.',
   'object', '{}');

-- One text field of company.profile: trimmed, empty as null, capped.
create function private.company_text(p_profile jsonb, p_key text, p_max int)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(nullif(btrim(case when jsonb_typeof(p_profile -> p_key) = 'string' then p_profile ->> p_key end), ''), p_max);
$$;

-- An instant as UTC ISO 8601 to the second: the same text in every session.
create function private.utc_iso(p_at timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
$$;

-- -----------------------------------------------------------------------------
-- 2. Order documents
-- -----------------------------------------------------------------------------
create table public.order_documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  order_id uuid not null references public.review_orders (id) on delete cascade,
  kind text not null check (kind in ('authorisation')),
  file_name text not null check (file_name ~ '^[A-Za-z0-9._-]{1,120}\.pdf$'),
  content bytea not null check (octet_length(content) between 200 and 5000000),
  byte_size int not null check (byte_size between 200 and 5000000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- What the document was made from (order_authorisation_snapshot), kept with it.
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  template_version int not null check (template_version >= 1),
  created_via text not null check (created_via in ('order', 'staff')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (order_id, kind)
);
create index order_documents_org_idx on public.order_documents (organisation_id, created_at desc);

comment on table public.order_documents is
  'Documents made for a website order, kept as issued: the letter of authorisation (PDF) the business granted at checkout.';

create function private.order_documents_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'An order document cannot be changed once it is made.' using errcode = '42501';
end;
$$;

create trigger order_documents_immutable
  before update on public.order_documents
  for each row execute function private.order_documents_immutable();

-- -----------------------------------------------------------------------------
-- 3. Events, job handler, RLS and table grants
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('order.authorisation_created', 1, 'review_order', 'The letter of authorisation (PDF) for a website order was made and stored.', true),
  ('organisation.company_profile_changed', 1, 'organisation', 'An owner changed the company details printed on documents.', false);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'order.create_authorisation',
  'Makes and stores the letter of authorisation (PDF) for a new website order.',
  'business', 'jobs_default', 5, 30, 900, 60, array['all_automation'], null
);

insert into public.event_subscriptions (event_type, handler_key) values
  ('order.received', 'order.create_authorisation');

alter table public.order_documents enable row level security;

create policy order_documents_read on public.order_documents for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));

grant select on public.order_documents to authenticated;
grant all on public.order_documents to service_role;
revoke insert, update, delete, truncate, references, trigger on public.order_documents from anon, authenticated;
revoke all on public.order_documents from anon;

-- -----------------------------------------------------------------------------
-- 4. The snapshot a letter of authorisation is made from
-- -----------------------------------------------------------------------------
-- Our company as the letter names it (the authorised party): company.profile,
-- with the organisation's own name, legal name and ABN for empty fields.
create function private.authorisation_agent(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_g public.organisations%rowtype;
  v_c jsonb := private.get_setting(p_organisation_id, 'company.profile');
begin
  select * into v_g from public.organisations g where g.id = p_organisation_id;
  if v_c is null or jsonb_typeof(v_c) <> 'object' then
    v_c := '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'brand_name', coalesce(private.company_text(v_c, 'brand_name', 120), v_g.name),
    'legal_name', coalesce(private.company_text(v_c, 'legal_name', 200), nullif(btrim(v_g.legal_name), '')),
    'abn', coalesce(private.company_text(v_c, 'abn', 11), nullif(btrim(v_g.abn), '')),
    'address', private.company_text(v_c, 'address', 300),
    'email', private.company_text(v_c, 'email', 254),
    'phone', private.company_text(v_c, 'phone', 30),
    'website', private.company_text(v_c, 'website', 200)
  );
end;
$$;

-- The business's Google place, for the profile link on the letter.
create function private.business_place_id(p_business_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select i.value from public.business_identifiers i
  where i.business_id = p_business_id and i.kind = 'place_id' and i.namespace = ''
  order by i.created_at, i.id
  limit 1;
$$;

-- Everything the document shows, fixed by the order (and our company details).
-- Deterministic: the same order and company details give the same jsonb.
create function private.order_authorisation_snapshot(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_b public.businesses%rowtype;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  if not found then
    return null;
  end if;
  select * into v_b from public.businesses b where b.id = v_o.business_id;

  return jsonb_build_object(
    'template_version', 1,
    'timezone', (select g.timezone from public.organisations g where g.id = v_o.organisation_id),
    'order', jsonb_build_object(
      'id', v_o.id,
      'label', v_o.order_label,
      'item_count', v_o.item_count,
      'is_test', v_o.is_test,
      'granted_at', private.utc_iso(coalesce(v_o.terms_accepted_at, v_o.created_at)),
      'signer_name', v_o.contact_name,
      'signer_email', v_o.contact_email,
      'signer_role', v_o.contact_role,
      'client_ip', v_o.client_ip
    ),
    'principal', jsonb_build_object(
      'business_name', coalesce(v_b.display_name, v_o.billing ->> 'name'),
      'billing_name', v_o.billing ->> 'name',
      'abn', v_o.abn,
      'address_line1', v_o.billing ->> 'line1',
      'address_line2', nullif(concat_ws(' ', v_o.billing ->> 'locality', v_o.billing ->> 'state', v_o.billing ->> 'postcode'), ''),
      'google_place_id', private.business_place_id(v_o.business_id)
    ),
    'agent', private.authorisation_agent(v_o.organisation_id),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'position', x.n,
        'author', x.author_label,
        'rating', x.rating,
        'published_at', private.utc_iso(x.published_at),
        'review_id', x.provider_review_id
      ) order by x.n)
      from (
        select i.author_label, i.rating, i.published_at, i.provider_review_id,
               row_number() over (order by i.published_at desc, i.provider_review_id, i.id) as n
        from public.review_order_items i
        where i.order_id = v_o.id
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- Stores a rendered letter of authorisation for an order, once. The caller
-- holds the order row (for update). p_document: { snapshot, content_base64 }.
create function private.record_order_authorisation(
  p_o public.review_orders,
  p_document jsonb,
  p_via text,
  p_actor_type text,
  p_actor_id text,
  p_user uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.order_documents%rowtype;
  v_snapshot jsonb;
  v_content bytea;
  v_sha text;
  v_file text := 'authorisation-' || regexp_replace(p_o.order_label, '[^A-Za-z0-9-]', '', 'g') || '.pdf';
  v_id uuid;
begin
  select * into v_existing from public.order_documents d where d.order_id = p_o.id and d.kind = 'authorisation';
  if found then
    return jsonb_build_object('recorded', false, 'reason', 'exists', 'document_id', v_existing.id);
  end if;
  if not p_o.authority_confirmed then
    raise exception 'This order was placed without the authorisation.' using errcode = '42501';
  end if;
  if p_document is null or jsonb_typeof(p_document) <> 'object'
     or jsonb_typeof(p_document -> 'content_base64') <> 'string'
     or jsonb_typeof(p_document -> 'snapshot') <> 'object'
     or char_length(p_document ->> 'content_base64') > 6800000 then
    raise exception 'The document is not valid.' using errcode = '22023';
  end if;
  begin
    v_content := decode(p_document ->> 'content_base64', 'base64');
  exception when others then
    raise exception 'The document is not valid.' using errcode = '22023';
  end;
  if octet_length(v_content) not between 200 and 5000000 or substring(v_content from 1 for 5) <> '\x255044462d'::bytea then
    raise exception 'The document is not a PDF.' using errcode = '22023';
  end if;
  -- The document must show the order as it is now (fail closed): a change to
  -- our company details while it was made means it is made again.
  v_snapshot := p_document -> 'snapshot';
  if v_snapshot is distinct from private.order_authorisation_snapshot(p_o.id) then
    raise exception 'The order or company details changed while the document was made. Try again.' using errcode = '40001';
  end if;
  v_sha := encode(sha256(v_content), 'hex');

  insert into public.order_documents (
    organisation_id, order_id, kind, file_name, content, byte_size, sha256, snapshot, template_version, created_via, created_by
  ) values (
    p_o.organisation_id, p_o.id, 'authorisation', v_file, v_content, octet_length(v_content), v_sha, v_snapshot,
    (v_snapshot ->> 'template_version')::int, p_via, p_user
  )
  returning id into v_id;

  perform private.write_audit(
    p_o.organisation_id, p_actor_type, p_actor_id, 'order.authorisation_created', 'review_order', p_o.id::text, null, null,
    jsonb_build_object('document_id', v_id, 'file_name', v_file, 'sha256', v_sha, 'byte_size', octet_length(v_content),
                       'item_count', p_o.item_count, 'via', p_via),
    null, 'orders'
  );
  perform private.publish_event(
    p_o.organisation_id, 'order.authorisation_created', 'review_order', p_o.id,
    jsonb_build_object('business_id', p_o.business_id, 'document_id', v_id, 'item_count', p_o.item_count,
                       'via', p_via, 'is_test', p_o.is_test),
    'order.authorisation_created:' || p_o.id::text, p_actor_type, p_actor_id, 'orders', null, null, null, null, p_o.is_synthetic
  );
  return jsonb_build_object('recorded', true, 'document_id', v_id, 'sha256', v_sha, 'byte_size', octet_length(v_content));
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Worker RPCs for order.create_authorisation
-- -----------------------------------------------------------------------------
create function public.order_authorisation_begin(p_order_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_o public.review_orders%rowtype;
begin
  select * into v_o from public.review_orders o
  where o.id = p_order_id and o.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if exists (select 1 from public.order_documents d where d.order_id = v_o.id and d.kind = 'authorisation') then
    return jsonb_build_object('action', 'skip', 'reason', 'exists');
  end if;
  if not v_o.authority_confirmed then
    return jsonb_build_object('action', 'skip', 'reason', 'not_authorised');
  end if;
  return jsonb_build_object('action', 'render', 'snapshot', private.order_authorisation_snapshot(v_o.id));
end;
$$;

create function public.order_authorisation_record(p_order_id uuid, p_job_id uuid, p_lease_token uuid, p_document jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_o public.review_orders%rowtype;
begin
  select * into v_o from public.review_orders o
  where o.id = p_order_id and o.organisation_id = v_job.organisation_id
  for update;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'not_found');
  end if;
  return private.record_order_authorisation(v_o, p_document, 'order', 'automation', v_job.locked_by, null);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
-- The snapshot for making a missing letter of authorisation by hand.
create function public.get_order_authorisation_snapshot(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_o.organisation_id, 'orders.manage');
  if exists (select 1 from public.order_documents d where d.order_id = v_o.id and d.kind = 'authorisation') then
    return jsonb_build_object('exists', true);
  end if;
  if not v_o.authority_confirmed then
    raise exception 'This order was placed without the authorisation.' using errcode = '42501';
  end if;
  return jsonb_build_object('exists', false, 'snapshot', private.order_authorisation_snapshot(v_o.id));
end;
$$;

create function public.create_order_authorisation(p_order_id uuid, p_document jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_user uuid;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'orders.manage');
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  return private.record_order_authorisation(v_o, p_document, 'staff', 'user', v_user::text, v_user);
end;
$$;

-- Our company details as documents show them: what an owner set, and what each
-- field falls back to.
create function public.get_company_profile(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_g public.organisations%rowtype;
  v_c jsonb;
begin
  perform private.require_permission(p_organisation_id, 'orders.read');
  select * into v_g from public.organisations g where g.id = p_organisation_id;
  v_c := private.get_setting(p_organisation_id, 'company.profile');
  if v_c is null or jsonb_typeof(v_c) <> 'object' then
    v_c := '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'profile', jsonb_build_object(
      'brand_name', private.company_text(v_c, 'brand_name', 120),
      'legal_name', private.company_text(v_c, 'legal_name', 200),
      'abn', private.company_text(v_c, 'abn', 11),
      'address', private.company_text(v_c, 'address', 300),
      'email', private.company_text(v_c, 'email', 254),
      'phone', private.company_text(v_c, 'phone', 30),
      'website', private.company_text(v_c, 'website', 200)
    ),
    'fallback', jsonb_build_object(
      'brand_name', v_g.name,
      'legal_name', nullif(btrim(v_g.legal_name), ''),
      'abn', nullif(btrim(v_g.abn), '')
    ),
    'is_owner', coalesce(private.caller_role_rank(p_organisation_id), 0) >= 100,
    'timezone', v_g.timezone
  );
end;
$$;

-- An owner sets the company details printed on documents. Empty fields are
-- cleared. Documents already made keep the details they were made with.
create function public.set_company_profile(p_organisation_id uuid, p_profile jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'settings.manage');
  v_in jsonb := case when jsonb_typeof(p_profile) = 'object' then p_profile else null end;
  v_before jsonb := private.get_setting(p_organisation_id, 'company.profile');
  v_brand text;
  v_legal text;
  v_abn text;
  v_address text;
  v_email text;
  v_phone text;
  v_website text;
  v_after jsonb;
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can change the company details.' using errcode = '42501';
  end if;
  if v_in is null then
    raise exception 'The company details are not valid.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_each(v_in) e
             where e.key not in ('brand_name', 'legal_name', 'abn', 'address', 'email', 'phone', 'website')
                or jsonb_typeof(e.value) not in ('string', 'null')) then
    raise exception 'The company details are not valid.' using errcode = '22023';
  end if;

  v_brand := nullif(btrim(regexp_replace(coalesce(v_in ->> 'brand_name', ''), '\s+', ' ', 'g')), '');
  v_legal := nullif(btrim(regexp_replace(coalesce(v_in ->> 'legal_name', ''), '\s+', ' ', 'g')), '');
  v_abn := nullif(regexp_replace(coalesce(v_in ->> 'abn', ''), '\s', '', 'g'), '');
  v_address := nullif(btrim(regexp_replace(coalesce(v_in ->> 'address', ''), '\s+', ' ', 'g')), '');
  v_email := nullif(btrim(coalesce(v_in ->> 'email', '')), '');
  v_phone := nullif(btrim(coalesce(v_in ->> 'phone', '')), '');
  v_website := nullif(btrim(coalesce(v_in ->> 'website', '')), '');

  if v_brand is not null and char_length(v_brand) not between 2 and 120 then
    raise exception 'Give a brand name of 2 to 120 characters, or leave it empty.' using errcode = '22023';
  end if;
  if v_legal is not null and char_length(v_legal) not between 2 and 200 then
    raise exception 'Give a legal name of 2 to 200 characters, or leave it empty.' using errcode = '22023';
  end if;
  if v_abn is not null and (v_abn !~ '^[0-9]{11}$' or not private.is_valid_abn(v_abn)) then
    raise exception 'That ABN is not valid. Check it, or leave it empty.' using errcode = '22023';
  end if;
  if v_address is not null and char_length(v_address) not between 10 and 300 then
    raise exception 'Give an address of 10 to 300 characters, or leave it empty.' using errcode = '22023';
  end if;
  if v_email is not null then
    v_email := private.normalise_email(v_email);
    if v_email is null then
      raise exception 'Enter a valid email address, or leave it empty.' using errcode = '22023';
    end if;
  end if;
  if v_phone is not null and (v_phone !~ '^[0-9 +()-]{6,30}$' or char_length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 6) then
    raise exception 'Enter a valid phone number, or leave it empty.' using errcode = '22023';
  end if;
  if v_website is not null and (char_length(v_website) > 200
     or v_website !~* '^(https?://)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(/[^\s]*)?$') then
    raise exception 'Enter a website such as example.com.au, or leave it empty.' using errcode = '22023';
  end if;

  v_after := jsonb_strip_nulls(jsonb_build_object(
    'brand_name', v_brand, 'legal_name', v_legal, 'abn', v_abn, 'address', v_address,
    'email', v_email, 'phone', v_phone, 'website', v_website
  ));
  insert into public.system_settings (organisation_id, key, value, updated_by, updated_at)
  values (p_organisation_id, 'company.profile', v_after, v_user, now())
  on conflict (organisation_id, key) do update
    set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'organisation.company_profile_changed', 'organisation', p_organisation_id::text,
    null, jsonb_build_object('value', v_before), jsonb_build_object('value', v_after), null, 'settings'
  );
  perform private.publish_event(
    p_organisation_id, 'organisation.company_profile_changed', 'organisation', p_organisation_id,
    jsonb_build_object('legal_name_set', v_legal is not null, 'abn_set', v_abn is not null, 'address_set', v_address is not null),
    'organisation.company_profile_changed:' || p_organisation_id::text || ':' || gen_random_uuid()::text,
    'user', v_user::text, 'settings'
  );
  return v_after;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. The website's preview of the letter (anonymous, read only)
-- -----------------------------------------------------------------------------
-- Visitor-typed text for the preview: spaces collapsed, empty as null, capped.
create function private.letter_text(p_value text, p_max int)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), ''), p_max);
$$;

-- The checkout shows the letter before the visitor grants it: the snapshot the
-- order will have, built from the selected reviews and the details typed so
-- far, with our company details. Nothing is stored. The reviews must be ones
-- the business could order, as for submit_review_order; details that are
-- missing or not valid yet are left empty (the website shows placeholders).
create function public.preview_order_authorisation(p_business_id uuid, p_review_ids uuid[], p_contact jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype := private.order_page_business(p_business_id);
  v_contact jsonb := case when jsonb_typeof(p_contact) = 'object' then p_contact else '{}'::jsonb end;
  v_billing jsonb;
  v_abn text;
  v_state text;
  v_postcode text;
  v_ids uuid[];
  v_found int;
begin
  if v_b.id is null then
    raise exception 'This order page is not available.' using errcode = 'P0002';
  end if;
  v_ids := array(select distinct x from unnest(coalesce(p_review_ids, '{}'::uuid[])) x where x is not null);
  if cardinality(v_ids) = 0 then
    raise exception 'Select at least one review.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'Select at most 50 reviews in one order.' using errcode = '22023';
  end if;
  select count(*) into v_found from public.review_cache c
  where c.id = any (v_ids) and c.business_id = v_b.id and c.rating <= 3 and c.retain_until > now()
    and c.last_observation = 'returned' and not private.review_already_ordered(c.id);
  if v_found <> cardinality(v_ids) then
    raise exception 'Some of the selected reviews can no longer be ordered. Refresh the page and try again.' using errcode = '22023';
  end if;

  v_billing := case when jsonb_typeof(v_contact -> 'billing') = 'object' then v_contact -> 'billing' else '{}'::jsonb end;
  v_abn := nullif(regexp_replace(coalesce(v_contact ->> 'abn', ''), '\s', '', 'g'), '');
  if v_abn is not null and (v_abn !~ '^[0-9]{11}$' or not private.is_valid_abn(v_abn)) then
    v_abn := null;
  end if;
  v_state := upper(private.letter_text(v_billing ->> 'state', 3));
  if v_state not in ('NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT') then
    v_state := null;
  end if;
  v_postcode := private.letter_text(v_billing ->> 'postcode', 4);
  if v_postcode !~ '^[0-9]{4}$' then
    v_postcode := null;
  end if;

  return jsonb_build_object(
    'template_version', 1,
    'mode', 'preview',
    'timezone', (select g.timezone from public.organisations g where g.id = v_b.organisation_id),
    'order', jsonb_build_object(
      'id', null,
      'label', null,
      'item_count', cardinality(v_ids),
      'is_test', false,
      'granted_at', null,
      'signer_name', private.letter_text(v_contact ->> 'name', 120),
      'signer_email', private.normalise_email(private.letter_text(v_contact ->> 'email', 254)),
      'signer_role', null,
      'client_ip', null
    ),
    'principal', jsonb_build_object(
      'business_name', v_b.display_name,
      'billing_name', private.letter_text(v_billing ->> 'name', 200),
      'abn', v_abn,
      'address_line1', private.letter_text(v_billing ->> 'line1', 200),
      'address_line2', nullif(concat_ws(' ', private.letter_text(v_billing ->> 'locality', 100), v_state, v_postcode), ''),
      'google_place_id', private.business_place_id(v_b.id)
    ),
    'agent', private.authorisation_agent(v_b.organisation_id),
    'items', (
      select jsonb_agg(jsonb_build_object(
        'position', x.n,
        'author', x.author_label,
        'rating', x.rating,
        'published_at', private.utc_iso(x.published_at),
        'review_id', x.provider_review_id
      ) order by x.n)
      from (
        select c.author_label, c.rating, c.published_at, c.provider_review_id,
               row_number() over (order by c.published_at desc, c.provider_review_id, c.id) as n
        from public.review_cache c
        where c.id = any (v_ids)
      ) x
    )
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Function grants
-- -----------------------------------------------------------------------------
revoke execute on function
  private.company_text(jsonb, text, int),
  private.utc_iso(timestamptz),
  private.letter_text(text, int),
  private.authorisation_agent(uuid),
  private.business_place_id(uuid),
  private.order_documents_immutable(),
  private.order_authorisation_snapshot(uuid),
  private.record_order_authorisation(public.review_orders, jsonb, text, text, text, uuid)
from public, anon, authenticated;

revoke execute on function
  public.order_authorisation_begin(uuid, uuid, uuid),
  public.order_authorisation_record(uuid, uuid, uuid, jsonb),
  public.get_order_authorisation_snapshot(uuid),
  public.create_order_authorisation(uuid, jsonb),
  public.get_company_profile(uuid),
  public.set_company_profile(uuid, jsonb),
  public.preview_order_authorisation(uuid, uuid[], jsonb)
from public, anon, authenticated;

grant execute on function
  public.order_authorisation_begin(uuid, uuid, uuid),
  public.order_authorisation_record(uuid, uuid, uuid, jsonb)
to service_role;

grant execute on function
  public.get_order_authorisation_snapshot(uuid),
  public.create_order_authorisation(uuid, jsonb),
  public.get_company_profile(uuid),
  public.set_company_profile(uuid, jsonb)
to authenticated;

-- The website (anonymous) previews the letter at checkout.
grant execute on function public.preview_order_authorisation(uuid, uuid[], jsonb) to anon;
