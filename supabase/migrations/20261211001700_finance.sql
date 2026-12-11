-- =============================================================================
-- Phase 7: banking settings, invoices, payments, reconciliation and reminders
-- (specification §20–§22; BUSINESS_RULES.md §4.10–§4.13; FINANCIAL_LOGIC.md §3–§6).
--
--   case.removal_verified -> invoice.create_for_outcomes (one line per chargeable
--     outcome; a case is on at most one live invoice)
--   issue: number, check-digit payment reference, bank details snapshot; sent
--     with an approved "payment request" template through the send gates
--   bank statement import / manual confirmation with evidence -> deterministic
--     matching (reference first; ambiguity goes to people) -> allocations
--   riq-billing-hourly: bank-detail activation, auto-issue, overdue, reminders
--     (billing.send_reminder, gated by the payment_reminders switch)
--   Bank details: proposals by an owner or admin in an MFA session, approved by
--   a different one (also MFA), effective after a delay. Never from AI or email.
--   An invoice is never marked paid because someone says so.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and settings
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('invoices.read', 'finance', 'View invoices, their lines, reminders and payments.', false),
  ('invoices.manage', 'finance', 'Create, issue and send invoices; record disputes and payment arrangements; pause reminders.', false),
  ('invoices.cancel', 'finance', 'Cancel invoices (releases their review cases for re-invoicing).', true),
  ('invoices.write_off', 'finance', 'Write off unpaid invoices.', true),
  ('payments.read', 'finance', 'View bank transactions, imports and allocations.', false),
  ('payments.import', 'finance', 'Import bank statements.', false),
  ('payments.confirm', 'finance', 'Confirm payments with evidence, allocate or dismiss bank transactions.', true),
  ('banking.manage', 'finance', 'Propose, approve and cancel changes to the company bank details (MFA required).', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key from public.roles r cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('invoices.read', 'invoices.manage', 'invoices.cancel', 'invoices.write_off',
                                               'payments.read', 'payments.import', 'payments.confirm', 'banking.manage');

insert into public.role_permissions (role_key, permission_key) values
  ('finance', 'invoices.read'), ('finance', 'invoices.manage'), ('finance', 'invoices.cancel'),
  ('finance', 'payments.read'), ('finance', 'payments.import'), ('finance', 'payments.confirm'),
  ('operations', 'invoices.read'), ('analyst', 'invoices.read'), ('analyst', 'payments.read');

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('billing.invoice_mode',
   'per_success: invoice each verified removal; on_completion: invoice when every case of the agreement is final.', 'string', '"per_success"'),
  ('billing.auto_issue',
   'Issue and send invoices automatically once bank details are active (the send still passes every email gate).', 'boolean', 'true'),
  ('billing.payment_reference_prefix', 'Two to six capital letters that start every payment reference.', 'string', '"RIQ"'),
  ('billing.reminder_schedule',
   'Payment reminders: days before the due date, days after it for the first and second reminders, and days overdue before a person takes over.',
   'object', '{"before_due_days": 3, "overdue_days": [1, 14], "escalate_after_days": 21}'),
  ('billing.bank_change_delay_hours', 'Hours between approval of new bank details and their use on invoices (0–168).', 'number', '24'),
  ('billing.auto_match_by_name',
   'Allocate a payment without a reference when exactly one open invoice matches the payer and amount (otherwise staff confirm).',
   'boolean', 'false');

-- -----------------------------------------------------------------------------
-- 2. Banking details (maker-checker, MFA, delay)
-- -----------------------------------------------------------------------------
create function private.require_mfa()
returns void language plpgsql stable set search_path = '' as $$
begin
  if coalesce((select auth.jwt()) ->> 'aal', '') <> 'aal2' then
    raise exception 'Bank details change only in a session verified with multi-factor authentication. Verify with your authenticator app first.'
      using errcode = '42501';
  end if;
end;
$$;

select private.define_state_machine(
  'banking_details',
  'Company bank details: proposed, approved by a different person, active after a delay, then superseded.',
  array['proposed'], array['rejected', 'cancelled', 'superseded'],
  array[
    ['proposed', 'approved'], ['proposed', 'rejected'], ['proposed', 'cancelled'],
    ['approved', 'active'], ['approved', 'cancelled'],
    ['active', 'superseded']
  ]
);

create table public.banking_details (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  version int not null check (version >= 1),
  status text not null default 'proposed',
  bank_name text not null check (char_length(bank_name) between 2 and 100),
  account_name text not null check (char_length(account_name) between 2 and 200),
  bsb text not null check (bsb ~ '^[0-9]{6}$'),
  account_number text not null check (account_number ~ '^[0-9]{5,10}$'),
  payment_instructions text check (payment_instructions is null or char_length(payment_instructions) <= 1000),
  business_name text not null check (char_length(business_name) between 2 and 200),
  abn text not null check (private.is_valid_abn(abn)),
  business_address text check (business_address is null or char_length(business_address) <= 300),
  default_payment_terms_days int not null check (default_payment_terms_days between 1 and 90),
  reason text not null check (char_length(reason) between 10 and 1000),
  proposed_by uuid references public.profiles (id) on delete set null,
  proposed_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  effective_at timestamptz,
  activated_at timestamptz,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organisation_id, version),
  check (decided_by is null or decided_by is distinct from proposed_by or status = 'cancelled')
);
create unique index banking_details_active_idx on public.banking_details (organisation_id) where status = 'active';
create unique index banking_details_open_idx on public.banking_details (organisation_id) where status in ('proposed', 'approved');
create trigger banking_details_state_machine before insert or update of status on public.banking_details
  for each row execute function private.enforce_state_machine('banking_details');

create function private.protect_banking_details()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['status', 'decided_by', 'decided_at', 'decision_note', 'effective_at', 'activated_at', 'state_entered_at'])
     is distinct from
     (to_jsonb(old) - array['status', 'decided_by', 'decided_at', 'decision_note', 'effective_at', 'activated_at', 'state_entered_at']) then
    raise exception 'Bank details are never edited; propose new details instead.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger banking_details_protect before update on public.banking_details
  for each row execute function private.protect_banking_details();

-- Audit view of bank details: only the last three digits.
create function private.masked_bank(p_b public.banking_details)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('bank_name', p_b.bank_name, 'account_name', p_b.account_name,
    'bsb', '•••' || right(p_b.bsb, 3), 'account_number', '•••' || right(p_b.account_number, 3),
    'business_name', p_b.business_name, 'abn', p_b.abn, 'default_payment_terms_days', p_b.default_payment_terms_days);
$$;

-- -----------------------------------------------------------------------------
-- 3. Invoices
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'invoice',
  'Invoices for verified removals. Paid only from verified transaction evidence; refunds can reopen a paid invoice.',
  array['draft'], array['cancelled', 'written_off'],
  array[
    ['draft', 'issued'], ['draft', 'cancelled'],
    ['issued', 'sent'], ['issued', 'partially_paid'], ['issued', 'paid'], ['issued', 'overdue'], ['issued', 'disputed'],
    ['issued', 'cancelled'],
    ['sent', 'partially_paid'], ['sent', 'paid'], ['sent', 'overdue'], ['sent', 'disputed'],
    ['partially_paid', 'paid'], ['partially_paid', 'overdue'], ['partially_paid', 'sent'], ['partially_paid', 'disputed'],
    ['overdue', 'partially_paid'], ['overdue', 'paid'], ['overdue', 'disputed'], ['overdue', 'written_off'],
    ['disputed', 'sent'], ['disputed', 'overdue'], ['disputed', 'cancelled'], ['disputed', 'written_off'],
    ['paid', 'partially_paid'], ['paid', 'sent'], ['paid', 'overdue']
  ]
);

create table public.invoice_counters (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  last_number int not null default 0 check (last_number >= 0)
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  invoice_number int check (invoice_number is null or invoice_number >= 1),
  number_label text check (number_label is null or char_length(number_label) <= 20),
  agreement_id uuid references public.agreements (id) on delete set null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  client_id uuid references public.clients (id) on delete set null,
  status text not null default 'draft',
  title text not null check (title in ('Tax invoice', 'Invoice')),
  issue_date date,
  due_date date,
  payment_terms_days int not null check (payment_terms_days between 1 and 90),
  -- Who is billed, copied from the accepted agreement.
  customer jsonb not null check (jsonb_typeof(customer) = 'object'),
  service_description text not null check (char_length(service_description) between 3 and 500),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  gst_rate_bps int not null check (gst_rate_bps between 0 and 5000),
  gst_cents bigint not null check (gst_cents >= 0),
  total_cents bigint not null,
  paid_cents bigint not null default 0,
  payment_reference text check (payment_reference is null or payment_reference ~ '^[A-Z]{2,6}[0-9]{8,}$'),
  banking_details_id uuid references public.banking_details (id) on delete restrict,
  -- The bank details and supplier details the invoice was issued with; later changes never alter it.
  bank_details jsonb,
  sent_at timestamptz,
  last_message_id uuid references public.email_messages (id) on delete set null,
  reminders_paused boolean not null default false,
  reminders_paused_reason text check (reminders_paused_reason is null or char_length(reminders_paused_reason) <= 1000),
  payment_arrangement text check (payment_arrangement is null or char_length(payment_arrangement) <= 1000),
  status_reason text check (status_reason is null or char_length(status_reason) <= 1000),
  created_by uuid references public.profiles (id) on delete set null,
  issued_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, invoice_number),
  unique (organisation_id, payment_reference),
  check (total_cents = subtotal_cents + gst_cents),
  check (status in ('draft', 'cancelled') or (invoice_number is not null and payment_reference is not null
                                               and bank_details is not null and issue_date is not null and due_date is not null))
);
create index invoices_org_status_idx on public.invoices (organisation_id, status, due_date);
create index invoices_agreement_idx on public.invoices (agreement_id);
create trigger invoices_state_machine before insert or update of status on public.invoices
  for each row execute function private.enforce_state_machine('invoice');
create trigger invoices_set_updated_at before update on public.invoices
  for each row execute function private.set_updated_at();

create function private.protect_invoice()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_free text[] := array['status', 'paid_cents', 'sent_at', 'last_message_id', 'reminders_paused', 'reminders_paused_reason',
                         'payment_arrangement', 'status_reason', 'state_entered_at', 'updated_at'];
begin
  -- Issuing fills the number, reference, dates and bank snapshot once; after that only status fields change.
  if old.status <> 'draft' and (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
    raise exception 'An issued invoice never changes; cancel it and issue a new one.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger invoices_protect before update on public.invoices
  for each row execute function private.protect_invoice();

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  case_outcome_id uuid not null references public.case_outcomes (id) on delete restrict,
  case_id uuid not null references public.review_cases (id) on delete restrict,
  description text not null check (char_length(description) between 3 and 300),
  quantity int not null default 1 check (quantity = 1),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  line_amount_cents bigint not null,
  -- Set when the invoice is cancelled: the outcome can be invoiced again.
  released boolean not null default false,
  created_at timestamptz not null default now(),
  check (line_amount_cents = quantity * unit_price_cents)
);
create index invoice_lines_invoice_idx on public.invoice_lines (invoice_id);
-- A successful case is on at most one live invoice (no duplicate billing).
create unique index invoice_lines_outcome_idx on public.invoice_lines (case_outcome_id) where not released;

-- -----------------------------------------------------------------------------
-- 4. Payments
-- -----------------------------------------------------------------------------
create table public.bank_imports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  source text not null check (source in ('csv', 'api', 'accounting')),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  file_sha256 text check (file_sha256 is null or file_sha256 ~ '^[0-9a-f]{64}$'),
  row_count int not null check (row_count >= 0),
  imported_count int not null check (imported_count >= 0),
  duplicate_count int not null check (duplicate_count >= 0),
  imported_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now()
);
create index bank_imports_org_idx on public.bank_imports (organisation_id, created_at desc);

select private.define_state_machine(
  'bank_transaction',
  'Bank transactions: matched deterministically where possible; ambiguity and overpayments go to people.',
  array['imported'], array['reconciled', 'dismissed'],
  array[
    ['imported', 'matched'], ['imported', 'unmatched'], ['imported', 'exception'],
    ['matched', 'reconciled'], ['matched', 'exception'],
    ['unmatched', 'matched'], ['unmatched', 'exception'], ['unmatched', 'dismissed'],
    ['exception', 'matched'], ['exception', 'unmatched'], ['exception', 'reconciled'], ['exception', 'dismissed']
  ]
);

create table public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  import_id uuid references public.bank_imports (id) on delete set null,
  source text not null check (source in ('csv', 'api', 'accounting', 'manual')),
  transaction_date date not null,
  -- Signed: negative amounts are money out (refunds, fees).
  amount_cents bigint not null check (amount_cents <> 0),
  description text check (description is null or char_length(description) <= 500),
  reference text check (reference is null or char_length(reference) <= 200),
  payer_name text check (payer_name is null or char_length(payer_name) <= 200),
  bank_transaction_id text check (bank_transaction_id is null or char_length(bank_transaction_id) <= 200),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 300),
  status text not null default 'imported',
  match_method text check (match_method is null or match_method in ('reference', 'payer_and_amount', 'staff', 'manual', 'refund')),
  proposed_invoice_id uuid references public.invoices (id) on delete set null,
  allocated_cents bigint not null default 0,
  note text check (note is null or char_length(note) <= 1000),
  -- Manual confirmations: what proves the payment (a statement line, a remittance from the bank).
  evidence_reference text check (evidence_reference is null or char_length(evidence_reference) between 5 and 300),
  recorded_by uuid references public.profiles (id) on delete set null,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, dedupe_key),
  check (source <> 'manual' or evidence_reference is not null),
  check (abs(allocated_cents) <= abs(amount_cents))
);
create index bank_transactions_org_status_idx on public.bank_transactions (organisation_id, status, transaction_date desc);
create trigger bank_transactions_state_machine before insert or update of status on public.bank_transactions
  for each row execute function private.enforce_state_machine('bank_transaction');
create trigger bank_transactions_set_updated_at before update on public.bank_transactions
  for each row execute function private.set_updated_at();

create table public.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  transaction_id uuid not null references public.bank_transactions (id) on delete restrict,
  invoice_id uuid not null references public.invoices (id) on delete restrict,
  amount_cents bigint not null check (amount_cents <> 0),
  method text not null check (method in ('reference', 'payer_and_amount', 'staff', 'manual', 'refund')),
  allocated_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  unique (transaction_id, invoice_id)
);
create index payment_allocations_invoice_idx on public.payment_allocations (invoice_id);

create table public.invoice_reminders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  kind text not null check (kind in ('before_due', 'overdue_1', 'overdue_2', 'escalation')),
  status text not null default 'queued' check (status in ('queued', 'sent', 'skipped', 'escalated')),
  message_id uuid references public.email_messages (id) on delete set null,
  detail text check (detail is null or char_length(detail) <= 500),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (invoice_id, kind)
);
create trigger invoice_reminders_set_updated_at before update on public.invoice_reminders
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. Email: invoices and reminders are rendered from approved templates
-- -----------------------------------------------------------------------------
alter table public.email_messages
  add column invoice_id uuid references public.invoices (id) on delete set null,
  add column reminder_kind text check (reminder_kind is null or reminder_kind in ('before_due', 'overdue_1', 'overdue_2'));

-- A reply is written by staff, or rendered from an approved template (invoices and reminders).
do $$
declare
  v_name text;
begin
  select c.conname into v_name from pg_constraint c
  where c.conrelid = 'public.email_messages'::regclass and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%staff_body IS NOT NULL%conversation_id IS NOT NULL%';
  if v_name is not null then
    execute format('alter table public.email_messages drop constraint %I', v_name);
  end if;
end;
$$;
alter table public.email_messages add constraint email_messages_reply_content_check
  check (kind <> 'reply' or (conversation_id is not null and (staff_body is not null or template_version_id is not null)));

-- Server-resolved template variables, now including invoices and the bank details snapshot.
create or replace function private.email_render_variables(p_message_id uuid)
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
    'sender_name', si.from_name
  )
  from public.email_messages m
  join public.sending_identities si on si.id = m.sending_identity_id
  left join public.businesses b on b.id = m.business_id
  left join public.business_contacts c on c.id = m.contact_id
  left join public.invoices i on i.id = m.invoice_id
  where m.id = p_message_id;
$$;

-- -----------------------------------------------------------------------------
-- 6. Events, handlers, cron
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('invoice.created', 1, 'invoice', 'An invoice was drafted for verified removals.', true),
  ('invoice.status_changed', 1, 'invoice', 'An invoice changed status (issued, paid, overdue, disputed, cancelled, written off).', true),
  ('invoice.sent', 1, 'invoice', 'An invoice email was sent to the client.', true),
  ('invoice.reminder_sent', 1, 'invoice', 'A payment reminder email was sent to the client.', true),
  ('payment.received', 1, 'bank_transaction', 'A bank transaction was recorded (imported or confirmed with evidence).', true),
  ('payment.reconciled', 1, 'bank_transaction', 'A bank transaction was allocated to an invoice.', true),
  ('payment.statement_imported', 1, 'bank_import', 'A bank statement was imported.', true),
  ('transaction.closed', 1, 'agreement', 'Every case of an agreement is final and every invoice is settled.', true),
  ('banking.details_changed', 1, 'banking_details', 'Bank details were proposed, approved, rejected, cancelled or activated.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('invoice.create_for_outcomes', 'Drafts an invoice for an agreement''s chargeable outcomes and issues it when bank details are active.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null),
  ('payments.reconcile', 'Matches imported bank transactions to invoices deterministically, in bounded batches.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null),
  ('billing.send_reminder', 'Sends one payment reminder from an approved template, unless the invoice no longer needs it.',
   'business', 'jobs_default', 5, 30, 1800, 60, '{all_automation,payment_reminders}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('case.removal_verified', 'invoice.create_for_outcomes');

-- -----------------------------------------------------------------------------
-- 7. Internals
-- -----------------------------------------------------------------------------
create function private.org_today(p_organisation_id uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id), 'Australia/Sydney'))::date;
$$;

create function private.mod97(p_digits text)
returns int language plpgsql immutable set search_path = '' as $$
declare
  v_r int := 0;
  v_ch text;
begin
  foreach v_ch in array regexp_split_to_array(p_digits, '') loop
    v_r := (v_r * 10 + v_ch::int) % 97;
  end loop;
  return v_r;
end;
$$;

-- ISO 7064 MOD 97-10 check digits, so a mistyped reference does not match another invoice.
create function private.payment_reference(p_prefix text, p_number int)
returns text language sql immutable set search_path = '' as $$
  with b as (select p_prefix || lpad(p_number::text, greatest(6, char_length(p_number::text)), '0') as base),
       d as (select base, (select string_agg(case when ch ~ '[0-9]' then ch else (ascii(ch) - 55)::text end, '' order by n)
                           from unnest(regexp_split_to_array(base, '')) with ordinality t(ch, n)) as digits from b)
  select base || lpad((98 - private.mod97(digits || '00'))::text, 2, '0') from d;
$$;

create function private.set_invoice_status(p_invoice_id uuid, p_status text, p_reason text, p_actor_type text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id for update;
  if not found or v_i.status = p_status then
    return;
  end if;
  update public.invoices set status = p_status, status_reason = left(p_reason, 1000) where id = v_i.id;
  perform private.publish_event(v_i.organisation_id, 'invoice.status_changed', 'invoice', v_i.id,
    jsonb_build_object('business_id', v_i.business_id, 'from', v_i.status, 'to', p_status),
    'invoice.status_changed:' || v_i.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    p_actor_type, p_actor, 'billing', null, null, null, null, v_i.is_synthetic);
end;
$$;

-- Drafts an invoice for the agreement's chargeable outcomes not yet on a live invoice. Null when there is nothing to bill.
create function private.create_invoice_for_agreement(p_agreement_id uuid, p_actor uuid, p_include_reappeared boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_mode text;
  v_rate int;
  v_sub bigint;
  v_gst bigint;
  v_id uuid;
  v_n int;
  v_outcomes uuid[];
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  if not found then
    return null;
  end if;
  v_mode := coalesce(private.get_setting(v_a.organisation_id, 'billing.invoice_mode') #>> '{}', 'per_success');
  if v_mode = 'on_completion' and exists (
       select 1 from public.review_cases c where c.agreement_id = v_a.id
         and c.status not in ('removal_verified', 'closed_successful', 'closed_unsuccessful', 'not_eligible')) then
    return null;
  end if;
  select count(*), coalesce(sum(o.unit_price_cents), 0), coalesce(max(c.gst_rate_bps), 0), coalesce(array_agg(o.id), '{}')
  into v_n, v_sub, v_rate, v_outcomes
  from public.case_outcomes o join public.review_cases c on c.id = o.case_id
  where o.agreement_id = v_a.id and o.status = 'chargeable' and (p_include_reappeared or o.reappeared_at is null)
    and not exists (select 1 from public.invoice_lines l where l.case_outcome_id = o.id and not l.released);
  if v_n = 0 then
    return null;
  end if;
  v_gst := private.bps_of(v_sub, v_rate);
  insert into public.invoices (organisation_id, agreement_id, business_id, client_id, title, payment_terms_days, customer,
                               service_description, subtotal_cents, gst_rate_bps, gst_cents, total_cents, created_by, is_synthetic)
  values (v_a.organisation_id, v_a.id, v_a.business_id, (select cl.id from public.clients cl where cl.business_id = v_a.business_id),
          case when v_rate > 0 then 'Tax invoice' else 'Invoice' end,
          least(greatest(coalesce((v_a.content ->> 'payment_terms_days')::int, 14), 1), 90),
          coalesce(v_a.content -> 'customer', '{}'::jsonb),
          'Review dispute service: verified removal of Google reviews under agreement A-' || v_a.agreement_number || '.',
          v_sub, v_rate, v_gst, v_sub + v_gst, p_actor, v_a.is_synthetic)
  returning id into v_id;
  insert into public.invoice_lines (organisation_id, invoice_id, case_outcome_id, case_id, description, unit_price_cents, line_amount_cents)
  select v_a.organisation_id, v_id, o.id, c.id, 'Verified removal of a review (case C-' || c.case_number || ')',
         o.unit_price_cents, o.unit_price_cents
  from public.case_outcomes o join public.review_cases c on c.id = o.case_id
  where o.id = any (v_outcomes) order by c.case_number;
  update public.case_outcomes set status = 'invoiced' where id = any (v_outcomes);
  update public.review_cases set invoice_id = v_id where id in (select o.case_id from public.case_outcomes o where o.id = any (v_outcomes));
  perform private.publish_event(v_a.organisation_id, 'invoice.created', 'invoice', v_id,
    jsonb_build_object('business_id', v_a.business_id, 'agreement_id', v_a.id, 'lines', v_n, 'total_cents', v_sub + v_gst),
    'invoice.created:' || v_id::text, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'billing', null, null, null, null, v_a.is_synthetic);
  return v_id;
end;
$$;

-- Sends an invoice or reminder in the client's conversation, rendered from the latest approved template of the category.
create function private.queue_invoice_email(p_invoice_id uuid, p_category text, p_reminder_kind text, p_actor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
  v_c public.conversations%rowtype;
  v_identity uuid;
  v_version uuid;
  v_seq int;
  v_msg uuid;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id;
  select cv.* into v_c from public.agreements a
  join public.negotiations n on n.id = a.negotiation_id
  join public.conversations cv on cv.id = n.conversation_id
  where a.id = v_i.agreement_id;
  if v_c.id is null then
    raise exception 'This client has no conversation to send the invoice in.' using errcode = '23514';
  end if;
  select m.sending_identity_id into v_identity from public.email_messages m
  join public.sending_identities s on s.id = m.sending_identity_id and s.status = 'approved'
  where m.conversation_id = v_c.id and m.sent_at is not null order by m.sent_at desc limit 1;
  if v_identity is null then
    raise exception 'No approved sending identity has written to this client.' using errcode = '23514';
  end if;
  select v.id into v_version from public.email_template_versions v
  join public.email_templates t on t.id = v.template_id
  where t.organisation_id = v_i.organisation_id and t.category = p_category and v.status = 'approved'
  order by v.approved_at desc nulls last limit 1;
  if v_version is null then
    raise exception 'Approve a "%" email template first; invoices and reminders are sent only from approved templates.',
      replace(p_category, '_', ' ') using errcode = '23514';
  end if;
  select count(*) into v_seq from public.email_messages m
  where m.invoice_id = v_i.id and m.reminder_kind is not distinct from p_reminder_kind;
  insert into public.email_messages (organisation_id, kind, conversation_id, business_id, contact_id, sending_identity_id,
    template_version_id, to_address, idempotency_key, created_by, origin, invoice_id, reminder_kind, is_synthetic)
  values (v_i.organisation_id, 'reply', v_c.id, v_c.business_id, v_c.contact_id, v_identity, v_version, v_c.contact_address,
    'invoice:' || v_i.id::text || ':' || coalesce(p_reminder_kind, 'invoice') || ':' || (v_seq + 1)::text,
    p_actor, 'system', v_i.id, p_reminder_kind, v_i.is_synthetic)
  returning id into v_msg;
  update public.invoices set last_message_id = v_msg where id = v_i.id;
  perform private.enqueue_email_send(v_msg, 'invoice');
  return v_msg;
end;
$$;

-- Numbers the invoice, fixes its payment reference, dates and bank details, then sends it.
create function private.issue_invoice(p_invoice_id uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
  v_b public.banking_details%rowtype;
  v_n int;
  v_prefix text;
  v_today date;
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
  update public.invoices set invoice_number = v_n, number_label = 'INV-' || lpad(v_n::text, 6, '0'),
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
      'Invoice INV-' || lpad(v_n::text, 6, '0') || ' is issued but not sent', left(sqlerrm, 500),
      jsonb_build_object('invoice_id', v_i.id), 'invoice', v_i.id, 'invoice_not_sent:' || v_i.id::text, null);
  end;
end;
$$;

-- Closes the commercial transaction when every case is final and every invoice is settled.
create function private.close_agreement_if_complete(p_agreement_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_paid bigint;
  v_n int;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  if not found or v_a.status <> 'active' then
    return;
  end if;
  if exists (select 1 from public.review_cases c where c.agreement_id = v_a.id
             and c.status not in ('closed_successful', 'closed_unsuccessful', 'not_eligible'))
     or not exists (select 1 from public.review_cases c where c.agreement_id = v_a.id)
     or exists (select 1 from public.invoices i where i.agreement_id = v_a.id
                and i.status in ('draft', 'issued', 'sent', 'partially_paid', 'overdue', 'disputed')) then
    return;
  end if;
  select coalesce(sum(i.paid_cents), 0), count(*) into v_paid, v_n from public.invoices i
  where i.agreement_id = v_a.id and i.status = 'paid';
  update public.agreements set status = 'completed', status_reason = 'Every case is final and every invoice is settled.' where id = v_a.id;
  perform private.publish_event(v_a.organisation_id, 'transaction.closed', 'agreement', v_a.id,
    jsonb_build_object('business_id', v_a.business_id, 'invoices', v_n, 'paid_cents', v_paid),
    'transaction.closed:' || v_a.id::text, 'system', null, 'billing', null, null, null, null, v_a.is_synthetic);
end;
$$;

-- Recomputes what an invoice has been paid and moves its status. Paid invoices close their cases.
create function private.apply_invoice_payments(p_invoice_id uuid, p_actor_type text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
  v_paid bigint;
  v_target text;
  v_case record;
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
  if v_target = 'paid' then
    for v_case in select l.case_id from public.invoice_lines l where l.invoice_id = v_i.id and not l.released loop
      perform private.set_case_status(v_case.case_id, 'closed_successful', 'Invoice ' || v_i.number_label || ' paid.', p_actor_type, p_actor)
      from public.review_cases c where c.id = v_case.case_id and c.status = 'removal_verified';
    end loop;
    perform private.close_agreement_if_complete(v_i.agreement_id);
  end if;
end;
$$;

create function private.allocate_payment(p_transaction_id uuid, p_invoice_id uuid, p_amount bigint, p_method text, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.bank_transactions%rowtype;
begin
  select * into v_t from public.bank_transactions t where t.id = p_transaction_id for update;
  insert into public.payment_allocations (organisation_id, transaction_id, invoice_id, amount_cents, method, allocated_by, is_synthetic)
  values (v_t.organisation_id, v_t.id, p_invoice_id, p_amount, p_method, p_actor, v_t.is_synthetic);
  update public.bank_transactions set allocated_cents = allocated_cents + p_amount, match_method = coalesce(match_method, p_method)
  where id = v_t.id;
  perform private.apply_invoice_payments(p_invoice_id, case when p_actor is null then 'automation' else 'user' end,
                                         coalesce(p_actor::text, 'payments.reconcile'));
  perform private.publish_event(v_t.organisation_id, 'payment.reconciled', 'bank_transaction', v_t.id,
    jsonb_build_object('invoice_id', p_invoice_id, 'amount_cents', p_amount, 'method', p_method),
    'payment.reconciled:' || v_t.id::text || ':' || p_invoice_id::text, case when p_actor is null then 'automation' else 'user' end,
    coalesce(p_actor::text, 'payments.reconcile'), 'billing', null, null, null, null, v_t.is_synthetic);
end;
$$;

create function private.set_transaction_status(p_transaction_id uuid, p_status text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.bank_transactions set status = p_status, note = coalesce(left(p_note, 1000), note)
  where id = p_transaction_id and status <> p_status;
end;
$$;

-- Deterministic matching: an invoice's payment reference in the transaction text first; otherwise one open invoice
-- for the same payer and amount is proposed (or allocated when enabled). Anything ambiguous goes to people.
create function private.reconcile_transaction(p_transaction_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_t public.bank_transactions%rowtype;
  v_text text;
  v_payer text;
  v_ids uuid[];
  v_i public.invoices%rowtype;
  v_out bigint;
  v_auto boolean;
begin
  select * into v_t from public.bank_transactions t where t.id = p_transaction_id for update;
  if not found or v_t.status <> 'imported' then
    return coalesce(v_t.status, 'missing');
  end if;
  v_text := upper(regexp_replace(coalesce(v_t.reference, '') || ' ' || coalesce(v_t.description, ''), '[^A-Za-z0-9]', '', 'g'));
  select array_agg(i.id) into v_ids from public.invoices i
  where i.organisation_id = v_t.organisation_id and i.payment_reference is not null and i.status <> 'draft'
    and strpos(v_text, i.payment_reference) > 0;

  if v_t.amount_cents < 0 then
    -- Money out: a refund against one referenced invoice, otherwise staff decide (fees, transfers).
    if coalesce(array_length(v_ids, 1), 0) = 1 then
      select * into v_i from public.invoices i where i.id = v_ids[1];
      if v_i.paid_cents >= -v_t.amount_cents then
        perform private.set_transaction_status(v_t.id, 'matched', null);
        perform private.allocate_payment(v_t.id, v_i.id, v_t.amount_cents, 'refund', null);
        perform private.set_transaction_status(v_t.id, 'reconciled', 'Refund against ' || v_i.number_label || '.');
        return 'reconciled';
      end if;
    end if;
    perform private.set_transaction_status(v_t.id, 'unmatched', 'Money out: check whether it is a refund, fee or transfer.');
    return 'unmatched';
  end if;

  if coalesce(array_length(v_ids, 1), 0) > 1 then
    perform private.set_transaction_status(v_t.id, 'exception', 'The text contains references of several invoices.');
    perform private.raise_exception_record(v_t.organisation_id, 'billing.ambiguous_payment', 'warning',
      'A payment matches several invoices', 'Allocate it by hand; nothing was guessed.',
      jsonb_build_object('transaction_id', v_t.id), 'bank_transaction', v_t.id, 'payment_ambiguous:' || v_t.id::text, null);
    return 'exception';
  end if;

  if coalesce(array_length(v_ids, 1), 0) = 1 then
    select * into v_i from public.invoices i where i.id = v_ids[1] for update;
    v_out := v_i.total_cents - v_i.paid_cents;
    if v_i.status in ('disputed', 'cancelled', 'written_off') or v_out <= 0 then
      perform private.set_transaction_status(v_t.id, 'exception',
        case when v_out <= 0 then 'Duplicate or overpayment: ' || v_i.number_label || ' has nothing outstanding.'
             else v_i.number_label || ' is ' || replace(v_i.status, '_', ' ') || '.' end);
      perform private.raise_exception_record(v_t.organisation_id, 'billing.payment_review', 'warning',
        'Review a payment for ' || v_i.number_label,
        case when v_out <= 0 then 'The invoice was already paid: decide on a refund or credit.'
             else 'The invoice is ' || replace(v_i.status, '_', ' ') || '; decide how to treat the payment.' end,
        jsonb_build_object('transaction_id', v_t.id, 'invoice_id', v_i.id), 'bank_transaction', v_t.id,
        'payment_review:' || v_t.id::text, null);
      return 'exception';
    end if;
    perform private.set_transaction_status(v_t.id, 'matched', null);
    perform private.allocate_payment(v_t.id, v_i.id, least(v_t.amount_cents, v_out), 'reference', null);
    if v_t.amount_cents > v_out then
      perform private.set_transaction_status(v_t.id, 'exception',
        'Overpaid by ' || private.format_aud(v_t.amount_cents - v_out) || ': refund or credit is a person''s decision.');
      perform private.raise_exception_record(v_t.organisation_id, 'billing.overpayment', 'warning',
        'Overpayment on ' || v_i.number_label, 'The excess was not allocated. Decide on a refund or credit.',
        jsonb_build_object('transaction_id', v_t.id, 'invoice_id', v_i.id), 'bank_transaction', v_t.id,
        'overpayment:' || v_t.id::text, null);
      return 'exception';
    end if;
    perform private.set_transaction_status(v_t.id, 'reconciled', 'Matched by payment reference.');
    return 'reconciled';
  end if;

  -- No reference: the same payer and exactly the outstanding amount.
  v_payer := upper(regexp_replace(coalesce(v_t.payer_name, ''), '[^A-Za-z0-9]', '', 'g'));
  select array_agg(i.id) into v_ids from public.invoices i
  where i.organisation_id = v_t.organisation_id and i.status in ('issued', 'sent', 'partially_paid', 'overdue')
    and i.total_cents - i.paid_cents = v_t.amount_cents and i.issue_date <= v_t.transaction_date
    and exists (select 1 from unnest(array[i.customer ->> 'legal_name', i.customer ->> 'business_name']) nm
                where char_length(upper(regexp_replace(coalesce(nm, ''), '[^A-Za-z0-9]', '', 'g'))) >= 4
                  and (upper(regexp_replace(nm, '[^A-Za-z0-9]', '', 'g')) = v_payer
                       or strpos(v_text, upper(regexp_replace(nm, '[^A-Za-z0-9]', '', 'g'))) > 0));
  if coalesce(array_length(v_ids, 1), 0) > 1 then
    perform private.set_transaction_status(v_t.id, 'exception', 'Several open invoices match the payer and amount.');
    return 'exception';
  end if;
  if coalesce(array_length(v_ids, 1), 0) = 1 then
    v_auto := coalesce((private.get_setting(v_t.organisation_id, 'billing.auto_match_by_name'))::boolean, false);
    if v_auto then
      perform private.set_transaction_status(v_t.id, 'matched', null);
      perform private.allocate_payment(v_t.id, v_ids[1], v_t.amount_cents, 'payer_and_amount', null);
      perform private.set_transaction_status(v_t.id, 'reconciled', 'Matched by payer and amount.');
      return 'reconciled';
    end if;
    update public.bank_transactions set proposed_invoice_id = v_ids[1] where id = v_t.id;
    perform private.set_transaction_status(v_t.id, 'unmatched', 'No reference. One open invoice matches the payer and amount: confirm it.');
    return 'unmatched';
  end if;
  perform private.set_transaction_status(v_t.id, 'unmatched', 'No invoice reference or matching payer.');
  return 'unmatched';
end;
$$;

-- Hourly: activate approved bank details, auto-issue drafts, mark overdue invoices, queue reminders. Bounded per run.
create function private.billing_hourly()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_b record;
  v_i record;
  v_s jsonb;
  v_today date;
  v_kind text;
  v_rid uuid;
  v_activated int := 0;
  v_issued int := 0;
  v_overdue int := 0;
  v_reminders int := 0;
begin
  for v_b in select b.id from public.banking_details b where b.status = 'approved' and b.effective_at <= now() limit 100 loop
    perform private.activate_banking_details(v_b.id);
    v_activated := v_activated + 1;
  end loop;

  for v_i in
    select i.id from public.invoices i
    where i.status = 'draft' and coalesce((private.get_setting(i.organisation_id, 'billing.auto_issue'))::boolean, true)
      and exists (select 1 from public.banking_details b where b.organisation_id = i.organisation_id and b.status = 'active')
      and not exists (select 1 from public.invoice_lines l join public.case_outcomes o on o.id = l.case_outcome_id
                      where l.invoice_id = i.id and o.reappeared_at is not null)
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
        v_i.number_label || ' needs a person', 'The invoice is well overdue and automated reminders have stopped. Contact the client.',
        jsonb_build_object('invoice_id', v_i.id), 'invoice', v_i.id, 'payment_escalation:' || v_i.id::text, null);
    else
      insert into public.invoice_reminders (organisation_id, invoice_id, kind, is_synthetic)
      values (v_i.organisation_id, v_i.id, v_kind, v_i.is_synthetic) returning id into v_rid;
      perform private.create_job(v_i.organisation_id, 'billing.send_reminder', jsonb_build_object('reminder_id', v_rid),
        'reminder:' || v_rid::text, gen_random_uuid(), null, 0, null, v_i.is_synthetic);
    end if;
    v_reminders := v_reminders + 1;
  end loop;
  return jsonb_build_object('banking_activated', v_activated, 'issued', v_issued, 'overdue', v_overdue, 'reminders', v_reminders);
end;
$$;

create function private.activate_banking_details(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_b public.banking_details%rowtype;
begin
  select * into v_b from public.banking_details b where b.id = p_id for update;
  if not found or v_b.status <> 'approved' then
    return;
  end if;
  update public.banking_details set status = 'superseded' where organisation_id = v_b.organisation_id and status = 'active';
  update public.banking_details set status = 'active', activated_at = now() where id = v_b.id;
  perform private.write_audit(v_b.organisation_id, 'system', null, 'banking.activated', 'banking_details', v_b.id::text,
                              null, null, private.masked_bank(v_b), null, 'billing');
  perform private.publish_event(v_b.organisation_id, 'banking.details_changed', 'banking_details', v_b.id,
    jsonb_build_object('change', 'activated', 'version', v_b.version), 'banking.details_changed:' || v_b.id::text || ':activated',
    'system', null, 'billing', null, null, null, null, v_b.is_synthetic);
  perform private.raise_exception_record(v_b.organisation_id, 'banking.details_activated', 'warning',
    'New bank details are now on invoices (version ' || v_b.version || ')',
    'Account ending ' || right(v_b.account_number, 3) || ' is now used for new invoices. If you did not expect this, act now.',
    jsonb_build_object('banking_details_id', v_b.id), 'banking_details', v_b.id, 'banking_activated:' || v_b.id::text, null);
end;
$$;

select cron.schedule('riq-billing-hourly', '29 * * * *', 'select private.billing_hourly()');

-- Invoice and reminder emails: the invoice is "sent" when its email is; failures go to people.
create function private.on_invoice_message_status()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  select * into v_i from public.invoices i where i.id = new.invoice_id;
  if not found then
    return new;
  end if;
  if new.status = 'sent' then
    if new.reminder_kind is null then
      update public.invoices set sent_at = coalesce(sent_at, now()) where id = v_i.id;
      if v_i.status = 'issued' then
        perform private.set_invoice_status(v_i.id, 'sent', 'Emailed to the client.', 'system', null);
      end if;
      perform private.publish_event(v_i.organisation_id, 'invoice.sent', 'invoice', v_i.id,
        jsonb_build_object('business_id', v_i.business_id, 'message_id', new.id), 'invoice.sent:' || new.id::text,
        'system', null, 'billing', null, null, null, null, v_i.is_synthetic);
    else
      update public.invoice_reminders set status = 'sent' where invoice_id = v_i.id and kind = new.reminder_kind;
      perform private.publish_event(v_i.organisation_id, 'invoice.reminder_sent', 'invoice', v_i.id,
        jsonb_build_object('business_id', v_i.business_id, 'kind', new.reminder_kind), 'invoice.reminder_sent:' || new.id::text,
        'system', null, 'billing', null, null, null, null, v_i.is_synthetic);
    end if;
  elsif new.status in ('blocked', 'failed', 'bounced', 'complained') then
    perform private.raise_exception_record(v_i.organisation_id, 'billing.email_not_delivered', 'warning',
      coalesce(v_i.number_label, 'An invoice') || ': the ' || coalesce(replace(new.reminder_kind, '_', ' ') || ' reminder', 'invoice email')
        || ' was not delivered',
      'The email is ' || new.status || coalesce(' (' || new.block_reason || ')', '') || '. Contact the client another way.',
      jsonb_build_object('invoice_id', v_i.id, 'message_id', new.id), 'invoice', v_i.id, 'invoice_email:' || new.id::text, null);
  end if;
  return new;
end;
$$;
create trigger email_messages_invoice_status after update of status on public.email_messages
  for each row when (new.invoice_id is not null) execute function private.on_invoice_message_status();

-- -----------------------------------------------------------------------------
-- 8. Service RPCs (worker)
-- -----------------------------------------------------------------------------
create function public.invoices_create_for_case(p_case_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_c public.review_cases%rowtype;
  v_id uuid;
  v_issued boolean := false;
begin
  select * into v_c from public.review_cases c where c.id = p_case_id and c.organisation_id = v_job.organisation_id;
  if not found or v_c.agreement_id is null then
    return jsonb_build_object('outcome', 'skipped');
  end if;
  v_id := private.create_invoice_for_agreement(v_c.agreement_id, null, false);
  if v_id is null then
    return jsonb_build_object('outcome', 'nothing_to_invoice');
  end if;
  if coalesce((private.get_setting(v_c.organisation_id, 'billing.auto_issue'))::boolean, true) then
    if exists (select 1 from public.banking_details b where b.organisation_id = v_c.organisation_id and b.status = 'active') then
      perform private.issue_invoice(v_id, null);
      v_issued := true;
    else
      perform private.raise_exception_record(v_c.organisation_id, 'billing.bank_details_missing', 'warning',
        'Invoices are waiting for bank details', 'Draft invoices are issued once an owner sets up and another approves the company bank details.',
        '{}'::jsonb, 'organisation', v_c.organisation_id, 'bank_details_missing:' || v_c.organisation_id::text, v_job.correlation_id);
    end if;
  end if;
  return jsonb_build_object('outcome', 'invoiced', 'invoice_id', v_id, 'issued', v_issued);
end;
$$;

create function public.payments_reconcile_batch(p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_t record;
  v_n int := 0;
  v_more boolean;
begin
  for v_t in
    select t.id from public.bank_transactions t
    where t.organisation_id = v_job.organisation_id and t.status = 'imported'
    order by t.transaction_date, t.created_at limit 200
  loop
    perform private.reconcile_transaction(v_t.id);
    v_n := v_n + 1;
  end loop;
  v_more := exists (select 1 from public.bank_transactions t where t.organisation_id = v_job.organisation_id and t.status = 'imported');
  if v_more then
    perform private.create_job(v_job.organisation_id, 'payments.reconcile', '{}'::jsonb,
      'reconcile:' || v_job.id::text || ':next', v_job.correlation_id, null, 0, null, v_job.is_synthetic);
  end if;
  return jsonb_build_object('processed', v_n, 'more', v_more);
end;
$$;

create function public.billing_send_reminder(p_reminder_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_r public.invoice_reminders%rowtype;
  v_i public.invoices%rowtype;
  v_msg uuid;
begin
  select * into v_r from public.invoice_reminders r where r.id = p_reminder_id and r.organisation_id = v_job.organisation_id for update;
  if not found or v_r.status <> 'queued' or v_r.message_id is not null then
    return jsonb_build_object('outcome', 'skipped', 'reason', 'not_queued');
  end if;
  select * into v_i from public.invoices i where i.id = v_r.invoice_id;
  -- Stop conditions are checked again at send time.
  if v_i.status not in ('issued', 'sent', 'partially_paid', 'overdue') or v_i.total_cents <= v_i.paid_cents
     or v_i.reminders_paused or v_i.payment_arrangement is not null then
    update public.invoice_reminders set status = 'skipped',
      detail = case when v_i.reminders_paused then 'Reminders were paused.' when v_i.payment_arrangement is not null then 'A payment arrangement is recorded.'
                    else 'The invoice is ' || replace(v_i.status, '_', ' ') || '.' end
    where id = v_r.id;
    return jsonb_build_object('outcome', 'skipped', 'reason', 'stopped');
  end if;
  begin
    v_msg := private.queue_invoice_email(v_i.id, 'payment_reminder', v_r.kind, null);
  exception when sqlstate '23514' then
    update public.invoice_reminders set status = 'skipped', detail = left(sqlerrm, 500) where id = v_r.id;
    perform private.raise_exception_record(v_i.organisation_id, 'billing.reminder_not_sent', 'warning',
      'A payment reminder for ' || v_i.number_label || ' was not sent', left(sqlerrm, 500),
      jsonb_build_object('invoice_id', v_i.id), 'invoice', v_i.id, 'reminder_not_sent:' || v_r.id::text, v_job.correlation_id);
    return jsonb_build_object('outcome', 'not_sent');
  end;
  update public.invoice_reminders set message_id = v_msg where id = v_r.id;
  return jsonb_build_object('outcome', 'queued', 'message_id', v_msg);
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Staff RPCs: banking
-- -----------------------------------------------------------------------------
create function public.propose_banking_details(p_organisation_id uuid, p_details jsonb, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'banking.manage');
  v_b public.banking_details%rowtype;
  v_unknown text;
begin
  perform private.require_mfa();
  if p_details is null or jsonb_typeof(p_details) <> 'object' then
    raise exception 'Bank details are required.' using errcode = '22023';
  end if;
  select k into v_unknown from jsonb_object_keys(p_details) k
  where k not in ('bank_name', 'account_name', 'bsb', 'account_number', 'payment_instructions', 'business_name', 'abn',
                  'business_address', 'default_payment_terms_days') limit 1;
  if v_unknown is not null then
    raise exception 'Unknown bank detail "%".', v_unknown using errcode = '22023';
  end if;
  if coalesce(regexp_replace(p_details ->> 'bsb', '[^0-9]', '', 'g'), '') !~ '^[0-9]{6}$' then
    raise exception 'The BSB must be 6 digits.' using errcode = '22023';
  end if;
  if coalesce(regexp_replace(p_details ->> 'account_number', '[^0-9]', '', 'g'), '') !~ '^[0-9]{5,10}$' then
    raise exception 'The account number must be 5 to 10 digits.' using errcode = '22023';
  end if;
  if not private.is_valid_abn(regexp_replace(coalesce(p_details ->> 'abn', ''), '[^0-9]', '', 'g')) then
    raise exception 'The ABN is not valid.' using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(p_reason)), 0) < 10 then
    raise exception 'Say why the bank details are changing (10+ characters).' using errcode = '22023';
  end if;
  if exists (select 1 from public.banking_details b where b.organisation_id = p_organisation_id and b.status in ('proposed', 'approved')) then
    raise exception 'A change is already waiting. Cancel it first.' using errcode = '23505';
  end if;
  begin
    insert into public.banking_details (organisation_id, version, bank_name, account_name, bsb, account_number, payment_instructions,
      business_name, abn, business_address, default_payment_terms_days, reason, proposed_by)
    values (p_organisation_id,
      coalesce((select max(b.version) + 1 from public.banking_details b where b.organisation_id = p_organisation_id), 1),
      btrim(p_details ->> 'bank_name'), btrim(p_details ->> 'account_name'),
      regexp_replace(p_details ->> 'bsb', '[^0-9]', '', 'g'), regexp_replace(p_details ->> 'account_number', '[^0-9]', '', 'g'),
      nullif(btrim(p_details ->> 'payment_instructions'), ''), btrim(p_details ->> 'business_name'),
      regexp_replace(p_details ->> 'abn', '[^0-9]', '', 'g'), nullif(btrim(p_details ->> 'business_address'), ''),
      coalesce((p_details ->> 'default_payment_terms_days')::int, 14), btrim(p_reason), v_user)
    returning * into v_b;
  exception when check_violation or not_null_violation or invalid_text_representation then
    raise exception 'Check the bank details: bank and account names (2+ characters), business name, and payment terms of 1–90 days.'
      using errcode = '22023';
  end;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'banking.proposed', 'banking_details', v_b.id::text,
                              p_reason, (select private.masked_bank(a) from public.banking_details a
                                         where a.organisation_id = p_organisation_id and a.status = 'active'),
                              private.masked_bank(v_b), null, 'billing');
  perform private.publish_event(p_organisation_id, 'banking.details_changed', 'banking_details', v_b.id,
    jsonb_build_object('change', 'proposed', 'version', v_b.version), 'banking.details_changed:' || v_b.id::text || ':proposed',
    'user', v_user::text, 'billing', null, null, null, null, false);
  -- Every owner and admin sees it.
  perform private.raise_exception_record(p_organisation_id, 'banking.change_proposed', 'warning',
    'A change to the company bank details was proposed',
    'New account ending ' || right(v_b.account_number, 3) || '. Another owner or admin must approve it. If you did not expect this, cancel it.',
    jsonb_build_object('banking_details_id', v_b.id), 'banking_details', v_b.id, 'banking_proposed:' || v_b.id::text, null);
  return v_b.id;
end;
$$;

create function public.decide_banking_details(p_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_b public.banking_details%rowtype;
  v_user uuid;
  v_delay int;
begin
  select * into v_b from public.banking_details b where b.id = p_id for update;
  if not found then
    raise exception 'Bank details not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'banking.manage');
  if p_decision = 'cancel' then
    -- Anyone who may manage banking can stop a change, without MFA: stopping is always safe.
    if v_b.status not in ('proposed', 'approved') then
      raise exception 'Only a waiting change can be cancelled.' using errcode = '23514';
    end if;
    if coalesce(char_length(btrim(p_note)), 0) < 5 then
      raise exception 'Say why it is cancelled (5+ characters).' using errcode = '22023';
    end if;
    update public.banking_details set status = 'cancelled', decided_by = v_user, decided_at = now(), decision_note = btrim(p_note)
    where id = v_b.id;
  elsif p_decision in ('approve', 'reject') then
    perform private.require_mfa();
    if v_b.status <> 'proposed' then
      raise exception 'This change was already decided.' using errcode = '23514';
    end if;
    if v_b.proposed_by = v_user then
      raise exception 'A change to bank details is approved by someone other than the person who proposed it.' using errcode = '42501';
    end if;
    if p_decision = 'reject' and coalesce(char_length(btrim(p_note)), 0) < 5 then
      raise exception 'Say why it is rejected (5+ characters).' using errcode = '22023';
    end if;
    v_delay := private.setting_int(v_b.organisation_id, 'billing.bank_change_delay_hours', 0, 168, 24);
    update public.banking_details set status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
      decided_by = v_user, decided_at = now(), decision_note = nullif(btrim(p_note), ''),
      effective_at = case when p_decision = 'approve' then now() + make_interval(hours => v_delay) end
    where id = v_b.id;
  else
    raise exception 'Choose approve, reject or cancel.' using errcode = '22023';
  end if;
  perform private.write_audit(v_b.organisation_id, 'user', v_user::text, 'banking.' || p_decision, 'banking_details', v_b.id::text,
                              p_note, jsonb_build_object('status', v_b.status), private.masked_bank(v_b), null, 'billing');
  perform private.publish_event(v_b.organisation_id, 'banking.details_changed', 'banking_details', v_b.id,
    jsonb_build_object('change', case p_decision when 'approve' then 'approved' when 'reject' then 'rejected' else 'cancelled' end,
                       'version', v_b.version),
    'banking.details_changed:' || v_b.id::text || ':' || p_decision, 'user', v_user::text, 'billing', null, null, null, null, false);
  if p_decision = 'approve' and v_delay = 0 then
    perform private.activate_banking_details(v_b.id);
  end if;
end;
$$;

create function public.get_banking_settings(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_permission(p_organisation_id, 'banking.manage');
  return jsonb_build_object(
    'versions', (select coalesce(jsonb_agg(to_jsonb(b) - 'organisation_id' order by b.version desc), '[]'::jsonb)
                 from (select * from public.banking_details b where b.organisation_id = p_organisation_id
                       order by b.version desc limit 50) b),
    'delay_hours', private.setting_int(p_organisation_id, 'billing.bank_change_delay_hours', 0, 168, 24),
    'session_aal', coalesce((select auth.jwt()) ->> 'aal', 'aal1')
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Staff RPCs: invoices
-- -----------------------------------------------------------------------------
create function private.lock_invoice(p_invoice_id uuid, p_permission text)
returns public.invoices language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype;
begin
  select * into v_i from public.invoices i where i.id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_i.organisation_id, p_permission);
  return v_i;
end;
$$;

create function public.create_invoice_for_agreement(p_agreement_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid;
  v_user uuid;
  v_id uuid;
begin
  select a.organisation_id into v_org from public.agreements a where a.id = p_agreement_id;
  if v_org is null then
    raise exception 'Agreement not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_org, 'invoices.manage');
  -- A person may include an outcome whose review reappeared, having applied the agreement terms.
  v_id := private.create_invoice_for_agreement(p_agreement_id, v_user, true);
  if v_id is null then
    raise exception 'There is nothing to invoice: no verified removals waiting, or the agreement bills on completion.' using errcode = '23514';
  end if;
  perform private.write_audit(v_org, 'user', v_user::text, 'invoice.created', 'invoice', v_id::text, null, null, null, null, 'billing');
  return v_id;
end;
$$;

create function public.update_invoice(p_invoice_id uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_perm text := case p_action when 'cancel' then 'invoices.cancel' when 'write_off' then 'invoices.write_off' else 'invoices.manage' end;
  v_i public.invoices%rowtype := private.lock_invoice(p_invoice_id, v_perm);
  v_user uuid := (select auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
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
    -- The cases can be invoiced again.
    update public.invoice_lines set released = true where invoice_id = v_i.id;
    update public.case_outcomes set status = 'chargeable'
    where id in (select l.case_outcome_id from public.invoice_lines l where l.invoice_id = v_i.id) and status = 'invoiced';
    update public.review_cases set invoice_id = null where invoice_id = v_i.id;
  elsif p_action = 'write_off' then
    if v_i.status not in ('overdue', 'disputed') then
      raise exception 'Only an overdue or disputed invoice can be written off.' using errcode = '23514';
    end if;
    perform private.set_invoice_status(v_i.id, 'written_off', v_reason, 'user', v_user::text);
  end if;
  perform private.write_audit(v_i.organisation_id, 'user', v_user::text, 'invoice.' || p_action, 'invoice', v_i.id::text,
                              v_reason, jsonb_build_object('status', v_i.status), null, null, 'billing');
end;
$$;

create function public.get_invoice(p_invoice_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
    'agreement_number', (select a.agreement_number from public.agreements a where a.id = v_i.agreement_id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'case_id', l.case_id, 'case_number', c.case_number,
                'description', l.description, 'quantity', l.quantity, 'unit_price_cents', l.unit_price_cents,
                'line_amount_cents', l.line_amount_cents, 'released', l.released,
                'reappeared_at', o.reappeared_at) order by c.case_number), '[]'::jsonb)
              from public.invoice_lines l join public.review_cases c on c.id = l.case_id
              join public.case_outcomes o on o.id = l.case_outcome_id
              where l.invoice_id = v_i.id),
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

-- Accounts receivable: outstanding balances by age.
create function public.get_receivables(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date;
begin
  perform private.require_permission(p_organisation_id, 'invoices.read');
  v_today := private.org_today(p_organisation_id);
  return (
    select jsonb_build_object(
      'as_of', v_today,
      'outstanding_cents', coalesce(sum(o), 0),
      'buckets', jsonb_build_object(
        'not_due', coalesce(sum(o) filter (where d <= 0), 0),
        'days_1_30', coalesce(sum(o) filter (where d between 1 and 30), 0),
        'days_31_60', coalesce(sum(o) filter (where d between 31 and 60), 0),
        'days_61_90', coalesce(sum(o) filter (where d between 61 and 90), 0),
        'days_90_plus', coalesce(sum(o) filter (where d > 90), 0)),
      'disputed_cents', coalesce(sum(o) filter (where s = 'disputed'), 0),
      'invoices', count(*),
      'by_client', coalesce((
        select jsonb_agg(x order by (x ->> 'outstanding_cents')::bigint desc) from (
          select jsonb_build_object('business_id', i.business_id, 'business_name', b.display_name,
            'outstanding_cents', sum(i.total_cents - i.paid_cents), 'invoices', count(*),
            'oldest_due_date', min(i.due_date)) as x
          from public.invoices i join public.businesses b on b.id = i.business_id
          where i.organisation_id = p_organisation_id and i.status in ('issued', 'sent', 'partially_paid', 'overdue', 'disputed')
            and i.total_cents > i.paid_cents
          group by i.business_id, b.display_name) y), '[]'::jsonb)
    )
    from (select i.total_cents - i.paid_cents as o, v_today - i.due_date as d, i.status as s from public.invoices i
          where i.organisation_id = p_organisation_id and i.status in ('issued', 'sent', 'partially_paid', 'overdue', 'disputed')
            and i.total_cents > i.paid_cents) t
  );
end;
$$;

-- Operational costs (the cost ledger) by category and provider, in AUD micro-dollars.
create function public.get_expenses(p_organisation_id uuid, p_days int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 366);
begin
  perform private.require_permission(p_organisation_id, 'costs.read');
  return jsonb_build_object(
    'days', v_days,
    'total_micros', (select coalesce(sum(e.amount_micros), 0) from public.cost_events e
                     where e.organisation_id = p_organisation_id and e.occurred_at > now() - make_interval(days => v_days)
                       and not e.is_synthetic),
    'synthetic_micros', (select coalesce(sum(e.amount_micros), 0) from public.cost_events e
                         where e.organisation_id = p_organisation_id and e.occurred_at > now() - make_interval(days => v_days)
                           and e.is_synthetic),
    'by_category', (select coalesce(jsonb_agg(x order by (x ->> 'amount_micros')::bigint desc), '[]'::jsonb) from (
      select jsonb_build_object('category_key', e.category_key, 'name', c.name, 'amount_micros', sum(e.amount_micros),
        'estimated_micros', sum(e.amount_micros) filter (where e.is_estimate), 'events', count(*),
        'synthetic', bool_and(e.is_synthetic)) as x
      from public.cost_events e join public.cost_categories c on c.key = e.category_key
      where e.organisation_id = p_organisation_id and e.occurred_at > now() - make_interval(days => v_days)
      group by e.category_key, c.name) y),
    'by_provider', (select coalesce(jsonb_agg(x order by (x ->> 'amount_micros')::bigint desc), '[]'::jsonb) from (
      select jsonb_build_object('provider_key', coalesce(e.provider_key, 'internal'), 'amount_micros', sum(e.amount_micros),
        'events', count(*)) as x
      from public.cost_events e
      where e.organisation_id = p_organisation_id and e.occurred_at > now() - make_interval(days => v_days)
      group by coalesce(e.provider_key, 'internal')) y),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'amount_micros', amount) order by d), '[]'::jsonb) from (
      select (e.occurred_at at time zone coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id),
              'Australia/Sydney'))::date as d, sum(e.amount_micros) as amount
      from public.cost_events e
      where e.organisation_id = p_organisation_id and e.occurred_at > now() - make_interval(days => v_days)
      group by 1) z)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 11. Staff RPCs: payments
-- -----------------------------------------------------------------------------
-- Rows: [{date: 'YYYY-MM-DD', amount_cents, description, reference, payer_name, bank_transaction_id}], at most 2,000 per file.
create function public.import_bank_statement(p_organisation_id uuid, p_file_name text, p_file_sha256 text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'payments.import');
  v_import uuid;
  v_row jsonb;
  v_idx int := 0;
  v_new int := 0;
  v_dup int := 0;
  v_id uuid;
  v_amount bigint;
  v_date date;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then
    raise exception 'A statement has 1 to 2,000 transactions.' using errcode = '22023';
  end if;
  if p_file_sha256 is not null and p_file_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The file fingerprint is not valid.' using errcode = '22023';
  end if;
  insert into public.bank_imports (organisation_id, source, file_name, file_sha256, row_count, imported_count, duplicate_count,
                                   imported_by, is_synthetic)
  values (p_organisation_id, 'csv', left(p_file_name, 200), p_file_sha256, jsonb_array_length(p_rows), 0, 0, v_user, false)
  returning id into v_import;
  for v_row in select e from jsonb_array_elements(p_rows) e loop
    v_idx := v_idx + 1;
    begin
      v_amount := (v_row ->> 'amount_cents')::bigint;
      v_date := (v_row ->> 'date')::date;
    exception when others then
      raise exception 'Row %: the date or amount is not valid.', v_idx using errcode = '22023';
    end;
    if v_amount is null or v_amount = 0 or v_date is null or v_date > current_date + 1 or v_date < current_date - 3650 then
      raise exception 'Row %: needs a date in the last ten years and a non-zero amount.', v_idx using errcode = '22023';
    end if;
    insert into public.bank_transactions (organisation_id, import_id, source, transaction_date, amount_cents, description, reference,
      payer_name, bank_transaction_id, dedupe_key, recorded_by)
    values (p_organisation_id, v_import, 'csv', v_date, v_amount, left(v_row ->> 'description', 500), left(v_row ->> 'reference', 200),
      left(v_row ->> 'payer_name', 200), left(v_row ->> 'bank_transaction_id', 200),
      -- Re-importing the same statement does not duplicate its lines.
      coalesce('bank:' || nullif(v_row ->> 'bank_transaction_id', ''),
               'csv:' || md5(concat_ws('|', v_date, v_amount, v_row ->> 'description', v_row ->> 'reference', v_idx))),
      v_user)
    on conflict (organisation_id, dedupe_key) do nothing
    returning id into v_id;
    if v_id is null then
      v_dup := v_dup + 1;
    else
      v_new := v_new + 1;
      if v_amount > 0 then
        perform private.publish_event(p_organisation_id, 'payment.received', 'bank_transaction', v_id,
          jsonb_build_object('amount_cents', v_amount, 'source', 'csv'), 'payment.received:' || v_id::text,
          'user', v_user::text, 'billing', null, null, null, null, false);
      end if;
    end if;
    v_id := null;
  end loop;
  update public.bank_imports set imported_count = v_new, duplicate_count = v_dup where id = v_import;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'payments.statement_imported', 'bank_import', v_import::text,
                              null, null, jsonb_build_object('file_name', p_file_name, 'rows', v_idx, 'imported', v_new,
                                                             'duplicates', v_dup), null, 'billing');
  perform private.publish_event(p_organisation_id, 'payment.statement_imported', 'bank_import', v_import,
    jsonb_build_object('rows', v_idx, 'imported', v_new, 'duplicates', v_dup), 'payment.statement_imported:' || v_import::text,
    'user', v_user::text, 'billing', null, null, null, null, false);
  if v_new > 0 then
    perform private.create_job(p_organisation_id, 'payments.reconcile', '{}'::jsonb, 'reconcile:' || v_import::text,
                               gen_random_uuid(), null, 0, null, false);
  end if;
  return jsonb_build_object('import_id', v_import, 'rows', v_idx, 'imported', v_new, 'duplicates', v_dup);
end;
$$;

-- A payment seen on the bank statement but not imported: confirmed by a person with evidence. Never from an email.
create function public.record_manual_payment(p_invoice_id uuid, p_amount_cents bigint, p_date date, p_evidence_reference text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_i public.invoices%rowtype := private.lock_invoice(p_invoice_id, 'payments.confirm');
  v_user uuid := (select auth.uid());
  v_id uuid;
begin
  if v_i.status not in ('issued', 'sent', 'partially_paid', 'overdue') then
    raise exception 'Payments are recorded against issued, unpaid invoices.' using errcode = '23514';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > v_i.total_cents - v_i.paid_cents then
    raise exception 'The amount must be between A$0.01 and the outstanding balance. Import the statement for overpayments.'
      using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(p_evidence_reference)), 0) < 5 then
    raise exception 'Identify the bank statement line that shows this payment. A customer''s email is not evidence.' using errcode = '22023';
  end if;
  if p_date is null or p_date > current_date + 1 then
    raise exception 'Give the date the money arrived.' using errcode = '22023';
  end if;
  insert into public.bank_transactions (organisation_id, source, transaction_date, amount_cents, description, reference, dedupe_key,
    status, note, evidence_reference, recorded_by, decided_by, decided_at, is_synthetic)
  values (v_i.organisation_id, 'manual', p_date, p_amount_cents, 'Confirmed by staff', v_i.payment_reference,
    'manual:' || v_i.id::text || ':' || md5(lower(btrim(p_evidence_reference))), 'imported', left(nullif(btrim(p_note), ''), 1000),
    btrim(p_evidence_reference), v_user, v_user, now(), v_i.is_synthetic)
  on conflict (organisation_id, dedupe_key) do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'This statement line was already recorded for the invoice.' using errcode = '23505';
  end if;
  perform private.publish_event(v_i.organisation_id, 'payment.received', 'bank_transaction', v_id,
    jsonb_build_object('amount_cents', p_amount_cents, 'source', 'manual'), 'payment.received:' || v_id::text,
    'user', v_user::text, 'billing', null, null, null, null, v_i.is_synthetic);
  perform private.set_transaction_status(v_id, 'matched', null);
  perform private.allocate_payment(v_id, v_i.id, p_amount_cents, 'manual', v_user);
  perform private.set_transaction_status(v_id, 'reconciled', 'Confirmed by staff with evidence.');
  perform private.write_audit(v_i.organisation_id, 'user', v_user::text, 'payment.confirmed', 'invoice', v_i.id::text, p_note, null,
    jsonb_build_object('amount_cents', p_amount_cents, 'evidence_reference', p_evidence_reference, 'transaction_id', v_id), null, 'billing');
  return v_id;
end;
$$;

-- Staff decisions on transactions the matcher could not settle.
create function public.resolve_bank_transaction(p_transaction_id uuid, p_action text, p_invoice_id uuid, p_amount_cents bigint, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.bank_transactions%rowtype;
  v_i public.invoices%rowtype;
  v_user uuid;
  v_amount bigint;
begin
  select * into v_t from public.bank_transactions t where t.id = p_transaction_id for update;
  if not found then
    raise exception 'Transaction not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_t.organisation_id, 'payments.confirm');
  if v_t.status not in ('unmatched', 'exception') then
    raise exception 'Only unmatched transactions or exceptions need a decision.' using errcode = '23514';
  end if;
  if p_action = 'allocate' then
    select * into v_i from public.invoices i where i.id = p_invoice_id and i.organisation_id = v_t.organisation_id for update;
    if not found then
      raise exception 'Invoice not found.' using errcode = 'P0002';
    end if;
    v_amount := coalesce(p_amount_cents, v_t.amount_cents - v_t.allocated_cents);
    if v_t.amount_cents > 0 and (v_amount <= 0 or v_amount > v_t.amount_cents - v_t.allocated_cents
                                 or v_amount > v_i.total_cents - v_i.paid_cents) then
      raise exception 'The amount must fit both what is left of the payment and the invoice''s outstanding balance.' using errcode = '22023';
    end if;
    if v_t.amount_cents < 0 and (v_amount >= 0 or v_amount < v_t.amount_cents - v_t.allocated_cents or -v_amount > v_i.paid_cents) then
      raise exception 'A refund can be at most what the invoice was paid.' using errcode = '22023';
    end if;
    if v_i.status not in ('issued', 'sent', 'partially_paid', 'overdue', 'paid') then
      raise exception 'Payments are allocated to issued invoices that are not disputed, cancelled or written off.' using errcode = '23514';
    end if;
    perform private.set_transaction_status(v_t.id, 'matched', coalesce(nullif(btrim(p_note), ''), 'Allocated by staff.'));
    perform private.allocate_payment(v_t.id, v_i.id, v_amount, case when v_t.amount_cents < 0 then 'refund' else 'staff' end, v_user);
    select * into v_t from public.bank_transactions t where t.id = v_t.id;
    perform private.set_transaction_status(v_t.id, case when v_t.allocated_cents = v_t.amount_cents then 'reconciled' else 'exception' end,
      case when v_t.allocated_cents = v_t.amount_cents then null else 'Part of the payment is still unallocated.' end);
  elsif p_action = 'settle' then
    -- e.g. an overpayment refunded or credited outside the system.
    if v_t.status <> 'exception' or coalesce(char_length(btrim(p_note)), 0) < 5 then
      raise exception 'Say how the rest of the payment was settled (5+ characters).' using errcode = '22023';
    end if;
    perform private.set_transaction_status(v_t.id, 'reconciled', btrim(p_note));
  elsif p_action = 'dismiss' then
    if v_t.allocated_cents <> 0 or coalesce(char_length(btrim(p_note)), 0) < 5 then
      raise exception 'Only unallocated transactions can be dismissed, with a reason (5+ characters).' using errcode = '22023';
    end if;
    perform private.set_transaction_status(v_t.id, 'dismissed', btrim(p_note));
  else
    raise exception 'Choose allocate, settle or dismiss.' using errcode = '22023';
  end if;
  update public.bank_transactions set decided_by = v_user, decided_at = now() where id = v_t.id;
  perform private.write_audit(v_t.organisation_id, 'user', v_user::text, 'payment.' || p_action, 'bank_transaction', v_t.id::text,
                              p_note, jsonb_build_object('status', v_t.status), jsonb_build_object('invoice_id', p_invoice_id,
                              'amount_cents', p_amount_cents), null, 'billing');
end;
$$;

-- -----------------------------------------------------------------------------
-- 12. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.banking_details enable row level security;
alter table public.invoice_counters enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.invoice_reminders enable row level security;
alter table public.bank_imports enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.payment_allocations enable row level security;

create policy banking_details_read on public.banking_details for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('banking.manage')));
create policy invoices_read on public.invoices for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('invoices.read')));
create policy invoice_lines_read on public.invoice_lines for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('invoices.read')));
create policy invoice_reminders_read on public.invoice_reminders for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('invoices.read')));
create policy bank_imports_read on public.bank_imports for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('payments.read')));
create policy bank_transactions_read on public.bank_transactions for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('payments.read')));
create policy payment_allocations_read on public.payment_allocations for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('payments.read')));

grant select on public.banking_details, public.invoices, public.invoice_lines, public.invoice_reminders, public.bank_imports,
  public.bank_transactions, public.payment_allocations to authenticated;
grant all on public.banking_details, public.invoice_counters, public.invoices, public.invoice_lines, public.invoice_reminders,
  public.bank_imports, public.bank_transactions, public.payment_allocations to service_role;

revoke execute on function
  public.invoices_create_for_case(uuid, uuid, uuid), public.payments_reconcile_batch(uuid, uuid),
  public.billing_send_reminder(uuid, uuid, uuid),
  public.propose_banking_details(uuid, jsonb, text), public.decide_banking_details(uuid, text, text),
  public.get_banking_settings(uuid), public.create_invoice_for_agreement(uuid), public.update_invoice(uuid, text, text),
  public.get_invoice(uuid), public.get_receivables(uuid), public.get_expenses(uuid, int),
  public.import_bank_statement(uuid, text, text, jsonb),
  public.record_manual_payment(uuid, bigint, date, text, text), public.resolve_bank_transaction(uuid, text, uuid, bigint, text)
from public, anon;

grant execute on function
  public.propose_banking_details(uuid, jsonb, text), public.decide_banking_details(uuid, text, text),
  public.get_banking_settings(uuid), public.create_invoice_for_agreement(uuid), public.update_invoice(uuid, text, text),
  public.get_invoice(uuid), public.get_receivables(uuid), public.get_expenses(uuid, int),
  public.import_bank_statement(uuid, text, text, jsonb),
  public.record_manual_payment(uuid, bigint, date, text, text), public.resolve_bank_transaction(uuid, text, uuid, bigint, text)
to authenticated;

grant execute on function
  public.invoices_create_for_case(uuid, uuid, uuid), public.payments_reconcile_batch(uuid, uuid),
  public.billing_send_reminder(uuid, uuid, uuid)
to service_role;
