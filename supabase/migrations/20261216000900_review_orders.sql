-- =============================================================================
-- Website orders (owner decisions of 2026-12-16; docs/BUSINESS_RULES.md §2.13a).
--
-- Outreach email links to the website's order page, <site>/order/<business id>.
-- The page lists the business's retained reviews rated 1 to 3 stars with
-- checkboxes; the client ticks the reviews they want disputed, gives their
-- name and email (phone optional), confirms they may act for the business
-- and orders. The CRM receives the order and staff manage it here:
--
--   * order_page_settings: an owner turns the page on and sets the site's
--     address (fail closed: off, no page and no {{order_url}}).
--   * review_orders / review_order_items: the order, the contact's details,
--     the price shown (a snapshot of the active pricing) and each review.
--   * public.get_order_page and public.submit_review_order are the only
--     functions the anonymous role may run. The website calls them with the
--     publishable key, so it holds no secret. They validate everything, never
--     show reviews rated 4 or 5 stars, and limit orders per business and per
--     hour.
--   * Staff decide each review (accept only a review a person verified as a
--     potential policy breach; a low rating is never grounds, rule G2), then
--     accept, decline or cancel the order. After acceptance staff continue
--     with negotiation, quotation and agreement as before.
--   * An order counts as a reply: it stops the business's email sequence.
--   * While the organisation is in simulation every order is a test order.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('orders.read', 'commercial', 'View orders placed on the website order page.', false),
  ('orders.manage', 'commercial', 'Review website orders: accept or decline each review and the order.', false);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key from public.roles r cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('orders.read', 'orders.manage');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'orders.read'), ('operations', 'orders.manage'),
  ('sales', 'orders.read'), ('sales', 'orders.manage'),
  ('finance', 'orders.read'), ('analyst', 'orders.read');

-- -----------------------------------------------------------------------------
-- 2. Order page settings
-- -----------------------------------------------------------------------------
create table public.order_page_settings (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  enabled boolean not null default false,
  -- The website's address, scheme and host only (https, or http on localhost for testing).
  base_url text check (base_url is null or base_url ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
                       or base_url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{2,5})?$'),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now(),
  check (not enabled or base_url is not null)
);

comment on table public.order_page_settings is 'Whether the website order page takes orders, and the site address {{order_url}} links to.';

-- -----------------------------------------------------------------------------
-- 3. Orders
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'review_order',
  'An order from the website order page. Staff review each review, then accept or decline the order; spam or a withdrawn order is cancelled.',
  array['received'], array['accepted', 'declined', 'cancelled'],
  array[['received', 'in_review'], ['received', 'accepted'], ['received', 'declined'], ['received', 'cancelled'],
        ['in_review', 'accepted'], ['in_review', 'declined'], ['in_review', 'cancelled']]
);

create table public.review_orders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  order_number int not null check (order_number >= 1),
  business_id uuid not null references public.businesses (id) on delete cascade,
  status text not null default 'received',
  contact_name text not null check (char_length(contact_name) between 2 and 120),
  contact_email text not null check (contact_email = private.normalise_email(contact_email)),
  contact_phone text check (contact_phone is null or contact_phone ~ '^[0-9 +()-]{6,30}$'),
  contact_role text check (contact_role is null or char_length(contact_role) between 1 and 120),
  message text check (message is null or char_length(message) between 1 and 2000),
  -- "I am authorised to act for this business": required to order, verified by staff.
  authority_confirmed boolean not null check (authority_confirmed),
  contact_id uuid references public.business_contacts (id) on delete set null,
  -- The price the page showed, from the active pricing version.
  pricing_version_id uuid not null references public.pricing_versions (id) on delete restrict,
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  gst_rate_bps int not null check (gst_rate_bps between 0 and 5000),
  item_count int not null check (item_count between 1 and 50),
  idempotency_key uuid not null,
  -- As reported by the website, for staff only.
  client_ip text check (client_ip is null or char_length(client_ip) <= 100),
  client_user_agent text check (client_user_agent is null or char_length(client_user_agent) <= 500),
  is_test boolean not null default false,
  is_synthetic boolean not null default false,
  decision_reason text check (decision_reason is null or char_length(decision_reason) between 10 and 1000),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, order_number),
  unique (organisation_id, idempotency_key),
  check (status not in ('declined', 'cancelled') or decision_reason is not null),
  check ((status in ('accepted', 'declined', 'cancelled')) = (decided_at is not null))
);

comment on table public.review_orders is 'Orders from the website order page: the client, the reviews they selected and the price shown.';
comment on column public.review_orders.is_test is 'Placed while the organisation was in simulation, by the test inbox, or for test data.';

create index review_orders_org_idx on public.review_orders (organisation_id, created_at desc, id desc);
create index review_orders_business_idx on public.review_orders (business_id, created_at desc);
create index review_orders_open_idx on public.review_orders (organisation_id, status) where status in ('received', 'in_review');

create trigger review_orders_state_machine before insert or update of status on public.review_orders
  for each row execute function private.enforce_state_machine('review_order');
create trigger review_orders_updated_at before update on public.review_orders
  for each row execute function private.set_updated_at();

create table public.review_order_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  order_id uuid not null references public.review_orders (id) on delete cascade,
  -- The review while it is retained; its text is never copied here.
  review_id uuid references public.review_cache (id) on delete set null,
  provider_review_id text not null check (char_length(provider_review_id) between 1 and 300),
  rating int not null check (rating between 1 and 3),
  published_at timestamptz not null,
  author_label text check (author_label is null or char_length(author_label) <= 120),
  -- The review's assessment when it was ordered, and whether it was a potential case then.
  assessment_id uuid references public.review_assessments (id) on delete set null,
  flagged boolean not null,
  decision text not null default 'pending' check (decision in ('pending', 'accepted', 'declined')),
  decision_reason text check (decision_reason is null or char_length(decision_reason) between 3 and 500),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (order_id, provider_review_id),
  check ((decision = 'pending') = (decided_at is null)),
  check (decision <> 'declined' or decision_reason is not null)
);

create index review_order_items_order_idx on public.review_order_items (order_id);
create index review_order_items_review_idx on public.review_order_items (review_id) where review_id is not null;

-- -----------------------------------------------------------------------------
-- 4. Events, RLS and grants
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('order.received', 1, 'review_order', 'A client ordered disputes of selected reviews on the website order page.', true),
  ('order.status_changed', 1, 'review_order', 'A website order moved to review, or was accepted, declined or cancelled.', true),
  ('order.item_decided', 1, 'review_order', 'Staff accepted or declined one review of a website order.', false),
  ('order.page_changed', 1, 'organisation', 'An owner turned the website order page on or off, or changed its address.', true);

alter table public.order_page_settings enable row level security;
alter table public.review_orders enable row level security;
alter table public.review_order_items enable row level security;

create policy order_page_settings_read on public.order_page_settings for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));
create policy review_orders_read on public.review_orders for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));
create policy review_order_items_read on public.review_order_items for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));

grant select on public.order_page_settings, public.review_orders, public.review_order_items to authenticated;
grant all on public.order_page_settings, public.review_orders, public.review_order_items to service_role;

-- -----------------------------------------------------------------------------
-- 5. The public order page (anonymous role, called by the website's server)
-- -----------------------------------------------------------------------------

-- Whether a retained review is already ordered (open or accepted, not declined) or in a case.
create function private.review_already_ordered(p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1 from public.review_order_items i join public.review_orders o on o.id = i.order_id
      where i.review_id = p_review_id and i.decision <> 'declined' and o.status in ('received', 'in_review', 'accepted'))
    or exists (select 1 from public.review_cases rc where rc.review_id = p_review_id);
$$;

-- The business behind an order link, when its page may be shown; null otherwise.
create function private.order_page_business(p_business_id uuid)
returns public.businesses
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
begin
  if p_business_id is null then
    return null;
  end if;
  select * into v_b from public.businesses b where b.id = private.resolve_business(p_business_id);
  if not found or v_b.status <> 'active' then
    return null;
  end if;
  if not exists (select 1 from public.order_page_settings s where s.organisation_id = v_b.organisation_id and s.enabled) then
    return null;
  end if;
  if (private.active_pricing_version(v_b.organisation_id)).id is null then
    return null;
  end if;
  return v_b;
end;
$$;

-- Unit price for a business under a pricing version (industry override, else standard).
create function private.order_unit_price(p_v public.pricing_versions, p_industry text)
returns bigint language sql immutable set search_path = '' as $$
  select coalesce((p_v.industry_overrides ->> p_industry)::bigint, p_v.standard_unit_price_cents);
$$;

create function public.get_order_page(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype := private.order_page_business(p_business_id);
  v_p public.pricing_versions%rowtype;
begin
  if v_b.id is null then
    return null;
  end if;
  v_p := private.active_pricing_version(v_b.organisation_id);
  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name', v_b.display_name, 'location', nullif(concat_ws(' ', v_b.suburb, v_b.state), '')),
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

create function public.submit_review_order(
  p_business_id uuid,
  p_review_ids uuid[],
  p_contact jsonb,
  p_idempotency_key uuid,
  p_client jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype := private.order_page_business(p_business_id);
  v_p public.pricing_versions%rowtype;
  v_contact jsonb := case when jsonb_typeof(p_contact) = 'object' then p_contact else '{}'::jsonb end;
  v_client jsonb := case when jsonb_typeof(p_client) = 'object' then p_client else '{}'::jsonb end;
  v_name text := nullif(btrim(coalesce(v_contact ->> 'name', '')), '');
  v_email text := private.normalise_email(v_contact ->> 'email');
  v_phone text := nullif(btrim(coalesce(v_contact ->> 'phone', '')), '');
  v_role text := nullif(btrim(coalesce(v_contact ->> 'role', '')), '');
  v_message text := nullif(btrim(coalesce(v_contact ->> 'message', '')), '');
  v_ids uuid[];
  v_found int;
  v_existing public.review_orders%rowtype;
  v_o public.review_orders%rowtype;
  v_contact_id uuid;
  v_inserted boolean;
  v_test boolean;
  v_flagged int;
  v_e uuid;
begin
  if v_b.id is null then
    raise exception 'This order page is not available.' using errcode = 'P0002';
  end if;
  if p_idempotency_key is null then
    raise exception 'Refresh the page and try again.' using errcode = '22023';
  end if;

  -- One order at a time per organisation: numbering, limits and idempotency stay exact.
  perform pg_advisory_xact_lock(hashtext('review_orders:' || v_b.organisation_id::text));
  select * into v_existing from public.review_orders o
  where o.organisation_id = v_b.organisation_id and o.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.business_id <> v_b.id then
      raise exception 'Refresh the page and try again.' using errcode = 'RQ003';
    end if;
    return jsonb_build_object('order_number', v_existing.order_number, 'item_count', v_existing.item_count,
                              'duplicate', true, 'is_test', v_existing.is_test);
  end if;

  if v_name is null or char_length(v_name) not between 2 and 120 then
    raise exception 'Enter your name.' using errcode = '22023';
  end if;
  if v_email is null then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if v_phone is not null and v_phone !~ '^[0-9 +()-]{6,30}$' then
    raise exception 'Enter a valid phone number, or leave it empty.' using errcode = '22023';
  end if;
  if v_role is not null and char_length(v_role) > 120 then
    raise exception 'Keep your role under 120 characters.' using errcode = '22023';
  end if;
  if v_message is not null and char_length(v_message) > 2000 then
    raise exception 'Keep your message under 2,000 characters.' using errcode = '22023';
  end if;
  if (v_contact -> 'authority_confirmed') is distinct from 'true'::jsonb then
    raise exception 'Confirm that you are authorised to act for this business.' using errcode = '22023';
  end if;

  v_ids := array(select distinct x from unnest(coalesce(p_review_ids, '{}'::uuid[])) x where x is not null);
  if cardinality(v_ids) = 0 then
    raise exception 'Select at least one review.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'Select at most 50 reviews in one order.' using errcode = '22023';
  end if;

  -- Flood limits (fail closed).
  if (select count(*) from public.review_orders o where o.business_id = v_b.id and o.status in ('received', 'in_review')) >= 3 then
    raise exception 'We are already reviewing orders for this business. We will be in touch soon.' using errcode = '23514';
  end if;
  if (select count(*) from public.review_orders o where o.business_id = v_b.id and o.created_at > now() - interval '1 day') >= 5 then
    raise exception 'Too many orders for this business today. Please contact us instead.' using errcode = '23514';
  end if;
  if (select count(*) from public.review_orders o
      where o.organisation_id = v_b.organisation_id and o.created_at > now() - interval '1 hour') >= 100 then
    raise exception 'We cannot take orders right now. Please try again later.' using errcode = '23514';
  end if;

  -- Every review: this business, 1 to 3 stars, retained, still on Google, not already ordered.
  select count(*) into v_found from public.review_cache c
  where c.id = any (v_ids) and c.business_id = v_b.id and c.rating <= 3 and c.retain_until > now()
    and c.last_observation = 'returned' and not private.review_already_ordered(c.id);
  if v_found <> cardinality(v_ids) then
    raise exception 'Some of the selected reviews can no longer be ordered. Refresh the page and try again.' using errcode = '22023';
  end if;

  v_p := private.active_pricing_version(v_b.organisation_id);
  v_test := v_b.is_synthetic
    or coalesce((select g.execution_mode <> 'live' from public.organisations g where g.id = v_b.organisation_id), true)
    or v_email = (select p.test_inbox_address from public.outreach_policies p where p.organisation_id = v_b.organisation_id);

  -- The person who ordered becomes a contact of a real business (never for a test order).
  -- Supplied by the customer: no consent is recorded or implied.
  if not v_test then
    insert into public.business_contacts (
      organisation_id, business_id, kind, value, display_name, role_title, source, source_detail, is_synthetic
    ) values (
      v_b.organisation_id, v_b.id, 'email', v_email, v_name, v_role, 'customer_supplied', 'Website order', false
    )
    on conflict (business_id, kind, value) do update set updated_at = now()
    returning id, (xmax = 0) into v_contact_id, v_inserted;
    if v_inserted then
      perform private.publish_event(
        v_b.organisation_id, 'contact.created', 'business_contact', v_contact_id,
        jsonb_build_object('business_id', v_b.id, 'kind', 'email', 'source', 'customer_supplied'),
        'contact.created:' || v_contact_id::text, 'webhook', 'website', 'orders', null, null, null, null, false
      );
    end if;
  end if;

  insert into public.review_orders (
    organisation_id, order_number, business_id, contact_name, contact_email, contact_phone, contact_role, message,
    authority_confirmed, contact_id, pricing_version_id, unit_price_cents, gst_rate_bps, item_count, idempotency_key,
    client_ip, client_user_agent, is_test, is_synthetic
  ) values (
    v_b.organisation_id,
    coalesce((select max(o.order_number) + 1 from public.review_orders o where o.organisation_id = v_b.organisation_id), 1),
    v_b.id, v_name, v_email, v_phone, v_role, v_message, true, v_contact_id, v_p.id,
    private.order_unit_price(v_p, v_b.industry_key), case when v_p.gst_registered then v_p.gst_rate_bps else 0 end,
    cardinality(v_ids), p_idempotency_key,
    left(nullif(btrim(coalesce(v_client ->> 'ip', '')), ''), 100),
    left(nullif(btrim(coalesce(v_client ->> 'user_agent', '')), ''), 500),
    v_test, v_b.is_synthetic
  )
  returning * into v_o;

  insert into public.review_order_items (
    organisation_id, order_id, review_id, provider_review_id, rating, published_at, author_label, assessment_id, flagged
  )
  select v_b.organisation_id, v_o.id, c.id, c.provider_review_id, c.rating, c.published_at, c.author_label, a.id,
         coalesce(coalesce(a.verified_eligibility, a.eligibility) <> 'not_eligible', false)
  from public.review_cache c
  left join public.review_assessments a on a.id = c.current_assessment_id
  where c.id = any (v_ids);
  select count(*) into v_flagged from public.review_order_items i where i.order_id = v_o.id and i.flagged;

  -- An order is a reply: the business's sequence stops (a test order stops only test sequences).
  for v_e in select e.id from public.campaign_enrolments e
             where e.business_id = v_b.id and e.status = 'active' and (not v_test or e.is_test) loop
    perform private.stop_enrolment(v_e, 'replied', 'webhook', 'website');
  end loop;

  perform private.write_audit(
    v_b.organisation_id, 'webhook', 'website', 'order.received', 'review_order', v_o.id::text, null, null,
    jsonb_build_object('order_number', v_o.order_number, 'business_id', v_b.id, 'item_count', v_o.item_count,
                       'flagged_count', v_flagged, 'is_test', v_test),
    null, 'orders'
  );
  perform private.publish_event(
    v_b.organisation_id, 'order.received', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_b.id, 'order_number', v_o.order_number, 'item_count', v_o.item_count,
                       'flagged_count', v_flagged, 'is_test', v_test),
    'order.received:' || v_o.id::text, 'webhook', 'website', 'orders', null, null, null, null, v_b.is_synthetic
  );
  return jsonb_build_object('order_number', v_o.order_number, 'item_count', v_o.item_count, 'duplicate', false, 'is_test', v_test);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff: settings and order decisions
-- -----------------------------------------------------------------------------
create function public.set_order_page(p_organisation_id uuid, p_enabled boolean, p_base_url text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'orders.manage');
  v_reason text := nullif(btrim(p_reason), '');
  v_url text := nullif(rtrim(lower(btrim(coalesce(p_base_url, ''))), '/'), '');
  v_before public.order_page_settings%rowtype;
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can change the order page.' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'Choose whether the order page takes orders.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) not between 10 and 1000 then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  if v_url is not null and not (v_url ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
                                or v_url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{2,5})?$') then
    raise exception 'Enter the website''s address only, such as https://www.example.com.au (no path).' using errcode = '22023';
  end if;
  if p_enabled and v_url is null then
    raise exception 'Set the website''s address before turning the order page on.' using errcode = '22023';
  end if;
  select * into v_before from public.order_page_settings s where s.organisation_id = p_organisation_id;
  insert into public.order_page_settings (organisation_id, enabled, base_url, changed_by, changed_at)
  values (p_organisation_id, p_enabled, v_url, v_user, now())
  on conflict (organisation_id) do update set
    enabled = excluded.enabled, base_url = excluded.base_url, changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'order.page_changed', 'organisation', p_organisation_id::text, v_reason,
    jsonb_build_object('enabled', coalesce(v_before.enabled, false), 'base_url', v_before.base_url),
    jsonb_build_object('enabled', p_enabled, 'base_url', v_url), null, 'orders'
  );
  perform private.publish_event(
    p_organisation_id, 'order.page_changed', 'organisation', p_organisation_id,
    jsonb_build_object('enabled', p_enabled, 'base_url_set', v_url is not null),
    'order.page_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'orders', null, null, null, null, false
  );
  return jsonb_build_object('enabled', p_enabled, 'base_url', v_url);
end;
$$;

-- Moves an order and records it (audit and event). The caller validated the move.
create function private.review_order_moved(p_o public.review_orders, p_to text, p_user uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.review_orders set
    status = p_to,
    decision_reason = case when p_to in ('accepted', 'declined', 'cancelled') then p_reason else decision_reason end,
    decided_by = case when p_to in ('accepted', 'declined', 'cancelled') then p_user else decided_by end,
    decided_at = case when p_to in ('accepted', 'declined', 'cancelled') then now() else decided_at end
  where id = p_o.id;
  perform private.write_audit(
    p_o.organisation_id, 'user', p_user::text, 'order.status_changed', 'review_order', p_o.id::text, p_reason,
    jsonb_build_object('status', p_o.status), jsonb_build_object('status', p_to), null, 'orders'
  );
  perform private.publish_event(
    p_o.organisation_id, 'order.status_changed', 'review_order', p_o.id,
    jsonb_build_object('business_id', p_o.business_id, 'order_number', p_o.order_number, 'from', p_o.status, 'to', p_to),
    'order.status_changed:' || p_o.id::text || ':' || p_to, 'user', p_user::text, 'orders', null, null, null, null,
    p_o.is_synthetic
  );
end;
$$;

-- Whether a review may be accepted: a person verified it as a potential policy breach.
create function private.order_review_acceptable(p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.review_cache c join public.review_assessments a on a.id = c.current_assessment_id
    where c.id = p_review_id and c.rating <= 3 and a.verification_status <> 'unverified'
      and a.verified_eligibility = 'potentially_eligible');
$$;

create function public.decide_order_item(p_item_id uuid, p_decision text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i public.review_order_items%rowtype;
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_i from public.review_order_items i where i.id = p_item_id;
  if not found then
    raise exception 'Order item not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_i.organisation_id, 'orders.manage');
  select * into v_o from public.review_orders o where o.id = v_i.order_id for update;
  if v_o.status not in ('received', 'in_review') then
    raise exception 'This order is closed; its reviews can no longer be changed.' using errcode = '23514';
  end if;
  if p_decision is null or p_decision not in ('pending', 'accepted', 'declined') then
    raise exception 'Choose accept, decline or undecided.' using errcode = '22023';
  end if;
  if p_decision = 'declined' and (v_reason is null or char_length(v_reason) not between 3 and 500) then
    raise exception 'Say why the review is declined (3 to 500 characters).' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_decision = 'accepted' and not private.order_review_acceptable(v_i.review_id) then
    raise exception 'Verify this review first: only a review a person confirmed as a potential policy breach can be accepted. A low rating alone is never grounds.'
      using errcode = '23514';
  end if;
  update public.review_order_items set
    decision = p_decision,
    decision_reason = case when p_decision = 'pending' then null else v_reason end,
    decided_by = case when p_decision = 'pending' then null else v_user end,
    decided_at = case when p_decision = 'pending' then null else now() end
  where id = v_i.id;
  perform private.write_audit(
    v_i.organisation_id, 'user', v_user::text, 'order.item_decided', 'review_order', v_o.id::text, v_reason,
    jsonb_build_object('item_id', v_i.id, 'decision', v_i.decision), jsonb_build_object('item_id', v_i.id, 'decision', p_decision),
    null, 'orders'
  );
  perform private.publish_event(
    v_i.organisation_id, 'order.item_decided', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'item_id', v_i.id, 'decision', p_decision),
    'order.item_decided:' || v_i.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'orders', null, null, null, null, v_o.is_synthetic
  );
  if v_o.status = 'received' then
    perform private.review_order_moved(v_o, 'in_review', v_user, null);
  end if;
  return jsonb_build_object('item_id', v_i.id, 'decision', p_decision);
end;
$$;

-- p_action: accept (every review decided, at least one accepted and still verified),
-- decline (pending reviews are declined too) or cancel (spam, duplicate or withdrawn).
create function public.close_review_order(p_order_id uuid, p_action text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_to text;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'orders.manage');
  if v_o.status not in ('received', 'in_review') then
    raise exception 'This order is already closed.' using errcode = '23514';
  end if;
  v_to := case p_action when 'accept' then 'accepted' when 'decline' then 'declined' when 'cancel' then 'cancelled' end;
  if v_to is null then
    raise exception 'Choose accept, decline or cancel.' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) not between 10 and 1000 then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  if v_to in ('declined', 'cancelled') and v_reason is null then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  if v_to = 'accepted' then
    if exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.decision = 'pending') then
      raise exception 'Accept or decline every review first.' using errcode = '23514';
    end if;
    if not exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.decision = 'accepted') then
      raise exception 'No review is accepted. Decline the order instead.' using errcode = '23514';
    end if;
    if exists (select 1 from public.review_order_items i
               where i.order_id = v_o.id and i.decision = 'accepted' and not private.order_review_acceptable(i.review_id)) then
      raise exception 'An accepted review is no longer verified as a potential policy breach. Decide it again.' using errcode = '23514';
    end if;
  end if;
  if v_to = 'declined' then
    update public.review_order_items set decision = 'declined', decision_reason = 'The order was declined.',
      decided_by = v_user, decided_at = now()
    where order_id = v_o.id and decision = 'pending';
  end if;
  perform private.review_order_moved(v_o, v_to, v_user, v_reason);
  return jsonb_build_object('order_id', v_o.id, 'status', v_to);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. {{order_url}}: the business's order page, when the page is on
-- -----------------------------------------------------------------------------
create or replace function private.email_template_variables()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['business_name', 'contact_name', 'business_location', 'business_category', 'verified_review_reference',
               'review_assessment', 'eligible_review_count', 'quoted_price', 'agreed_price', 'successful_review_count',
               'invoice_number', 'invoice_amount', 'payment_due_date', 'bank_name', 'account_name', 'bsb',
               'account_number', 'payment_reference', 'company_name', 'sender_name', 'unsubscribe_url', 'order_url'];
$$;

create or replace function private.template_variables_for(
  p_business_id uuid,
  p_contact_id uuid,
  p_identity_id uuid,
  p_invoice_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'business_name', b.display_name,
    'contact_name', c.display_name,
    'business_location', nullif(concat_ws(' ', b.suburb, b.state), ''),
    'business_category', (select ind.name from public.industries ind where ind.key = b.industry_key),
    'eligible_review_count', (select nullif(x.confirmed_count, 0)::text from public.business_review_indicators x
                              where x.business_id = b.id),
    'verified_review_reference', null, 'review_assessment', null,
    'quoted_price', null,
    'agreed_price', (select private.format_aud(l.unit_price_cents) from public.invoice_lines l
                     where l.invoice_id = i.id order by l.created_at limit 1),
    'successful_review_count', (select count(*)::text from public.invoice_lines l where l.invoice_id = i.id),
    'invoice_number', i.number_label,
    'invoice_amount', case when i.id is null then null else private.format_aud(i.total_cents - i.paid_cents) end,
    'payment_due_date', to_char(i.due_date, 'FMDD FMMonth YYYY'),
    'bank_name', i.bank_details ->> 'bank_name',
    'account_name', i.bank_details ->> 'account_name',
    'bsb', case when i.bank_details ? 'bsb'
                then left(i.bank_details ->> 'bsb', 3) || '-' || right(i.bank_details ->> 'bsb', 3) end,
    'account_number', i.bank_details ->> 'account_number',
    'payment_reference', i.payment_reference,
    'company_name', si.company_name,
    'sender_name', si.from_name,
    'order_url', (select s.base_url || '/order/' || b.id::text from public.order_page_settings s
                  where s.organisation_id = b.organisation_id and s.enabled and b.status = 'active')
  )
  from (select 1) as one
  left join public.businesses b on b.id = p_business_id
  left join public.business_contacts c on c.id = p_contact_id
  left join public.invoices i on i.id = p_invoice_id
  left join public.sending_identities si on si.id = p_identity_id;
$$;

-- -----------------------------------------------------------------------------
-- 8. Grants
-- -----------------------------------------------------------------------------
revoke execute on function
  private.review_already_ordered(uuid),
  private.order_page_business(uuid),
  private.order_unit_price(public.pricing_versions, text),
  private.review_order_moved(public.review_orders, text, uuid, text),
  private.order_review_acceptable(uuid)
from public, anon, authenticated;

revoke execute on function
  public.get_order_page(uuid),
  public.submit_review_order(uuid, uuid[], jsonb, uuid, jsonb),
  public.set_order_page(uuid, boolean, text, text),
  public.decide_order_item(uuid, text, text),
  public.close_review_order(uuid, text, text)
from public, anon, authenticated;

-- The only functions the anonymous role may run: the website's order page.
grant execute on function
  public.get_order_page(uuid),
  public.submit_review_order(uuid, uuid[], jsonb, uuid, jsonb)
to anon;

grant execute on function
  public.set_order_page(uuid, boolean, text, text),
  public.decide_order_item(uuid, text, text),
  public.close_review_order(uuid, text, text)
to authenticated;
