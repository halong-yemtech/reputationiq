-- =============================================================================
-- The order flow (client demo of 2026-12-16; docs/ORDER_FLOW.md).
--
--   lead -> personal offer link (email) -> the website order page (visits are
--   tracked: viewed, reviews selected, details entered) -> order (name, email,
--   phone, billing address, optional ABN, authority and terms) -> staff approve
--   each review with the policy it breaches, or decline it -> report to Google
--   by hand, in parts (with Google's reference) -> Google's decision per review:
--   removed or stays online -> an invoice for removed reviews only, 7 days after
--   the first un-invoiced removal, payable in 7 days -> payment from the bank
--   statement -> reminders -> the order completes.
--
-- The customer follows the order on the website's status page (a secret link,
-- also found by order number and email). The order replaces the negotiation,
-- quotation, agreement, client and review case of the old flow.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Orders: what the customer gave and the status link
-- -----------------------------------------------------------------------------
alter table public.review_orders
  add column order_label text,
  add column status_token text,
  -- {name, line1, locality, state, postcode}: who the invoice is addressed to.
  add column billing jsonb check (billing is null or jsonb_typeof(billing) = 'object'),
  add column abn text check (abn is null or abn ~ '^[0-9]{11}$'),
  add column terms_accepted_at timestamptz,
  add column visit_id uuid,
  add column completed_at timestamptz;

update public.review_orders o set
  order_label = 'ORD' || to_char(o.created_at at time zone coalesce(
                  (select g.timezone from public.organisations g where g.id = o.organisation_id), 'Australia/Sydney'), 'YYYY')
                || '-' || lpad(o.order_number::text, 3, '0'),
  status_token = replace(gen_random_uuid()::text, '-', '');

alter table public.review_orders
  alter column order_label set not null,
  alter column status_token set not null,
  add constraint review_orders_label_key unique (organisation_id, order_label),
  add constraint review_orders_status_token_key unique (status_token),
  add constraint review_orders_status_token_check check (status_token ~ '^[A-Za-z0-9_-]{32}$'),
  add constraint review_orders_label_check check (order_label ~ '^ORD[0-9]{4}-[0-9]{3,}$');

comment on column public.review_orders.status_token is
  'Secret part of the customer''s status page link (<site>/status/<token>). Shown to staff with orders.read only.';

-- Completed: every approved review has Google's decision and every invoice is settled.
select private.define_state_machine(
  'review_order',
  'An order from the website order page. Received until staff approve a review (accepted) or decline them all; completed when Google decided every approved review and every invoice is settled.',
  array['received'], array['declined', 'cancelled'],
  array[['received', 'accepted'], ['received', 'declined'], ['received', 'cancelled'],
        ['accepted', 'completed'], ['accepted', 'cancelled'], ['completed', 'accepted']]
);
update public.state_machine_states set is_terminal = false
where machine_key = 'review_order' and state in ('accepted', 'completed');

-- "In review" is gone: staff approve or decline reviews straight from received.
do $$
begin
  if exists (select 1 from public.review_orders where status = 'in_review') then
    raise exception 'review orders still in review: approve or decline them first' using errcode = '23514';
  end if;
end;
$$;
delete from public.state_machine_transitions
where machine_key = 'review_order' and 'in_review' in (from_state, to_state);
delete from public.state_machine_states where machine_key = 'review_order' and state = 'in_review';

do $$
declare
  v_name text;
begin
  -- The old "decided" rule tied decided_at to the terminal states; completed is reached later.
  for v_name in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.review_orders'::regclass and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%decided_at IS NOT NULL%'
  loop
    execute format('alter table public.review_orders drop constraint %I', v_name);
  end loop;
end;
$$;
alter table public.review_orders add constraint review_orders_decided_check
  check (status not in ('declined', 'cancelled') or decided_at is not null);

-- -----------------------------------------------------------------------------
-- 2. Google reports: one per part an order is reported in
-- -----------------------------------------------------------------------------
create table public.google_reports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  order_id uuid not null references public.review_orders (id) on delete cascade,
  part int not null check (part >= 1),
  -- How it was reported: Google Business Profile, a Maps report, Google's legal removal form, or Google support.
  channel text not null check (channel in ('business_profile', 'maps_report', 'legal_form', 'support')),
  google_reference text check (google_reference is null or char_length(google_reference) between 1 and 200),
  note text check (note is null or char_length(note) between 1 and 1000),
  reported_by uuid references public.profiles (id) on delete set null,
  reported_at timestamptz not null default now(),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  unique (order_id, part)
);
create index google_reports_org_idx on public.google_reports (organisation_id, reported_at desc);

comment on table public.google_reports is 'Reports to Google, made by a person by hand: which order, which part, how, and Google''s reference.';

-- -----------------------------------------------------------------------------
-- 3. Each ordered review: approve -> report -> Google's decision -> invoice
-- -----------------------------------------------------------------------------
alter table public.review_order_items
  add column status text not null default 'pending'
    check (status in ('pending', 'approved', 'declined', 'reported', 'removed', 'stays_online')),
  -- The policy a person judged the review to breach (a "potentially eligible" classification). Required to approve.
  add column policy_key text check (policy_key is null or char_length(policy_key) <= 80),
  add column report_id uuid references public.google_reports (id) on delete set null,
  add column reported_at timestamptz,
  add column outcome_basis text check (outcome_basis is null or outcome_basis in ('google_decision', 'customer_confirmed', 'still_visible')),
  add column outcome_note text check (outcome_note is null or char_length(outcome_note) between 5 and 1000),
  add column outcome_by uuid references public.profiles (id) on delete set null,
  add column outcome_at timestamptz,
  add column invoice_id uuid references public.invoices (id) on delete set null,
  add column updated_at timestamptz not null default now();

update public.review_order_items set status = case decision when 'accepted' then 'approved' when 'declined' then 'declined' else 'pending' end;
update public.review_order_items i set policy_key = coalesce(a.verified_classification, a.classification)
from public.review_assessments a
where a.id = i.assessment_id and i.status = 'approved';

alter table public.review_order_items drop column decision;
alter table public.review_order_items
  add constraint review_order_items_declined_check check (status <> 'declined' or decision_reason is not null),
  add constraint review_order_items_policy_check
    check (status in ('pending', 'declined')
           or (policy_key is not null and private.classification_eligibility(policy_key) = 'potentially_eligible')),
  add constraint review_order_items_reported_check
    check ((status in ('reported', 'removed', 'stays_online')) = (reported_at is not null)),
  add constraint review_order_items_outcome_check
    check ((status in ('removed', 'stays_online')) = (outcome_at is not null and outcome_basis is not null and outcome_by is not null)),
  add constraint review_order_items_invoice_check check (invoice_id is null or status = 'removed');

create index review_order_items_status_idx on public.review_order_items (organisation_id, status);
create index review_order_items_billable_idx on public.review_order_items (order_id, outcome_at)
  where status = 'removed' and invoice_id is null;
create trigger review_order_items_updated_at before update on public.review_order_items
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Visits to the order page (the offer link): who looked, how far they got
-- -----------------------------------------------------------------------------
create table public.order_page_visits (
  -- The website's visit id: a random id in a first-party cookie, one per business and browser.
  id uuid primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  source text not null check (source in ('email', 'check', 'direct')),
  stage text not null default 'viewed' check (stage in ('viewed', 'selected', 'details', 'ordered')),
  selected_count int not null default 0 check (selected_count between 0 and 50),
  view_count int not null default 1 check (view_count >= 1),
  order_id uuid references public.review_orders (id) on delete set null,
  is_test boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index order_page_visits_org_idx on public.order_page_visits (organisation_id, first_seen_at desc);
create index order_page_visits_business_idx on public.order_page_visits (business_id, last_seen_at desc);

comment on table public.order_page_visits is 'Visits to the website order page: the offer link was opened, reviews selected, details entered or an order placed. No personal data.';

-- -----------------------------------------------------------------------------
-- 5. The call list's calls, and notes on a customer file
-- -----------------------------------------------------------------------------
create table public.lead_calls (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  outcome text not null check (outcome in ('reached', 'no_answer', 'callback', 'not_interested', 'wrong_number')),
  note text check (note is null or char_length(note) between 1 and 1000),
  callback_at timestamptz,
  called_by uuid references public.profiles (id) on delete set null,
  called_at timestamptz not null default now(),
  is_synthetic boolean not null default false,
  check ((outcome = 'callback') = (callback_at is not null))
);
create index lead_calls_business_idx on public.lead_calls (business_id, called_at desc);
create trigger lead_calls_append_only before update on public.lead_calls
  for each row execute function private.prevent_update();

create table public.business_notes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  is_synthetic boolean not null default false
);
create index business_notes_business_idx on public.business_notes (business_id, created_at desc);
create trigger business_notes_append_only before update on public.business_notes
  for each row execute function private.prevent_update();

-- -----------------------------------------------------------------------------
-- 6. Invoices belong to an order; a line is one removed review
-- -----------------------------------------------------------------------------
alter table public.invoices add column order_id uuid references public.review_orders (id) on delete restrict;
create index invoices_order_idx on public.invoices (order_id);

alter table public.invoice_lines
  drop column if exists case_outcome_id,
  drop column if exists case_id,
  add column order_item_id uuid not null references public.review_order_items (id) on delete restrict;
-- A removed review is on at most one live invoice (no duplicate billing).
create unique index invoice_lines_item_idx on public.invoice_lines (order_item_id) where not released;

alter table public.email_messages add column order_id uuid references public.review_orders (id) on delete set null;

-- Invoice timing for orders, replacing the agreement-based invoice mode.
delete from public.system_settings where key = 'billing.invoice_mode';
delete from public.setting_definitions where key = 'billing.invoice_mode';
insert into public.setting_definitions (key, description, json_type, default_value) values
  ('billing.invoice_after_days', 'Days after an order''s first un-invoiced removal before its invoice is drafted (0–30).', 'number', '7'),
  ('billing.payment_terms_days', 'Days an order''s invoice gives the customer to pay (1–90).', 'number', '7');

-- Template categories of the order flow. An order confirmation (with the status link) is one of its own;
-- the quote, negotiation, agreement and evidence categories go with their modules.
create or replace function private.email_template_categories()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['initial_outreach', 'follow_up', 'order_confirmation', 'case_progress_update', 'successful_outcome',
               'unsuccessful_outcome', 'payment_request', 'payment_reminder', 'payment_confirmation', 'thank_you'];
$$;

-- -----------------------------------------------------------------------------
-- 7. Internals: orders
-- -----------------------------------------------------------------------------

-- A review is taken while it is in a live order (declined reviews are free again).
create or replace function private.review_already_ordered(p_review_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.review_order_items i join public.review_orders o on o.id = i.order_id
    where i.review_id = p_review_id and i.status <> 'declined'
      and o.status in ('received', 'accepted', 'completed'));
$$;

-- The business's Google rating from the newest retained snapshot we may display, as of a moment.
create function private.business_rating_at(p_business_id uuid, p_at timestamptz)
returns table (rating numeric, review_count int)
language sql
stable
security definer
set search_path = ''
as $$
  select x.rating, x.review_count from public.external_business_snapshots x
  where x.business_id = p_business_id and x.retain_until > now() and 'display' = any (x.permitted_uses)
    and x.fetched_at <= coalesce(p_at, now())
  order by x.fetched_at desc
  limit 1;
$$;

-- Moves an order and records it (audit and event). The caller validated the move.
create or replace function private.review_order_moved(p_o public.review_orders, p_to text, p_user uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_type text := case when p_user is null then 'system' else 'user' end;
begin
  update public.review_orders set
    status = p_to,
    decision_reason = case when p_to in ('declined', 'cancelled') or (p_to = 'accepted' and decided_at is null)
                           then p_reason else decision_reason end,
    decided_by = case when decided_at is null and p_to in ('accepted', 'declined', 'cancelled') then p_user else decided_by end,
    decided_at = case when decided_at is null and p_to in ('accepted', 'declined', 'cancelled') then now() else decided_at end,
    completed_at = case when p_to = 'completed' then now() when p_to = 'accepted' then null else completed_at end
  where id = p_o.id;
  perform private.write_audit(
    p_o.organisation_id, v_actor_type, p_user::text, 'order.status_changed', 'review_order', p_o.id::text, p_reason,
    jsonb_build_object('status', p_o.status), jsonb_build_object('status', p_to), null, 'orders'
  );
  perform private.publish_event(
    p_o.organisation_id, 'order.status_changed', 'review_order', p_o.id,
    jsonb_build_object('business_id', p_o.business_id, 'order_number', p_o.order_number, 'from', p_o.status, 'to', p_to),
    'order.status_changed:' || p_o.id::text || ':' || p_to || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    v_actor_type, p_user::text, 'orders', null, null, null, null, p_o.is_synthetic
  );
end;
$$;

-- Completes an order once every approved review has Google's decision and every invoice is settled.
create function private.complete_order_if_done(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  if not found or v_o.status <> 'accepted' then
    return false;
  end if;
  if exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.status in ('pending', 'approved', 'reported'))
     or exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.status = 'removed' and i.invoice_id is null)
     or exists (select 1 from public.invoices v where v.order_id = v_o.id
                and v.status in ('draft', 'issued', 'sent', 'partially_paid', 'overdue', 'disputed')) then
    return false;
  end if;
  perform private.review_order_moved(v_o, 'completed', null, 'Google decided every review and every invoice is settled.');
  return true;
end;
$$;

-- The conversation order emails go in: the customer's address at the business.
create function private.order_conversation(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_id uuid;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  select c.id into v_id from public.conversations c
  where c.business_id = v_o.business_id and c.contact_address = v_o.contact_email and c.is_test = v_o.is_test
  order by c.created_at desc limit 1;
  if v_id is null then
    insert into public.conversations (organisation_id, business_id, contact_id, contact_address, subject, is_test, is_synthetic)
    values (v_o.organisation_id, v_o.business_id, v_o.contact_id, v_o.contact_email, 'Order ' || v_o.order_label,
            v_o.is_test, v_o.is_synthetic)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- Queues an order email (confirmation, invoice or reminder) from the newest approved template of the category,
-- through the normal send gates. Raises 23514 when no approved sending identity or template exists.
create function private.queue_order_email(p_order_id uuid, p_category text, p_invoice_id uuid, p_reminder_kind text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_identity uuid;
  v_version uuid;
  v_conversation uuid;
  v_seq int;
  v_msg uuid;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  select s.id into v_identity from public.sending_identities s
  where s.organisation_id = v_o.organisation_id and s.status = 'approved'
  order by s.state_entered_at desc limit 1;
  if v_identity is null then
    raise exception 'Approve a sending identity first; order emails are sent from it.' using errcode = '23514';
  end if;
  select v.id into v_version from public.email_template_versions v
  join public.email_templates t on t.id = v.template_id
  where t.organisation_id = v_o.organisation_id and t.category = p_category and v.status = 'approved'
  order by v.approved_at desc nulls last limit 1;
  if v_version is null then
    raise exception 'Approve a "%" email template first; order emails are sent only from approved templates.',
      replace(p_category, '_', ' ') using errcode = '23514';
  end if;
  v_conversation := private.order_conversation(v_o.id);
  select count(*) into v_seq from public.email_messages m
  where m.order_id = v_o.id and m.invoice_id is not distinct from p_invoice_id and m.reminder_kind is not distinct from p_reminder_kind;
  insert into public.email_messages (organisation_id, kind, conversation_id, business_id, contact_id, sending_identity_id,
    template_version_id, to_address, to_name, idempotency_key, created_by, origin, invoice_id, reminder_kind, order_id,
    is_test, is_synthetic)
  values (v_o.organisation_id, 'reply', v_conversation, v_o.business_id, v_o.contact_id, v_identity, v_version,
    v_o.contact_email, v_o.contact_name,
    'order:' || v_o.id::text || ':' || p_category || ':' || coalesce(p_invoice_id::text, '-') || ':'
      || coalesce(p_reminder_kind, '-') || ':' || (v_seq + 1)::text,
    p_actor, 'system', p_invoice_id, p_reminder_kind, v_o.id, v_o.is_test, v_o.is_synthetic)
  returning id into v_msg;
  perform private.enqueue_email_send(v_msg, 'order');
  return v_msg;
end;
$$;

-- Sends the order confirmation; when it cannot go, staff see why instead of the order failing.
create function private.send_order_confirmation(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  begin
    perform private.queue_order_email(v_o.id, 'order_confirmation', null, null, null);
  exception when sqlstate '23514' then
    perform private.raise_exception_record(v_o.organisation_id, 'orders.confirmation_not_sent', 'warning',
      'The confirmation of ' || v_o.order_label || ' was not sent', left(sqlerrm, 500),
      jsonb_build_object('order_id', v_o.id), 'review_order', v_o.id, 'confirmation_not_sent:' || v_o.id::text, null);
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Internals: invoices for orders
-- -----------------------------------------------------------------------------

-- Drafts an invoice for the order's removed reviews that are on no live invoice. Null when there is nothing to bill.
-- A test order is never billed once the organisation is live.
create function private.create_invoice_for_order(p_order_id uuid, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_b public.businesses%rowtype;
  v_items uuid[];
  v_n int;
  v_sub bigint;
  v_gst bigint;
  v_terms int;
  v_id uuid;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  if not found or v_o.status not in ('accepted', 'completed') then
    return null;
  end if;
  if v_o.is_test and private.org_is_live(v_o.organisation_id) then
    return null;
  end if;
  select coalesce(array_agg(i.id order by i.outcome_at, i.id), '{}') into v_items
  from public.review_order_items i where i.order_id = v_o.id and i.status = 'removed' and i.invoice_id is null;
  v_n := cardinality(v_items);
  if v_n = 0 then
    return null;
  end if;
  select * into v_b from public.businesses b where b.id = v_o.business_id;
  v_sub := v_n * v_o.unit_price_cents;
  v_gst := private.bps_of(v_sub, v_o.gst_rate_bps);
  v_terms := least(greatest(coalesce((private.get_setting(v_o.organisation_id, 'billing.payment_terms_days') #>> '{}')::int, 7), 1), 90);
  insert into public.invoices (organisation_id, order_id, business_id, title, payment_terms_days, customer,
                               service_description, subtotal_cents, gst_rate_bps, gst_cents, total_cents, created_by, is_synthetic)
  values (v_o.organisation_id, v_o.id, v_o.business_id, case when v_o.gst_rate_bps > 0 then 'Tax invoice' else 'Invoice' end,
          v_terms,
          jsonb_build_object('name', coalesce(v_o.billing ->> 'name', v_b.display_name), 'contact_name', v_o.contact_name,
                             'email', v_o.contact_email, 'phone', v_o.contact_phone, 'address', v_o.billing, 'abn', v_o.abn),
          'Removal of Google reviews under order ' || v_o.order_label || ' (charged only for removed reviews).',
          v_sub, v_o.gst_rate_bps, v_gst, v_sub + v_gst, p_actor, v_o.is_synthetic)
  returning id into v_id;
  insert into public.invoice_lines (organisation_id, invoice_id, order_item_id, description, unit_price_cents, line_amount_cents)
  select v_o.organisation_id, v_id, i.id,
         left('Removed review by ' || coalesce(i.author_label, 'an anonymous reviewer') || ' (' || i.rating || ' star, '
              || to_char(i.published_at, 'DD Mon YYYY') || '), removed ' || to_char(i.outcome_at, 'DD Mon YYYY'), 300),
         v_o.unit_price_cents, v_o.unit_price_cents
  from public.review_order_items i where i.id = any (v_items);
  update public.review_order_items set invoice_id = v_id where id = any (v_items);
  perform private.publish_event(v_o.organisation_id, 'invoice.created', 'invoice', v_id,
    jsonb_build_object('business_id', v_o.business_id, 'order_id', v_o.id, 'lines', v_n, 'total_cents', v_sub + v_gst),
    'invoice.created:' || v_id::text, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'billing', null, null, null, null, v_o.is_synthetic);
  return v_id;
end;
$$;

-- Invoices and reminders go to the order's customer.
create or replace function private.queue_invoice_email(p_invoice_id uuid, p_category text, p_reminder_kind text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i public.invoices%rowtype;
  v_msg uuid;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id;
  if v_i.order_id is null then
    raise exception 'This invoice has no order to send it to.' using errcode = '23514';
  end if;
  v_msg := private.queue_order_email(v_i.order_id, p_category, v_i.id, p_reminder_kind, p_actor);
  update public.invoices set last_message_id = v_msg where id = v_i.id;
  return v_msg;
end;
$$;

-- Numbers the invoice (INV-<year>-<number>), fixes its payment reference, dates and bank details, then sends it.
create or replace function private.issue_invoice(p_invoice_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i public.invoices%rowtype;
  v_b public.banking_details%rowtype;
  v_n int;
  v_prefix text;
  v_today date;
  v_label text;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id for update;
  if v_i.status <> 'draft' then
    raise exception 'Only a draft invoice can be issued.' using errcode = '23514';
  end if;
  select * into v_b from public.banking_details b where b.organisation_id = v_i.organisation_id and b.status = 'active';
  if not found then
    raise exception 'Set up and approve the company bank details before issuing invoices.' using errcode = '23514';
  end if;
  v_prefix := coalesce(private.get_setting(v_i.organisation_id, 'billing.payment_reference_prefix') #>> '{}', 'RIQ');
  if v_prefix !~ '^[A-Z]{2,6}$' then
    raise exception 'The payment reference prefix must be 2 to 6 capital letters.' using errcode = '22023';
  end if;
  insert into public.invoice_counters (organisation_id, last_number) values (v_i.organisation_id, 0) on conflict do nothing;
  update public.invoice_counters set last_number = last_number + 1 where organisation_id = v_i.organisation_id
  returning last_number into v_n;
  v_today := private.org_today(v_i.organisation_id);
  v_label := 'INV-' || to_char(v_today, 'YYYY') || '-' || lpad(v_n::text, 3, '0');
  update public.invoices set invoice_number = v_n, number_label = v_label,
    payment_reference = private.payment_reference(v_prefix, v_n), banking_details_id = v_b.id,
    bank_details = jsonb_build_object('bank_name', v_b.bank_name, 'account_name', v_b.account_name, 'bsb', v_b.bsb,
      'account_number', v_b.account_number, 'payment_instructions', v_b.payment_instructions,
      'business_name', v_b.business_name, 'abn', v_b.abn, 'business_address', v_b.business_address),
    issue_date = v_today, due_date = v_today + v_i.payment_terms_days, issued_by = p_actor
  where id = v_i.id;
  perform private.set_invoice_status(v_i.id, 'issued', 'Issued.', case when p_actor is null then 'system' else 'user' end, p_actor::text);
  begin
    perform private.queue_invoice_email(v_i.id, 'payment_request', null, p_actor);
  exception when sqlstate '23514' then
    perform private.raise_exception_record(v_i.organisation_id, 'billing.invoice_not_sent', 'warning',
      'Invoice ' || v_label || ' is issued but not sent', left(sqlerrm, 500),
      jsonb_build_object('invoice_id', v_i.id), 'invoice', v_i.id, 'invoice_not_sent:' || v_i.id::text, null);
  end;
end;
$$;

-- Recomputes what an invoice has been paid and moves its status. A paid invoice may complete its order.
create or replace function private.apply_invoice_payments(p_invoice_id uuid, p_actor_type text, p_actor text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i public.invoices%rowtype;
  v_paid bigint;
  v_target text;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id for update;
  select coalesce(sum(p.amount_cents), 0) into v_paid from public.payment_allocations p where p.invoice_id = v_i.id;
  update public.invoices set paid_cents = v_paid where id = v_i.id;
  if v_i.status in ('draft', 'cancelled', 'written_off', 'disputed') then
    return;
  end if;
  v_target := case when v_paid >= v_i.total_cents then 'paid'
                   when v_paid > 0 then 'partially_paid'
                   when v_i.due_date < private.org_today(v_i.organisation_id) then 'overdue'
                   else 'sent' end;
  if v_target = 'sent' and v_i.status = 'issued' then
    return;
  end if;
  perform private.set_invoice_status(v_i.id, v_target,
    case v_target when 'paid' then 'Paid in full (verified bank transaction).' when 'partially_paid' then 'Part paid.'
         else 'A refund reopened the invoice.' end, p_actor_type, p_actor);
  if v_target = 'paid' and v_i.order_id is not null then
    perform private.complete_order_if_done(v_i.order_id);
  end if;
end;
$$;

-- Hourly: activate approved bank details, draft and issue order invoices, mark overdue, send reminders,
-- complete finished orders.
create or replace function private.billing_hourly()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b record;
  v_i record;
  v_o record;
  v_s jsonb;
  v_today date;
  v_kind text;
  v_rid uuid;
  v_activated int := 0;
  v_drafted int := 0;
  v_issued int := 0;
  v_overdue int := 0;
  v_reminders int := 0;
  v_completed int := 0;
begin
  for v_b in select b.id from public.banking_details b where b.status = 'approved' and b.effective_at <= now() limit 100 loop
    perform private.activate_banking_details(v_b.id);
    v_activated := v_activated + 1;
  end loop;

  -- An invoice per order, a set number of days after its first un-invoiced removal.
  for v_o in
    select i.order_id from public.review_order_items i
    where i.status = 'removed' and i.invoice_id is null
    group by i.order_id, i.organisation_id
    having min(i.outcome_at) <= now() - make_interval(days => least(greatest(coalesce(
      (private.get_setting(i.organisation_id, 'billing.invoice_after_days') #>> '{}')::int, 7), 0), 30))
    limit 200
  loop
    if private.create_invoice_for_order(v_o.order_id, null) is not null then
      v_drafted := v_drafted + 1;
    end if;
  end loop;

  for v_i in
    select i.id from public.invoices i
    where i.status = 'draft' and coalesce((private.get_setting(i.organisation_id, 'billing.auto_issue'))::boolean, true)
      and exists (select 1 from public.banking_details b where b.organisation_id = i.organisation_id and b.status = 'active')
    order by i.created_at limit 100
  loop
    begin
      perform private.issue_invoice(v_i.id, null);
      v_issued := v_issued + 1;
    exception when others then
      perform private.raise_exception_record(i.organisation_id, 'billing.issue_failed', 'warning', 'An invoice could not be issued',
        left(sqlerrm, 500), jsonb_build_object('invoice_id', i.id), 'invoice', i.id, 'issue_failed:' || i.id::text, null)
      from public.invoices i where i.id = v_i.id;
    end;
  end loop;

  for v_i in
    select i.id from public.invoices i
    where i.status in ('issued', 'sent', 'partially_paid') and i.total_cents > i.paid_cents
      and i.due_date < private.org_today(i.organisation_id)
    limit 500
  loop
    perform private.set_invoice_status(v_i.id, 'overdue', 'Past the due date with a balance.', 'system', null);
    v_overdue := v_overdue + 1;
  end loop;

  for v_i in
    select i.* from public.invoices i
    where i.status in ('issued', 'sent', 'partially_paid', 'overdue') and i.total_cents > i.paid_cents
      and not i.reminders_paused and i.payment_arrangement is null
    order by i.due_date limit 200
  loop
    v_s := coalesce(private.get_setting(v_i.organisation_id, 'billing.reminder_schedule'), '{}'::jsonb);
    v_today := private.org_today(v_i.organisation_id);
    -- Only the most advanced reminder that is due; earlier ones that never went are skipped, not sent together.
    v_kind := case
      when v_today >= v_i.due_date + coalesce((v_s ->> 'escalate_after_days')::int, 21) then 'escalation'
      when v_today >= v_i.due_date + coalesce((v_s -> 'overdue_days' ->> 1)::int, 14) then 'overdue_2'
      when v_today >= v_i.due_date + coalesce((v_s -> 'overdue_days' ->> 0)::int, 1) then 'overdue_1'
      when v_today >= v_i.due_date - coalesce((v_s ->> 'before_due_days')::int, 3) and v_today <= v_i.due_date then 'before_due'
    end;
    continue when v_kind is null or exists (select 1 from public.invoice_reminders r where r.invoice_id = v_i.id and r.kind = v_kind);
    insert into public.invoice_reminders (organisation_id, invoice_id, kind, status, detail, is_synthetic)
    select v_i.organisation_id, v_i.id, k, 'skipped', 'Superseded by a later reminder.', v_i.is_synthetic
    from unnest(array['before_due', 'overdue_1', 'overdue_2']) with ordinality as t(k, n)
    where n < array_position(array['before_due', 'overdue_1', 'overdue_2', 'escalation'], v_kind)
    on conflict (invoice_id, kind) do nothing;
    if v_kind = 'escalation' then
      insert into public.invoice_reminders (organisation_id, invoice_id, kind, status, detail, is_synthetic)
      values (v_i.organisation_id, v_i.id, 'escalation', 'escalated', 'Handed to a person.', v_i.is_synthetic);
      perform private.raise_exception_record(v_i.organisation_id, 'billing.payment_escalation', 'warning',
        v_i.number_label || ' needs a person', 'The invoice is well overdue and automated reminders have stopped. Call the customer.',
        jsonb_build_object('invoice_id', v_i.id), 'invoice', v_i.id, 'payment_escalation:' || v_i.id::text, null);
    else
      insert into public.invoice_reminders (organisation_id, invoice_id, kind, is_synthetic)
      values (v_i.organisation_id, v_i.id, v_kind, v_i.is_synthetic) returning id into v_rid;
      perform private.create_job(v_i.organisation_id, 'billing.send_reminder', jsonb_build_object('reminder_id', v_rid),
        'reminder:' || v_rid::text, gen_random_uuid(), null, 0, null, v_i.is_synthetic);
    end if;
    v_reminders := v_reminders + 1;
  end loop;

  for v_o in select o.id from public.review_orders o where o.status = 'accepted' order by o.created_at limit 500 loop
    if private.complete_order_if_done(v_o.id) then
      v_completed := v_completed + 1;
    end if;
  end loop;

  return jsonb_build_object('banking_activated', v_activated, 'drafted', v_drafted, 'issued', v_issued,
                            'overdue', v_overdue, 'reminders', v_reminders, 'orders_completed', v_completed);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. The website (anonymous role, called by the website's server with the
--    publishable key). Exactly six functions: get_order_page, track_order_page,
--    submit_review_order, search_order_businesses, get_order_status and
--    find_order_status. Each validates everything and fails closed.
-- -----------------------------------------------------------------------------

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
  select r.rating, r.review_count into v_rating, v_review_count from private.business_rating_at(v_b.id, null) r;
  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name', v_b.display_name, 'location', nullif(concat_ws(' ', v_b.suburb, v_b.state), ''),
      'rating', v_rating, 'review_count', v_review_count,
      -- Prefills the billing address ("from your Google profile, please check").
      'address', case when v_b.street is not null and v_b.suburb is not null then jsonb_build_object(
                   'line1', v_b.street, 'locality', v_b.suburb, 'state', v_b.state, 'postcode', v_b.postcode) end,
      'phone', v_b.phone_e164),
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
      select jsonb_build_object('number', o.order_number, 'label', o.order_label, 'item_count', o.item_count,
                                'received_at', o.created_at)
      from public.review_orders o
      where o.business_id = v_b.id and o.status in ('received', 'accepted')
      order by o.created_at desc limit 1),
    'is_synthetic', v_b.is_synthetic
  );
end;
$$;

-- Records how far a visitor got on the order page. Tracking, not a decision: no audit or event,
-- nothing personal, stages only move forward, and at most 2,000 new visits an hour per organisation.
create function public.track_order_page(p_business_id uuid, p_visit_id uuid, p_stage text, p_selected int, p_source text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype := private.order_page_business(p_business_id);
  v_stage text := case when p_stage in ('viewed', 'selected', 'details') then p_stage end;
  v_source text := case when p_source in ('email', 'check', 'direct') then p_source else 'direct' end;
  v_stages constant text[] := array['viewed', 'selected', 'details', 'ordered'];
begin
  if v_b.id is null or p_visit_id is null or v_stage is null then
    return;
  end if;
  if not exists (select 1 from public.order_page_visits v where v.id = p_visit_id)
     and (select count(*) from public.order_page_visits v
          where v.organisation_id = v_b.organisation_id and v.first_seen_at > now() - interval '1 hour') >= 2000 then
    return;
  end if;
  insert into public.order_page_visits (id, organisation_id, business_id, source, stage, selected_count, is_test)
  values (p_visit_id, v_b.organisation_id, v_b.id, v_source, v_stage, least(greatest(coalesce(p_selected, 0), 0), 50),
          v_b.is_synthetic or coalesce((select g.execution_mode <> 'live' from public.organisations g
                                        where g.id = v_b.organisation_id), true))
  on conflict (id) do update set
    stage = case when array_position(v_stages, excluded.stage) > array_position(v_stages, public.order_page_visits.stage)
                 then excluded.stage else public.order_page_visits.stage end,
    selected_count = case when excluded.stage in ('selected', 'details') and public.order_page_visits.stage <> 'ordered'
                          then excluded.selected_count else public.order_page_visits.selected_count end,
    view_count = public.order_page_visits.view_count + case when excluded.stage = 'viewed' then 1 else 0 end,
    last_seen_at = now()
  where public.order_page_visits.business_id = excluded.business_id;
end;
$$;

drop function public.submit_review_order(uuid, uuid[], jsonb, uuid, jsonb);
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
  v_billing_in jsonb := case when jsonb_typeof(v_contact -> 'billing') = 'object' then v_contact -> 'billing' else '{}'::jsonb end;
  v_name text := nullif(btrim(coalesce(v_contact ->> 'name', '')), '');
  v_email text := private.normalise_email(v_contact ->> 'email');
  v_phone text := nullif(btrim(coalesce(v_contact ->> 'phone', '')), '');
  v_abn text := nullif(regexp_replace(coalesce(v_contact ->> 'abn', ''), '\s', '', 'g'), '');
  v_billing jsonb;
  v_visit uuid := private.try_uuid(v_client ->> 'visit_id');
  v_ids uuid[];
  v_found int;
  v_existing public.review_orders%rowtype;
  v_o public.review_orders%rowtype;
  v_number int;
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
    return jsonb_build_object('order_number', v_existing.order_number, 'order_label', v_existing.order_label,
                              'item_count', v_existing.item_count, 'status_token', v_existing.status_token,
                              'duplicate', true, 'is_test', v_existing.is_test);
  end if;

  if v_name is null or char_length(v_name) not between 2 and 120 then
    raise exception 'Enter your first and last name.' using errcode = '22023';
  end if;
  if v_email is null then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if v_phone is null or v_phone !~ '^[0-9 +()-]{6,30}$' or char_length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 6 then
    raise exception 'Enter a valid phone number.' using errcode = '22023';
  end if;
  v_billing := jsonb_build_object(
    'name', nullif(btrim(coalesce(v_billing_in ->> 'name', '')), ''),
    'line1', nullif(btrim(coalesce(v_billing_in ->> 'line1', '')), ''),
    'locality', nullif(btrim(coalesce(v_billing_in ->> 'locality', '')), ''),
    'state', upper(nullif(btrim(coalesce(v_billing_in ->> 'state', '')), '')),
    'postcode', nullif(btrim(coalesce(v_billing_in ->> 'postcode', '')), ''));
  if coalesce(char_length(v_billing ->> 'name'), 0) not between 2 and 200
     or coalesce(char_length(v_billing ->> 'line1'), 0) not between 2 and 200
     or coalesce(char_length(v_billing ->> 'locality'), 0) not between 2 and 100
     or coalesce(v_billing ->> 'state', '') not in ('NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT')
     or coalesce(v_billing ->> 'postcode', '') !~ '^[0-9]{4}$' then
    raise exception 'Check the billing address: name, street, suburb, state and a 4-digit postcode.' using errcode = '22023';
  end if;
  if v_abn is not null and (v_abn !~ '^[0-9]{11}$' or not private.is_valid_abn(v_abn)) then
    raise exception 'That ABN is not valid. Check it, or leave it empty.' using errcode = '22023';
  end if;
  if (v_contact -> 'authority_confirmed') is distinct from 'true'::jsonb then
    raise exception 'Confirm that you are authorised to act for this business.' using errcode = '22023';
  end if;
  if (v_contact -> 'terms_accepted') is distinct from 'true'::jsonb then
    raise exception 'Grant the authorisation and accept the terms to place the order.' using errcode = '22023';
  end if;

  v_ids := array(select distinct x from unnest(coalesce(p_review_ids, '{}'::uuid[])) x where x is not null);
  if cardinality(v_ids) = 0 then
    raise exception 'Select at least one review.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'Select at most 50 reviews in one order.' using errcode = '22023';
  end if;

  -- Flood limits (fail closed).
  if (select count(*) from public.review_orders o where o.business_id = v_b.id and o.status = 'received') >= 3 then
    raise exception 'We are already checking orders for this business. We will be in touch soon.' using errcode = '23514';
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
  -- Supplied by the customer for the order: no marketing consent is recorded or implied.
  if not v_test then
    insert into public.business_contacts (
      organisation_id, business_id, kind, value, display_name, source, source_detail, is_synthetic
    ) values (
      v_b.organisation_id, v_b.id, 'email', v_email, v_name, 'customer_supplied', 'Website order', false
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

  v_number := coalesce((select max(o.order_number) + 1 from public.review_orders o where o.organisation_id = v_b.organisation_id), 1);
  insert into public.review_orders (
    organisation_id, order_number, order_label, status_token, business_id, contact_name, contact_email, contact_phone,
    billing, abn, authority_confirmed, terms_accepted_at, contact_id, pricing_version_id, unit_price_cents, gst_rate_bps,
    item_count, idempotency_key, client_ip, client_user_agent, visit_id, is_test, is_synthetic
  ) values (
    v_b.organisation_id, v_number,
    'ORD' || to_char(private.org_today(v_b.organisation_id), 'YYYY') || '-' || lpad(v_number::text, 3, '0'),
    replace(gen_random_uuid()::text, '-', ''),
    v_b.id, v_name, v_email, v_phone, v_billing, v_abn, true, now(), v_contact_id, v_p.id,
    private.order_unit_price(v_p, v_b.industry_key), case when v_p.gst_registered then v_p.gst_rate_bps else 0 end,
    cardinality(v_ids), p_idempotency_key,
    left(nullif(btrim(coalesce(v_client ->> 'ip', '')), ''), 100),
    left(nullif(btrim(coalesce(v_client ->> 'user_agent', '')), ''), 500),
    v_visit, v_test, v_b.is_synthetic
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

  if v_visit is not null then
    update public.order_page_visits set stage = 'ordered', order_id = v_o.id, selected_count = least(v_o.item_count, 50),
      last_seen_at = now()
    where id = v_visit and business_id = v_b.id;
  end if;

  -- An order is a reply: the business's sequence stops (a test order stops only test sequences).
  for v_e in select e.id from public.campaign_enrolments e
             where e.business_id = v_b.id and e.status = 'active' and (not v_test or e.is_test) loop
    perform private.stop_enrolment(v_e, 'replied', 'webhook', 'website');
  end loop;

  perform private.write_audit(
    v_b.organisation_id, 'webhook', 'website', 'order.received', 'review_order', v_o.id::text, null, null,
    jsonb_build_object('order_number', v_o.order_number, 'order_label', v_o.order_label, 'business_id', v_b.id,
                       'item_count', v_o.item_count, 'flagged_count', v_flagged, 'is_test', v_test),
    null, 'orders'
  );
  perform private.publish_event(
    v_b.organisation_id, 'order.received', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_b.id, 'order_number', v_o.order_number, 'item_count', v_o.item_count,
                       'flagged_count', v_flagged, 'is_test', v_test),
    'order.received:' || v_o.id::text, 'webhook', 'website', 'orders', null, null, null, null, v_b.is_synthetic
  );
  perform private.send_order_confirmation(v_o.id);

  return jsonb_build_object('order_number', v_o.order_number, 'order_label', v_o.order_label, 'item_count', v_o.item_count,
                            'status_token', v_o.status_token, 'duplicate', false, 'is_test', v_test);
end;
$$;

-- The free check: businesses whose name (and suburb, state or postcode) contain every word typed.
create function public.search_order_businesses(p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_words text[];
  v_norm text;
begin
  if char_length(v_q) not between 2 and 100 then
    return '[]'::jsonb;
  end if;
  v_words := array(select w from unnest(regexp_split_to_array(regexp_replace(v_q, '[^a-z0-9& ]', ' ', 'g'), '\s+')) w
                   where char_length(w) >= 2 limit 8);
  if cardinality(v_words) = 0 then
    return '[]'::jsonb;
  end if;
  v_norm := coalesce(private.normalise_business_name(p_query), v_q);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'name', x.display_name, 'location', x.location, 'rating', r.rating, 'review_count', r.review_count,
             'negative_count', (select count(*) from public.review_cache c
                                where c.business_id = x.id and c.rating <= 3 and c.retain_until > now()
                                  and c.last_observation = 'returned'))
           order by x.rank desc, x.display_name)
    from (
      select b.id, b.display_name, nullif(concat_ws(' ', b.suburb, b.state), '') as location,
             extensions.similarity(b.normalised_name, v_norm) as rank
      from public.businesses b
      join public.order_page_settings s on s.organisation_id = b.organisation_id and s.enabled
      where b.status = 'active'
        and (select bool_and(position(w in lower(concat_ws(' ', b.display_name, b.suburb, b.state, b.postcode))) > 0)
             from unnest(v_words) w)
      order by rank desc, b.display_name
      limit 8
    ) x
    left join lateral private.business_rating_at(x.id, null) r on true
  ), '[]'::jsonb);
end;
$$;

-- The customer's status page.
create function public.get_order_status(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_b public.businesses%rowtype;
  v_rating numeric;
  v_count int;
  v_rating_then numeric;
  v_count_then int;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{32}$' then
    return null;
  end if;
  select * into v_o from public.review_orders o where o.status_token = p_token;
  if not found then
    return null;
  end if;
  select * into v_b from public.businesses b where b.id = v_o.business_id;
  select r.rating, r.review_count into v_rating, v_count from private.business_rating_at(v_b.id, null) r;
  select r.rating, r.review_count into v_rating_then, v_count_then from private.business_rating_at(v_b.id, v_o.created_at) r;
  return jsonb_build_object(
    'order', jsonb_build_object(
      'label', v_o.order_label,
      'status', case v_o.status when 'completed' then 'completed' when 'cancelled' then 'cancelled'
                                when 'declined' then 'declined' else 'in_progress' end,
      'created_at', v_o.created_at, 'contact_name', v_o.contact_name, 'contact_email', v_o.contact_email,
      'billing', v_o.billing, 'abn', v_o.abn, 'authorized_at', v_o.created_at,
      'terms_accepted_at', coalesce(v_o.terms_accepted_at, v_o.created_at), 'is_test', v_o.is_test),
    'business', jsonb_build_object(
      'id', v_b.id, 'name', v_b.display_name, 'location', nullif(concat_ws(' ', v_b.suburb, v_b.state), ''),
      'rating', v_rating, 'review_count', v_count, 'rating_at_order', v_rating_then, 'review_count_at_order', v_count_then),
    'progress', (
      select jsonb_build_object(
        'ordered_at', v_o.created_at,
        'approved', count(*) filter (where i.status in ('approved', 'reported', 'removed', 'stays_online')),
        'reported', count(*) filter (where i.status in ('reported', 'removed', 'stays_online')),
        'first_reported_at', min(i.reported_at),
        'decided', count(*) filter (where i.status in ('removed', 'stays_online')),
        'removed', count(*) filter (where i.status = 'removed'),
        'stays_online', count(*) filter (where i.status = 'stays_online'),
        'last_invoice_at', (select max(v.issue_date) from public.invoices v
                            where v.order_id = v_o.id and v.status not in ('draft', 'cancelled')))
      from public.review_order_items i where i.order_id = v_o.id),
    'items', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'author', i.author_label, 'rating', i.rating, 'text', c.review_text, 'published_at', i.published_at,
          'status', i.status, 'reported_at', i.reported_at, 'decided_at', i.outcome_at,
          'charge_cents', case when i.status = 'removed' then v_o.unit_price_cents else 0 end)
        order by i.published_at desc, i.id), '[]'::jsonb)
      from public.review_order_items i
      left join public.review_cache c on c.id = i.review_id and c.retain_until > now()
      where i.order_id = v_o.id),
    'price', jsonb_build_object(
      'unit_price_cents', v_o.unit_price_cents, 'currency', 'AUD', 'gst_registered', v_o.gst_rate_bps > 0,
      'gst_rate_bps', v_o.gst_rate_bps,
      'invoice_after_days', coalesce((private.get_setting(v_o.organisation_id, 'billing.invoice_after_days') #>> '{}')::int, 7),
      'payment_terms_days', coalesce((private.get_setting(v_o.organisation_id, 'billing.payment_terms_days') #>> '{}')::int, 7)),
    'cost_so_far_cents', (select count(*) * v_o.unit_price_cents + private.bps_of(count(*) * v_o.unit_price_cents, v_o.gst_rate_bps)
                          from public.review_order_items i where i.order_id = v_o.id and i.status = 'removed'),
    'invoices', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'label', v.number_label, 'issue_date', v.issue_date, 'due_date', v.due_date, 'total_cents', v.total_cents,
          'paid_cents', v.paid_cents,
          'status', case when v.status = 'paid' then 'paid' when v.status = 'cancelled' then 'cancelled'
                         when v.status = 'overdue' then 'overdue' else 'issued' end)
        order by v.issue_date, v.number_label), '[]'::jsonb)
      from public.invoices v where v.order_id = v_o.id and v.status not in ('draft', 'written_off')),
    'more_negative_reviews', (
      select count(*) from public.review_cache c
      where c.business_id = v_b.id and c.rating <= 3 and c.retain_until > now() and c.last_observation = 'returned'
        and not private.review_already_ordered(c.id))
  );
end;
$$;

-- "Check order status": the order number and the email it was placed with give the status link.
create table public.order_status_lookups (
  id bigint generated always as identity primary key,
  matched boolean not null,
  looked_up_at timestamptz not null default now()
);
create index order_status_lookups_at_idx on public.order_status_lookups (looked_up_at);
comment on table public.order_status_lookups is 'Attempts to find an order''s status link; limits guessing (no personal data).';

create function public.find_order_status(p_order_label text, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := upper(regexp_replace(coalesce(p_order_label, ''), '\s', '', 'g'));
  v_email text := private.normalise_email(p_email);
  v_token text;
begin
  if (select count(*) from public.order_status_lookups l
      where not l.matched and l.looked_up_at > now() - interval '1 hour') >= 100 then
    raise exception 'Too many attempts. Please try again later or use the link in your confirmation email.' using errcode = '23514';
  end if;
  if v_label ~ '^ORD[0-9]{4}-[0-9]{3,}$' and v_email is not null then
    select o.status_token into v_token from public.review_orders o
    where o.order_label = v_label and o.contact_email = v_email
    order by o.created_at desc limit 1;
  end if;
  insert into public.order_status_lookups (matched) values (v_token is not null);
  if v_token is null then
    return null;
  end if;
  return jsonb_build_object('status_token', v_token);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Staff: decide each review, report to Google, record Google's decision
-- -----------------------------------------------------------------------------
drop function public.decide_order_item(uuid, text, text);
drop function public.close_review_order(uuid, text, text);
drop function private.order_review_acceptable(uuid);

-- p_decision: approve (with the policy the review breaches; a low rating alone is never grounds),
-- decline (with a reason) or pending (undo, before the review is reported).
create function public.decide_order_item(p_item_id uuid, p_decision text, p_policy_key text, p_reason text)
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
  v_policy text := nullif(btrim(coalesce(p_policy_key, '')), '');
  v_to text := case p_decision when 'approve' then 'approved' when 'decline' then 'declined' when 'pending' then 'pending' end;
begin
  select * into v_i from public.review_order_items i where i.id = p_item_id;
  if not found then
    raise exception 'Order item not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_i.organisation_id, 'orders.manage');
  select * into v_o from public.review_orders o where o.id = v_i.order_id for update;
  select * into v_i from public.review_order_items i where i.id = p_item_id for update;
  if v_o.status not in ('received', 'accepted') then
    raise exception 'This order is closed; its reviews can no longer be changed.' using errcode = '23514';
  end if;
  if v_to is null then
    raise exception 'Choose approve, decline or undecided.' using errcode = '22023';
  end if;
  if v_i.status not in ('pending', 'approved', 'declined') then
    raise exception 'This review is already reported to Google.' using errcode = '23514';
  end if;
  if v_to = 'approved' and (v_policy is null or private.classification_eligibility(v_policy) is distinct from 'potentially_eligible') then
    raise exception 'Choose the Google policy the review breaches. A low rating alone is never grounds.' using errcode = '22023';
  end if;
  if v_to = 'declined' and (v_reason is null or char_length(v_reason) not between 3 and 500) then
    raise exception 'Say why the review is declined (3 to 500 characters).' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  update public.review_order_items set
    status = v_to,
    policy_key = case when v_to = 'approved' then v_policy end,
    decision_reason = case when v_to = 'pending' then null else v_reason end,
    decided_by = case when v_to = 'pending' then null else v_user end,
    decided_at = case when v_to = 'pending' then null else now() end
  where id = v_i.id;
  perform private.write_audit(
    v_i.organisation_id, 'user', v_user::text, 'order.item_decided', 'review_order', v_o.id::text, v_reason,
    jsonb_build_object('item_id', v_i.id, 'status', v_i.status, 'policy_key', v_i.policy_key),
    jsonb_build_object('item_id', v_i.id, 'status', v_to, 'policy_key', case when v_to = 'approved' then v_policy end),
    null, 'orders'
  );
  perform private.publish_event(
    v_i.organisation_id, 'order.item_decided', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'item_id', v_i.id, 'decision', v_to),
    'order.item_decided:' || v_i.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'orders', null, null, null, null, v_o.is_synthetic
  );
  -- The order is accepted with its first approved review, and declined when every review is declined.
  if v_o.status = 'received' and v_to = 'approved' then
    perform private.review_order_moved(v_o, 'accepted', v_user, 'A review was approved for reporting.');
  elsif v_o.status = 'received' and v_to = 'declined'
        and not exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.status <> 'declined') then
    perform private.review_order_moved(v_o, 'declined', v_user, 'Every review was declined: none breaches a Google policy.');
  end if;
  return jsonb_build_object('item_id', v_i.id, 'status', v_to);
end;
$$;

-- Cancels an order (spam, duplicate or withdrawn) while nothing of it is reported to Google.
create function public.cancel_review_order(p_order_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'orders.manage');
  if v_o.status not in ('received', 'accepted') then
    raise exception 'This order is already closed.' using errcode = '23514';
  end if;
  if v_reason is null or char_length(v_reason) not between 10 and 1000 then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from public.review_order_items i where i.order_id = v_o.id and i.status in ('reported', 'removed', 'stays_online')) then
    raise exception 'Reviews of this order are already reported to Google; it cannot be cancelled.' using errcode = '23514';
  end if;
  perform private.review_order_moved(v_o, 'cancelled', v_user, v_reason);
  return jsonb_build_object('order_id', v_o.id, 'status', 'cancelled');
end;
$$;

-- A person reported approved reviews of an order to Google by hand: the next part of the order.
create function public.record_google_report(p_order_id uuid, p_item_ids uuid[], p_channel text, p_reference text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_ids uuid[] := array(select distinct x from unnest(coalesce(p_item_ids, '{}'::uuid[])) x where x is not null);
  v_ref text := nullif(btrim(coalesce(p_reference, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_part int;
  v_r public.google_reports%rowtype;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'cases.manage');
  if v_o.status <> 'accepted' then
    raise exception 'Only an accepted order can be reported to Google.' using errcode = '23514';
  end if;
  if p_channel is null or p_channel not in ('business_profile', 'maps_report', 'legal_form', 'support') then
    raise exception 'Choose how the reviews were reported.' using errcode = '22023';
  end if;
  if cardinality(v_ids) = 0 then
    raise exception 'Choose the reviews you reported.' using errcode = '22023';
  end if;
  if v_ref is not null and char_length(v_ref) > 200 then
    raise exception 'Keep Google''s reference under 200 characters.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'Keep the note under 1,000 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.review_order_items i where i.id = any (v_ids) and i.order_id = v_o.id and i.status = 'approved')
     <> cardinality(v_ids) then
    raise exception 'Only approved reviews of this order that are not reported yet can be reported.' using errcode = '23514';
  end if;
  v_part := coalesce((select max(r.part) + 1 from public.google_reports r where r.order_id = v_o.id), 1);
  insert into public.google_reports (organisation_id, order_id, part, channel, google_reference, note, reported_by, is_synthetic)
  values (v_o.organisation_id, v_o.id, v_part, p_channel, v_ref, v_note, v_user, v_o.is_synthetic)
  returning * into v_r;
  update public.review_order_items set status = 'reported', report_id = v_r.id, reported_at = v_r.reported_at
  where id = any (v_ids);
  perform private.write_audit(
    v_o.organisation_id, 'user', v_user::text, 'order.reported', 'review_order', v_o.id::text, v_note, null,
    jsonb_build_object('report_id', v_r.id, 'part', v_part, 'channel', p_channel, 'items', cardinality(v_ids),
                       'google_reference', v_ref), null, 'cases'
  );
  perform private.publish_event(
    v_o.organisation_id, 'order.reported', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'report_id', v_r.id, 'part', v_part, 'channel', p_channel,
                       'items', cardinality(v_ids)),
    'order.reported:' || v_r.id::text, 'user', v_user::text, 'cases', null, null, null, null, v_o.is_synthetic
  );
  return jsonb_build_object('report_id', v_r.id, 'part', v_part);
end;
$$;

-- Google's reference often arrives later (by email).
create function public.set_google_reference(p_report_id uuid, p_reference text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.google_reports%rowtype;
  v_user uuid;
  v_ref text := nullif(btrim(coalesce(p_reference, '')), '');
begin
  select * into v_r from public.google_reports r where r.id = p_report_id for update;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_r.organisation_id, 'cases.manage');
  if v_ref is null or char_length(v_ref) > 200 then
    raise exception 'Enter Google''s reference (up to 200 characters).' using errcode = '22023';
  end if;
  update public.google_reports set google_reference = v_ref where id = v_r.id;
  perform private.write_audit(v_r.organisation_id, 'user', v_user::text, 'order.report_reference_set', 'review_order',
    v_r.order_id::text, null, jsonb_build_object('google_reference', v_r.google_reference),
    jsonb_build_object('google_reference', v_ref), null, 'cases');
end;
$$;

-- Google decided a reported review. Removed only on Google's decision or the customer's confirmation of it,
-- never because a review seems to be missing; the note records the evidence.
create function public.record_review_outcome(p_item_id uuid, p_outcome text, p_basis text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i public.review_order_items%rowtype;
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_to text := case p_outcome when 'removed' then 'removed' when 'stays_online' then 'stays_online' end;
begin
  select * into v_i from public.review_order_items i where i.id = p_item_id;
  if not found then
    raise exception 'Order item not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_i.organisation_id, 'cases.verify');
  select * into v_o from public.review_orders o where o.id = v_i.order_id for update;
  select * into v_i from public.review_order_items i where i.id = p_item_id for update;
  if v_to is null then
    raise exception 'Choose removed or stays online.' using errcode = '22023';
  end if;
  if v_i.status <> 'reported' then
    raise exception 'Only a review reported to Google can get Google''s decision.' using errcode = '23514';
  end if;
  if v_to = 'removed' and p_basis not in ('google_decision', 'customer_confirmed') then
    raise exception 'A removal needs Google''s decision or the customer''s confirmation of it. A review that seems to be missing is not enough.'
      using errcode = '22023';
  end if;
  if v_to = 'stays_online' and p_basis not in ('google_decision', 'still_visible') then
    raise exception 'Say how you know the review stays online.' using errcode = '22023';
  end if;
  if v_note is null or char_length(v_note) not between 5 and 1000 then
    raise exception 'Record the evidence: Google''s email, reference or what the customer said (5 to 1,000 characters).'
      using errcode = '22023';
  end if;
  update public.review_order_items set status = v_to, outcome_basis = p_basis, outcome_note = v_note, outcome_by = v_user,
    outcome_at = now()
  where id = v_i.id;
  perform private.write_audit(
    v_i.organisation_id, 'user', v_user::text, 'order.review_outcome', 'review_order', v_o.id::text, v_note,
    jsonb_build_object('item_id', v_i.id, 'status', v_i.status),
    jsonb_build_object('item_id', v_i.id, 'status', v_to, 'basis', p_basis), null, 'cases'
  );
  perform private.publish_event(
    v_i.organisation_id, 'order.review_outcome', 'review_order', v_o.id,
    jsonb_build_object('business_id', v_o.business_id, 'item_id', v_i.id, 'outcome', v_to, 'basis', p_basis),
    'order.review_outcome:' || v_i.id::text, 'user', v_user::text, 'cases', null, null, null, null, v_o.is_synthetic
  );
  perform private.complete_order_if_done(v_o.id);
  return jsonb_build_object('item_id', v_i.id, 'status', v_to);
end;
$$;

-- Invoices the order's removed reviews now instead of waiting for the hourly run; issues it when bank details are active.
create function public.create_order_invoice(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.review_orders%rowtype;
  v_user uuid;
  v_id uuid;
  v_issued boolean := false;
begin
  select * into v_o from public.review_orders o where o.id = p_order_id;
  if not found then
    raise exception 'Order not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_o.organisation_id, 'invoices.manage');
  v_id := private.create_invoice_for_order(v_o.id, v_user);
  if v_id is null then
    raise exception 'Nothing to invoice: no removed review of this order is waiting for an invoice.' using errcode = '23514';
  end if;
  if exists (select 1 from public.banking_details b where b.organisation_id = v_o.organisation_id and b.status = 'active') then
    perform private.issue_invoice(v_id, v_user);
    v_issued := true;
  end if;
  perform private.write_audit(v_o.organisation_id, 'user', v_user::text, 'invoice.created', 'invoice', v_id::text, null, null,
    jsonb_build_object('order_id', v_o.id, 'issued', v_issued), null, 'billing');
  return jsonb_build_object('invoice_id', v_id, 'issued', v_issued);
end;
$$;

-- -----------------------------------------------------------------------------
-- 11. Staff: calls and notes
-- -----------------------------------------------------------------------------
create function public.log_lead_call(p_business_id uuid, p_outcome text, p_note text, p_callback_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
begin
  select * into v_b from public.businesses b where b.id = private.resolve_business(p_business_id);
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'businesses.read');
  if not (private.has_permission(v_b.organisation_id, 'opportunities.manage')
          or private.has_permission(v_b.organisation_id, 'invoices.manage')) then
    raise exception 'You do not have permission to log calls.' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('reached', 'no_answer', 'callback', 'not_interested', 'wrong_number') then
    raise exception 'Choose how the call went.' using errcode = '22023';
  end if;
  if (p_outcome = 'callback') <> (p_callback_at is not null) then
    raise exception 'A callback needs a time; other outcomes do not.' using errcode = '22023';
  end if;
  if p_callback_at is not null and (p_callback_at < now() - interval '1 hour' or p_callback_at > now() + interval '90 days') then
    raise exception 'Choose a callback time within the next 90 days.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'Keep the note under 1,000 characters.' using errcode = '22023';
  end if;
  insert into public.lead_calls (organisation_id, business_id, outcome, note, callback_at, called_by, is_synthetic)
  values (v_b.organisation_id, v_b.id, p_outcome, v_note, p_callback_at, v_user, v_b.is_synthetic)
  returning id into v_id;
  perform private.write_audit(v_b.organisation_id, 'user', v_user::text, 'lead.call_logged', 'business', v_b.id::text, v_note,
    null, jsonb_build_object('call_id', v_id, 'outcome', p_outcome, 'callback_at', p_callback_at), null, 'sales');
  perform private.publish_event(v_b.organisation_id, 'lead.call_logged', 'business', v_b.id,
    jsonb_build_object('call_id', v_id, 'outcome', p_outcome, 'callback', p_callback_at is not null),
    'lead.call_logged:' || v_id::text, 'user', v_user::text, 'sales', null, null, null, null, v_b.is_synthetic);
  return jsonb_build_object('call_id', v_id);
end;
$$;

create function public.add_business_note(p_business_id uuid, p_body text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_id uuid;
begin
  select * into v_b from public.businesses b where b.id = private.resolve_business(p_business_id);
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'businesses.read');
  if not (private.has_permission(v_b.organisation_id, 'opportunities.manage')
          or private.has_permission(v_b.organisation_id, 'orders.manage')
          or private.has_permission(v_b.organisation_id, 'invoices.manage')) then
    raise exception 'You do not have permission to add notes.' using errcode = '42501';
  end if;
  if v_body is null or char_length(v_body) > 2000 then
    raise exception 'Write a note of up to 2,000 characters.' using errcode = '22023';
  end if;
  insert into public.business_notes (organisation_id, business_id, body, created_by, is_synthetic)
  values (v_b.organisation_id, v_b.id, v_body, v_user, v_b.is_synthetic)
  returning id into v_id;
  perform private.write_audit(v_b.organisation_id, 'user', v_user::text, 'business.note_added', 'business', v_b.id::text, null,
    null, jsonb_build_object('note_id', v_id), null, 'sales');
  perform private.publish_event(v_b.organisation_id, 'business.note_added', 'business', v_b.id,
    jsonb_build_object('note_id', v_id), 'business.note_added:' || v_id::text, 'user', v_user::text, 'sales',
    null, null, null, null, v_b.is_synthetic);
  return jsonb_build_object('note_id', v_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- 12. Staff: invoices without agreements or cases
-- -----------------------------------------------------------------------------
create or replace function public.update_invoice(p_invoice_id uuid, p_action text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_perm text := case p_action when 'cancel' then 'invoices.cancel' when 'write_off' then 'invoices.write_off' else 'invoices.manage' end;
  v_i public.invoices%rowtype := private.lock_invoice(p_invoice_id, v_perm);
  v_user uuid := (select auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
  v_o public.review_orders%rowtype;
begin
  if p_action not in ('issue', 'send', 'dispute', 'resolve_dispute', 'pause_reminders', 'resume_reminders', 'record_arrangement',
                      'clear_arrangement', 'cancel', 'write_off') then
    raise exception 'Unknown invoice action.' using errcode = '22023';
  end if;
  if p_action in ('dispute', 'resolve_dispute', 'pause_reminders', 'record_arrangement', 'cancel', 'write_off')
     and coalesce(char_length(v_reason), 0) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  if p_action = 'issue' then
    perform private.issue_invoice(v_i.id, v_user);
  elsif p_action = 'send' then
    if v_i.status not in ('issued', 'sent', 'partially_paid', 'overdue') then
      raise exception 'Only an issued, unpaid invoice can be sent.' using errcode = '23514';
    end if;
    perform private.queue_invoice_email(v_i.id, 'payment_request', null, v_user);
  elsif p_action = 'dispute' then
    if v_i.status not in ('issued', 'sent', 'partially_paid', 'overdue') then
      raise exception 'This invoice cannot be disputed.' using errcode = '23514';
    end if;
    perform private.set_invoice_status(v_i.id, 'disputed', v_reason, 'user', v_user::text);
  elsif p_action = 'resolve_dispute' then
    if v_i.status <> 'disputed' then
      raise exception 'The invoice is not disputed.' using errcode = '23514';
    end if;
    perform private.set_invoice_status(v_i.id,
      case when v_i.due_date < private.org_today(v_i.organisation_id) then 'overdue' else 'sent' end, v_reason, 'user', v_user::text);
    perform private.apply_invoice_payments(v_i.id, 'user', v_user::text);
  elsif p_action = 'pause_reminders' then
    update public.invoices set reminders_paused = true, reminders_paused_reason = v_reason where id = v_i.id;
  elsif p_action = 'resume_reminders' then
    update public.invoices set reminders_paused = false, reminders_paused_reason = null where id = v_i.id;
  elsif p_action = 'record_arrangement' then
    update public.invoices set payment_arrangement = v_reason where id = v_i.id;
  elsif p_action = 'clear_arrangement' then
    update public.invoices set payment_arrangement = null where id = v_i.id;
  elsif p_action = 'cancel' then
    if v_i.status not in ('draft', 'issued', 'disputed') then
      raise exception 'Only a draft, issued or disputed invoice can be cancelled.' using errcode = '23514';
    end if;
    if v_i.paid_cents <> 0 then
      raise exception 'Payments are allocated to this invoice; refund or reallocate them first.' using errcode = '23514';
    end if;
    perform private.set_invoice_status(v_i.id, 'cancelled', v_reason, 'user', v_user::text);
    -- Its removed reviews can be invoiced again, and a completed order is open again.
    update public.invoice_lines set released = true where invoice_id = v_i.id;
    update public.review_order_items set invoice_id = null where invoice_id = v_i.id;
    select * into v_o from public.review_orders o where o.id = v_i.order_id for update;
    if v_o.status = 'completed' then
      perform private.review_order_moved(v_o, 'accepted', v_user, 'Invoice ' || coalesce(v_i.number_label, 'draft') || ' was cancelled.');
    end if;
  elsif p_action = 'write_off' then
    if v_i.status not in ('overdue', 'disputed') then
      raise exception 'Only an overdue or disputed invoice can be written off.' using errcode = '23514';
    end if;
    perform private.set_invoice_status(v_i.id, 'written_off', v_reason, 'user', v_user::text);
    if v_i.order_id is not null then
      perform private.complete_order_if_done(v_i.order_id);
    end if;
  end if;
  perform private.write_audit(v_i.organisation_id, 'user', v_user::text, 'invoice.' || p_action, 'invoice', v_i.id::text,
                              v_reason, jsonb_build_object('status', v_i.status), null, null, 'billing');
end;
$$;

create or replace function public.get_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_i public.invoices%rowtype;
  v_pay boolean;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id;
  if not found then
    raise exception 'Invoice not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_i.organisation_id, 'invoices.read');
  v_pay := private.has_permission(v_i.organisation_id, 'payments.read');
  return jsonb_build_object(
    'invoice', to_jsonb(v_i) - 'organisation_id',
    'business', private.business_summary(v_i.business_id),
    'order_label', (select o.order_label from public.review_orders o where o.id = v_i.order_id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'order_item_id', l.order_item_id,
                'description', l.description, 'quantity', l.quantity, 'unit_price_cents', l.unit_price_cents,
                'line_amount_cents', l.line_amount_cents, 'released', l.released) order by l.created_at, l.id), '[]'::jsonb)
              from public.invoice_lines l where l.invoice_id = v_i.id),
    'payments', case when v_pay then (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'amount_cents', p.amount_cents,
                'method', p.method, 'created_at', p.created_at, 'transaction_id', t.id, 'transaction_date', t.transaction_date,
                'source', t.source, 'reference', t.reference, 'evidence_reference', t.evidence_reference) order by p.created_at), '[]'::jsonb)
              from public.payment_allocations p join public.bank_transactions t on t.id = p.transaction_id
              where p.invoice_id = v_i.id) else '[]'::jsonb end,
    'reminders', (select coalesce(jsonb_agg(jsonb_build_object('kind', r.kind, 'status', r.status, 'detail', r.detail,
                    'created_at', r.created_at) order by r.created_at), '[]'::jsonb)
                  from public.invoice_reminders r where r.invoice_id = v_i.id),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'status', m.status, 'reminder_kind', m.reminder_kind,
                   'to_address', m.to_address, 'created_at', m.created_at, 'sent_at', m.sent_at) order by m.created_at), '[]'::jsonb)
                 from public.email_messages m where m.invoice_id = v_i.id)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 13. Email variables: the order's number and the customer's status link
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
               'account_number', 'payment_reference', 'company_name', 'sender_name', 'unsubscribe_url', 'order_url',
               'order_number', 'status_url'];
$$;

drop function private.template_variables_for(uuid, uuid, uuid, uuid);
create function private.template_variables_for(
  p_business_id uuid,
  p_contact_id uuid,
  p_identity_id uuid,
  p_invoice_id uuid,
  p_order_id uuid default null
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'business_name', b.display_name,
    'contact_name', coalesce(c.display_name, o.contact_name),
    'business_location', nullif(concat_ws(' ', b.suburb, b.state), ''),
    'business_category', (select ind.name from public.industries ind where ind.key = b.industry_key),
    'eligible_review_count', (select nullif(x.confirmed_count, 0)::text from public.business_review_indicators x
                              where x.business_id = b.id),
    'verified_review_reference', null, 'review_assessment', null,
    'quoted_price', null,
    'agreed_price', coalesce(
      (select private.format_aud(l.unit_price_cents) from public.invoice_lines l where l.invoice_id = i.id order by l.created_at limit 1),
      case when o.id is not null then private.format_aud(o.unit_price_cents) end),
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
    'order_url', (select s.base_url || '/order/' || b.id::text || '?s=e' from public.order_page_settings s
                  where s.organisation_id = b.organisation_id and s.enabled and b.status = 'active'),
    'order_number', o.order_label,
    'status_url', (select s.base_url || '/status/' || o.status_token from public.order_page_settings s
                   where s.organisation_id = o.organisation_id and s.base_url is not null and o.id is not null)
  )
  from (select 1) as one
  left join public.businesses b on b.id = p_business_id
  left join public.business_contacts c on c.id = p_contact_id
  left join public.invoices i on i.id = p_invoice_id
  left join public.review_orders o on o.id = coalesce(p_order_id, i.order_id)
  left join public.sending_identities si on si.id = p_identity_id;
$$;

create or replace function private.email_render_variables(p_message_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.template_variables_for(m.business_id, m.contact_id, m.sending_identity_id, m.invoice_id, m.order_id)
  from public.email_messages m
  join public.sending_identities si on si.id = m.sending_identity_id
  where m.id = p_message_id;
$$;

-- -----------------------------------------------------------------------------
-- 14. Functions that referred to the removed modules
-- -----------------------------------------------------------------------------

-- A business's stage in the flow, newest first: paid, customer, ordered, visited, replied, contacted, none.
create or replace function private.business_stage(p_business_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (select 1 from public.invoices i where i.business_id = p_business_id and i.status = 'paid') then 'paid'
    when exists (select 1 from public.review_orders o
                 where o.business_id = p_business_id and o.status in ('accepted', 'completed') and not o.is_test) then 'customer'
    when exists (select 1 from public.review_orders o
                 where o.business_id = p_business_id and o.status = 'received' and not o.is_test) then 'ordered'
    when exists (select 1 from public.order_page_visits v where v.business_id = p_business_id and not v.is_test) then 'visited'
    when exists (select 1 from public.conversations cv
                 where cv.business_id = p_business_id and cv.last_inbound_at is not null and not cv.is_test) then 'replied'
    when exists (select 1 from public.email_messages m
                 where m.business_id = p_business_id and m.kind = 'campaign' and m.sent_at is not null and not m.is_test) then 'contacted'
    else 'none'
  end;
$$;

-- One search box: company, name, email, phone, website, order (ORD…), invoice (INV…) or Google reference.
create or replace function public.search_records(p_organisation_id uuid, p_query text, p_limit int default 6)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(btrim(p_query), '');
  v_limit int := least(greatest(coalesce(p_limit, 6), 1), 20);
  v_can_businesses boolean := private.has_permission(p_organisation_id, 'businesses.read');
  v_can_orders boolean := private.has_permission(p_organisation_id, 'orders.read');
  v_can_invoices boolean := private.has_permission(p_organisation_id, 'invoices.read');
  v_norm text;
  v_phone text;
  v_digits text;
  v_email text;
  v_businesses jsonb := '[]'::jsonb;
  v_orders jsonb := '[]'::jsonb;
  v_invoices jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if not (v_can_businesses or v_can_orders or v_can_invoices) then
    raise exception 'You do not have permission to search this organisation.' using errcode = '42501';
  end if;
  if length(v_q) > 100 then
    raise exception 'Search text is too long.' using errcode = '22023';
  end if;
  if v_q is null or length(v_q) < 2 then
    return jsonb_build_object('businesses', v_businesses, 'orders', v_orders, 'invoices', v_invoices);
  end if;

  v_norm := private.normalise_business_name(v_q);
  v_phone := private.normalise_phone_au(v_q);
  v_digits := nullif(regexp_replace(v_q, '[^0-9]', '', 'g'), '');
  v_email := lower(v_q);

  if v_can_businesses then
    -- Up to 200 trigram candidates, ranked by similarity: cheap at any size. Contacts match by email or name.
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'display_name', c.display_name, 'suburb', c.suburb, 'state', c.state,
             'industry_key', c.industry_key, 'status', c.status) order by c.rank desc, c.display_name), '[]'::jsonb)
    into v_businesses
    from (
      select m.*, case when coalesce(v_norm, '') = '' then 0 else extensions.similarity(m.normalised_name, v_norm) end as rank
      from (
        select b.id, b.display_name, b.suburb, b.state, b.industry_key, b.status, b.normalised_name
        from public.businesses b
        where b.organisation_id = p_organisation_id and b.status <> 'merged'
          and ((coalesce(v_norm, '') <> '' and b.normalised_name like '%' || v_norm || '%')
               or b.phone_e164 = v_phone or b.website_domain = lower(v_q)
               or b.website_domain = regexp_replace(lower(v_q), '^(https?://)?(www\.)?([^/]+).*$', '\3')
               or exists (select 1 from public.business_contacts bc
                          where bc.business_id = b.id and (bc.value = v_email or bc.display_name ilike '%' || v_q || '%')))
        limit 200
      ) m
      order by rank desc, m.display_name
      limit v_limit
    ) c;
  end if;

  if v_can_orders then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'label', x.order_label, 'business_id', x.business_id, 'business_name', x.display_name,
             'contact_name', x.contact_name, 'status', x.status, 'is_test', x.is_test) order by x.created_at desc), '[]'::jsonb)
    into v_orders
    from (
      select o.id, o.order_label, o.business_id, b.display_name, o.contact_name, o.status, o.is_test, o.created_at
      from public.review_orders o join public.businesses b on b.id = o.business_id
      where o.organisation_id = p_organisation_id
        and (o.order_label ilike v_q || '%' or o.order_label ilike '%-' || ltrim(v_q, '#0')
             or o.contact_email = v_email or o.contact_name ilike '%' || v_q || '%'
             or (v_digits is not null and length(v_digits) >= 6
                 and regexp_replace(coalesce(o.contact_phone, ''), '[^0-9]', '', 'g') like '%' || v_digits || '%')
             or exists (select 1 from public.google_reports r where r.order_id = o.id and r.google_reference ilike '%' || v_q || '%'))
      order by o.created_at desc
      limit v_limit
    ) x;
  end if;

  if v_can_invoices then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'label', x.number_label, 'business_id', x.business_id, 'business_name', x.display_name,
             'order_id', x.order_id, 'status', x.status, 'total_cents', x.total_cents) order by x.created_at desc), '[]'::jsonb)
    into v_invoices
    from (
      select i.id, i.number_label, i.business_id, b.display_name, i.order_id, i.status, i.total_cents, i.created_at
      from public.invoices i join public.businesses b on b.id = i.business_id
      where i.organisation_id = p_organisation_id
        and (i.number_label ilike v_q || '%' or i.number_label ilike '%-' || ltrim(v_q, '#0')
             or i.payment_reference = upper(v_q))
      order by i.created_at desc
      limit v_limit
    ) x;
  end if;

  return jsonb_build_object('businesses', v_businesses, 'orders', v_orders, 'invoices', v_invoices);
end;
$$;

-- Leads are scored on the model's priors; the statistics refresh is gone.
create or replace function private.hourly_intelligence_sweep()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_hour text := to_char(date_trunc('hour', now()), 'YYYYMMDDHH24');
  v_business uuid;
  v_count int := 0;
begin
  for v_org in
    select m.organisation_id from public.scoring_model_versions m where m.status = 'active' order by 1
  loop
    v_count := v_count + 1;
    for v_business in
      select i.business_id from public.business_review_indicators i
      join public.businesses b on b.id = i.business_id
      where i.organisation_id = v_org and b.status = 'active'
        and i.flagged_count + i.confirmed_count + i.needs_review_count > 0
        and not exists (select 1 from public.opportunities o where o.business_id = i.business_id)
      limit 200
    loop
      perform private.enqueue_opportunity_score(v_business, 'opportunity.score:sweep:' || v_business::text || ':' || v_hour, null);
    end loop;
  end loop;
  return v_count;
end;
$$;

create or replace function private.run_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_outbox int;
  v_runs int;
  v_locks int;
  v_stale int;
  v_snapshots int;
  v_requests int;
  v_reviews int;
  v_imports int;
  v_links int;
  v_lookups int;
  v_affected uuid[] := '{}'::uuid[];
  v_ids uuid[];
  v_business uuid;
  v_queue text;
  r record;
begin
  delete from public.outbox_events
  where id in (
    select o.id from public.outbox_events o
    where o.status = 'dispatched' and o.dispatched_at < now() - interval '7 days'
    limit 50000
  );
  get diagnostics v_outbox = row_count;

  update public.worker_runs
  set status = 'failed', finished_at = now(), error = 'Worker run never reported completion.'
  where status = 'running' and started_at < now() - interval '15 minutes';
  get diagnostics v_stale = row_count;

  delete from public.worker_runs where started_at < now() - interval '30 days';
  get diagnostics v_runs = row_count;

  delete from public.job_locks where expires_at < now() - interval '1 day';
  get diagnostics v_locks = row_count;

  -- Provider data is kept only as long as its licence allows.
  with d as (
    delete from public.external_business_snapshots
    where id in (select s.id from public.external_business_snapshots s where s.retain_until < now() limit 50000)
    returning business_id
  )
  select count(*), coalesce(array_agg(distinct business_id), '{}') into v_snapshots, v_ids from d;
  v_affected := v_affected || v_ids;

  -- Reviews too: their assessments and observations go with them.
  with d as (
    delete from public.review_cache
    where id in (select c.id from public.review_cache c where c.retain_until < now() limit 50000)
    returning business_id
  )
  select count(*), coalesce(array_agg(distinct business_id), '{}') into v_reviews, v_ids from d;
  v_affected := v_affected || v_ids;

  for v_business in select distinct x from unnest(v_affected) x limit 5000 loop
    perform private.refresh_review_indicators(v_business);
  end loop;

  -- Imports abandoned mid-upload (browser closed) stop after a day.
  v_imports := 0;
  for r in
    select i.id from public.business_imports i
    where i.status = 'running' and i.updated_at < now() - interval '24 hours'
    limit 100
  loop
    perform private.finish_business_import(r.id, 'failed', 'No batch arrived for 24 hours; the upload was abandoned.', null);
    v_imports := v_imports + 1;
  end loop;

  -- Place lookups whose job stopped permanently.
  v_links := 0;
  for r in
    select l.business_id, j.last_error from public.business_place_links l
    left join public.background_jobs j on j.id = l.current_job_id
    where l.status = 'queued'
      and (j.status in ('dead_lettered', 'cancelled') or (j.id is null and l.updated_at < now() - interval '1 hour'))
    limit 500
  loop
    perform private.finish_place_link(r.business_id, 'failed', null, null,
      left('The lookup job stopped: ' || coalesce(r.last_error, 'no job is running'), 500));
    v_links := v_links + 1;
  end loop;

  -- Usage log: 180 days (costs stay in cost_events).
  delete from public.provider_requests
  where id in (
    select pr.id from public.provider_requests pr
    where pr.requested_at < now() - interval '180 days' and pr.status <> 'pending'
    limit 50000
  );
  get diagnostics v_requests = row_count;

  -- Status lookups only limit guessing.
  delete from public.order_status_lookups where looked_up_at < now() - interval '1 day';
  get diagnostics v_lookups = row_count;

  foreach v_queue in array array['jobs_critical', 'jobs_default', 'jobs_bulk'] loop
    if to_regclass('pgmq.a_' || v_queue) is not null then
      execute format('delete from pgmq.%I where archived_at < now() - interval ''30 days''', 'a_' || v_queue);
    end if;
  end loop;

  if to_regclass('cron.job_run_details') is not null then
    execute 'delete from cron.job_run_details where end_time < now() - interval ''7 days''';
  end if;

  return jsonb_build_object(
    'outbox_deleted', v_outbox, 'worker_runs_deleted', v_runs,
    'stale_worker_runs_failed', v_stale, 'locks_deleted', v_locks,
    'snapshots_expired', v_snapshots, 'reviews_expired', v_reviews, 'provider_requests_deleted', v_requests,
    'imports_abandoned', v_imports, 'place_links_failed', v_links, 'status_lookups_deleted', v_lookups
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 15. Today and Analytics: the flow's numbers per day, week or month
-- -----------------------------------------------------------------------------
-- Test orders, visits and emails count while the organisation is in simulation, never once it is live.
create function public.get_sales_stats(p_organisation_id uuid, p_from date, p_to date, p_bucket text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_all boolean;
  v_step interval;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_bucket is null or p_bucket not in ('day', 'week', 'month') then
    raise exception 'Choose day, week or month.' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 800 then
    raise exception 'Choose a period of up to 800 days.' using errcode = '22023';
  end if;
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_all := not private.org_is_live(p_organisation_id);
  v_step := ('1 ' || p_bucket)::interval;
  return (
    with buckets as (
      select g::date as start, (g + v_step)::date as stop
      from generate_series(date_trunc(p_bucket, p_from::timestamp), p_to::timestamp, v_step) g
    ),
    visits as (
      select (v.first_seen_at at time zone v_tz)::date as d from public.order_page_visits v
      where v.organisation_id = p_organisation_id and (v_all or not v.is_test)
        and v.first_seen_at >= (p_from::timestamp at time zone v_tz) - interval '1 month'
    ),
    orders as (
      select (o.created_at at time zone v_tz)::date as d, o.item_count, o.item_count * o.unit_price_cents as value_cents
      from public.review_orders o
      where o.organisation_id = p_organisation_id and (v_all or not o.is_test) and o.status <> 'cancelled'
        and o.created_at >= (p_from::timestamp at time zone v_tz) - interval '1 month'
    ),
    removed as (
      select (i.outcome_at at time zone v_tz)::date as d, o.unit_price_cents
      from public.review_order_items i join public.review_orders o on o.id = i.order_id
      where i.organisation_id = p_organisation_id and i.status = 'removed' and (v_all or not o.is_test)
        and i.outcome_at >= (p_from::timestamp at time zone v_tz) - interval '1 month'
    ),
    offers as (
      select (min(m.sent_at) at time zone v_tz)::date as d
      from public.email_messages m
      where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null and (v_all or not m.is_test)
      group by m.business_id
    ),
    emails as (
      select (m.sent_at at time zone v_tz)::date as d from public.email_messages m
      where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null and (v_all or not m.is_test)
        and m.sent_at >= (p_from::timestamp at time zone v_tz) - interval '1 month'
    ),
    charged as (
      select i.issue_date as d, i.total_cents from public.invoices i
      where i.organisation_id = p_organisation_id and i.issue_date is not null and i.status not in ('draft', 'cancelled')
    ),
    paid as (
      select (p.created_at at time zone v_tz)::date as d, p.amount_cents from public.payment_allocations p
      where p.organisation_id = p_organisation_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'start', b.start, 'end', b.stop - 1,
      'link_clicks', (select count(*) from visits x where x.d >= b.start and x.d < b.stop),
      'orders', (select count(*) from orders x where x.d >= b.start and x.d < b.stop),
      'reviews_ordered', (select coalesce(sum(x.item_count), 0) from orders x where x.d >= b.start and x.d < b.stop),
      'order_value_cents', (select coalesce(sum(x.value_cents), 0) from orders x where x.d >= b.start and x.d < b.stop),
      'removed', (select count(*) from removed x where x.d >= b.start and x.d < b.stop),
      'removed_value_cents', (select coalesce(sum(x.unit_price_cents), 0) from removed x where x.d >= b.start and x.d < b.stop),
      'offers', (select count(*) from offers x where x.d >= b.start and x.d < b.stop),
      'emails_sent', (select count(*) from emails x where x.d >= b.start and x.d < b.stop),
      'charged_cents', (select coalesce(sum(x.total_cents), 0) from charged x where x.d >= b.start and x.d < b.stop),
      'paid_cents', (select coalesce(sum(x.amount_cents), 0) from paid x where x.d >= b.start and x.d < b.stop)
    ) order by b.start), '[]'::jsonb)
    from buckets b
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 16. Events, RLS and grants
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('order.reported', 1, 'review_order', 'Approved reviews of an order were reported to Google by hand (one part).', true),
  ('order.review_outcome', 1, 'review_order', 'Google''s decision on a reported review was recorded: removed or stays online.', true),
  ('lead.call_logged', 1, 'business', 'A call to a lead or customer was logged.', false),
  ('business.note_added', 1, 'business', 'A note was added to a customer file.', false);

alter table public.google_reports enable row level security;
alter table public.order_page_visits enable row level security;
alter table public.lead_calls enable row level security;
alter table public.business_notes enable row level security;
alter table public.order_status_lookups enable row level security;

create policy google_reports_read on public.google_reports for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));
create policy order_page_visits_read on public.order_page_visits for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));
create policy lead_calls_read on public.lead_calls for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('businesses.read')));
create policy business_notes_read on public.business_notes for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('businesses.read')));

grant select on public.google_reports, public.order_page_visits, public.lead_calls, public.business_notes to authenticated;
grant all on public.google_reports, public.order_page_visits, public.lead_calls, public.business_notes,
  public.order_status_lookups to service_role;
revoke all on public.order_status_lookups from anon, authenticated;

revoke execute on function
  private.business_rating_at(uuid, timestamptz),
  private.complete_order_if_done(uuid),
  private.order_conversation(uuid),
  private.queue_order_email(uuid, text, uuid, text, uuid),
  private.send_order_confirmation(uuid),
  private.create_invoice_for_order(uuid, uuid),
  private.template_variables_for(uuid, uuid, uuid, uuid, uuid)
from public, anon, authenticated;

revoke execute on function
  public.track_order_page(uuid, uuid, text, int, text),
  public.submit_review_order(uuid, uuid[], jsonb, uuid, jsonb),
  public.search_order_businesses(text),
  public.get_order_status(text),
  public.find_order_status(text, text),
  public.decide_order_item(uuid, text, text, text),
  public.cancel_review_order(uuid, text),
  public.record_google_report(uuid, uuid[], text, text, text),
  public.set_google_reference(uuid, text),
  public.record_review_outcome(uuid, text, text, text),
  public.create_order_invoice(uuid),
  public.log_lead_call(uuid, text, text, timestamptz),
  public.add_business_note(uuid, text),
  public.get_sales_stats(uuid, date, date, text)
from public, anon, authenticated;

-- The only functions the anonymous role may run: the website's order, free-check and status pages.
grant execute on function
  public.get_order_page(uuid),
  public.track_order_page(uuid, uuid, text, int, text),
  public.submit_review_order(uuid, uuid[], jsonb, uuid, jsonb),
  public.search_order_businesses(text),
  public.get_order_status(text),
  public.find_order_status(text, text)
to anon;

grant execute on function
  public.decide_order_item(uuid, text, text, text),
  public.cancel_review_order(uuid, text),
  public.record_google_report(uuid, uuid[], text, text, text),
  public.set_google_reference(uuid, text),
  public.record_review_outcome(uuid, text, text, text),
  public.create_order_invoice(uuid),
  public.log_lead_call(uuid, text, text, timestamptz),
  public.add_business_note(uuid, text),
  public.get_sales_stats(uuid, date, date, text)
to authenticated;
