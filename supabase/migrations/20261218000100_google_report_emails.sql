-- =============================================================================
-- Google report emails (owner decisions of 2026-12-17).
--
-- Staff report reviews to Google by hand (google_reports). Google then emails
-- the Google account used for reporting: "we received your request",
-- sometimes "we need more information", and a decision ("we removed the
-- review" / "the review doesn't violate our policies").
--
-- Connection (decision 1): the owner's Gmail forwards Google's review-report
-- emails (a Gmail filter) to a MailerSend inbound route; MailerSend posts each
-- one to the existing webhook /api/webhooks/email/mailersend, signed with
-- MAILERSEND_INBOUND_SECRET. No Gmail API, no OAuth.
--
--   webhook -> ingest_email_event: an email addressed to the organisation's
--              Google inbound address is stored with route 'google' and is
--              never matched to a conversation
--           -> email.received -> email.process_inbound (worker): recognises
--              Google's emails (to the Google address, or from a Google address,
--              about reviews and not a reply in one of our threads: no
--              conversation, or one found by the sender alone) and Gmail's forwarding
--              confirmation, reads them in TypeScript (src/lib/google/
--              report-email.ts) and records them with google_email_record,
--              which checks the same conditions again (fail closed), matches
--              the email to a report (Google's reference, else the business and
--              reviewer) and publishes google_email.received.
--   Google's emails never touch conversations, sequences, suppression or
--   unsubscribes: inbound_process_record refuses them.
--
-- Status (decision 2): suggest, staff confirm. Nothing changes a review's
-- status (and so an invoice) by itself. A person confirms Google's decision
-- with confirm_google_report_email, which records it through the existing
-- record_review_outcome (basis google_decision, a note naming the email) for
-- reported reviews of the matched order only. A removal is never assumed from
-- a review that seems to be missing.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Inbound emails: the Google route
-- -----------------------------------------------------------------------------
alter table public.inbound_emails
  add column route text not null default 'reply' check (route in ('reply', 'google'));

comment on column public.inbound_emails.route is
  'google: sent to the organisation''s Google inbound address, or recognised as Google''s email about a review report. Never a reply: no conversation, sequence, suppression or unsubscribe effect.';

-- -----------------------------------------------------------------------------
-- 2. Helpers (pure)
-- -----------------------------------------------------------------------------
-- An address at google.com or one of its subdomains (not Gmail users' googlemail.com).
create function private.is_google_address(p_address text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(lower(btrim(p_address)) ~ '^[^[:space:]@]+@([a-z0-9-]+\.)*google\.com$', false);
$$;

-- Google's references compare case-insensitively, without whitespace, '#', brackets or parentheses, and
-- without a leading label typed with them ("Case ID: 1-234..." is "1-234...")
-- (normaliseGoogleReference in src/lib/google/report-email.ts).
create function private.normalise_google_reference(p_reference text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(
    upper(regexp_replace(coalesce(p_reference, ''), '[[:space:]#()\[\]]', '', 'g')),
    '^(CASE|TICKET|REFERENCE|REQUEST|REPORT|REF)(ID|NUMBER|NO)?[.:]*([0-9])', '\3'), '');
$$;

-- A reviewer's name as Google and the order show it: case, spacing and a final full stop ignored.
create function private.normalise_person_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(rtrim(lower(regexp_replace(btrim(coalesce(p_name, '')), '[[:space:]]+', ' ', 'g')), '.'), '');
$$;

-- -----------------------------------------------------------------------------
-- 3. Settings: the Google inbound address and Gmail's forwarding confirmation
-- -----------------------------------------------------------------------------
create table public.google_email_settings (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  -- The MailerSend inbound route's address that the owner's Gmail forwards Google's emails to.
  inbound_address text check (inbound_address is null
                              or (char_length(inbound_address) between 3 and 254 and inbound_address = private.normalise_email(inbound_address))),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz,
  -- The latest Gmail forwarding confirmation sent to it, so the owner can finish Gmail's setup.
  forwarding_code text check (forwarding_code is null or forwarding_code ~ '^[0-9]{6,12}$'),
  forwarding_link text check (forwarding_link is null
                              or (char_length(forwarding_link) <= 2000
                                  and forwarding_link ~ '^https://(mail-settings|mail|isolated\.mail)\.google\.com/mail/[^[:space:]<>"'']*vf-[^[:space:]<>"'']+$')),
  forwarding_requested_by text check (forwarding_requested_by is null or char_length(forwarding_requested_by) <= 254),
  forwarding_received_at timestamptz,
  forwarding_inbound_id uuid references public.inbound_emails (id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index google_email_settings_address_key on public.google_email_settings (inbound_address)
  where inbound_address is not null;
create trigger google_email_settings_updated_at before update on public.google_email_settings
  for each row execute function private.set_updated_at();

comment on table public.google_email_settings is
  'Per organisation: the Google inbound address (a MailerSend inbound route) and the latest Gmail forwarding confirmation for it.';

-- -----------------------------------------------------------------------------
-- 4. Google report emails: one per recognised email, with the suggestion
-- -----------------------------------------------------------------------------
create table public.google_report_emails (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  inbound_email_id uuid not null unique references public.inbound_emails (id) on delete cascade,
  received_at timestamptz not null,
  from_address text not null check (char_length(from_address) between 3 and 254),
  -- The sender, or the From of a message forwarded by hand, is a Google address.
  google_sender boolean not null,
  subject text check (subject is null or char_length(subject) <= 998),
  body_text text check (body_text is null or char_length(body_text) <= 20000),
  -- What the email says, read by conservative rules; anything ambiguous is unknown.
  kind text not null check (kind in ('received', 'in_review', 'needs_info', 'removed', 'not_removed', 'unknown')),
  "references" text[] not null default '{}'::text[] check (cardinality("references") <= 20),
  -- {business_name, reviewer_name, review_text}: what the email names, for matching and display.
  hints jsonb not null default '{}'::jsonb check (jsonb_typeof(hints) = 'object'),
  reasons text[] not null default '{}'::text[] check (cardinality(reasons) <= 20),
  parser_version text not null check (parser_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  matched_report_id uuid references public.google_reports (id) on delete set null,
  matched_order_id uuid references public.review_orders (id) on delete set null,
  match_method text check (match_method is null or match_method in ('reference', 'business_reviewer', 'staff')),
  -- Why it is not matched (for staff), when it is not.
  match_note text check (match_note is null or char_length(match_note) <= 300),
  -- pending: a decision (or an unreadable email) waiting for a person; info: received, under review or
  -- needs information; confirmed: a person recorded Google's decision from it; dismissed: not relevant.
  status text not null check (status in ('pending', 'info', 'confirmed', 'dismissed')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) between 1 and 1000),
  confirmed_outcome text check (confirmed_outcome is null or confirmed_outcome in ('removed', 'stays_online')),
  confirmed_item_ids uuid[] not null default '{}'::uuid[] check (cardinality(confirmed_item_ids) <= 50),
  is_synthetic boolean not null default false,
  is_test boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (matched_order_id is null or match_method is not null),
  check ((status in ('confirmed', 'dismissed')) = (decided_at is not null)),
  check ((status = 'confirmed') = (confirmed_outcome is not null)),
  check (status <> 'dismissed' or decision_note is not null)
);
create index google_report_emails_org_idx on public.google_report_emails (organisation_id, received_at desc, id desc);
create index google_report_emails_pending_idx on public.google_report_emails (organisation_id) where status = 'pending';
create index google_report_emails_order_idx on public.google_report_emails (matched_order_id) where matched_order_id is not null;
create trigger google_report_emails_updated_at before update on public.google_report_emails
  for each row execute function private.set_updated_at();

comment on table public.google_report_emails is
  'Google''s emails about review reports, read and matched to a report. A suggestion only: staff confirm Google''s decision.';

-- -----------------------------------------------------------------------------
-- 5. Events, RLS and table grants
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('google_email.received', 1, 'google_report_email', 'An email from Google about a review report arrived, was read and matched (a suggestion; staff confirm).', true),
  ('google_email.changed', 1, 'google_report_email', 'Staff confirmed Google''s decision from a Google email, assigned or dismissed it, or saved its reference.', true),
  ('google_email.forwarding_confirmation', 1, 'organisation', 'Gmail''s forwarding confirmation for the Google inbound address arrived.', true),
  ('google_email.settings_changed', 1, 'organisation', 'The Google inbound address was set, changed or cleared.', true);

alter table public.google_email_settings enable row level security;
alter table public.google_report_emails enable row level security;

create policy google_email_settings_read on public.google_email_settings for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('email.settings')));
create policy google_report_emails_read on public.google_report_emails for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('orders.read')));

grant select on public.google_email_settings, public.google_report_emails to authenticated;
grant all on public.google_email_settings, public.google_report_emails to service_role;
revoke insert, update, delete, truncate, references, trigger on public.google_email_settings, public.google_report_emails
  from anon, authenticated;
revoke all on public.google_email_settings, public.google_report_emails from anon;

-- -----------------------------------------------------------------------------
-- 6. Webhook ingestion: emails to the Google inbound address are Google's
--    (latest definition: 20261216000700_outreach_test_inbox.sql; unchanged otherwise)
-- -----------------------------------------------------------------------------
create or replace function public.ingest_email_event(p_provider text, p_event jsonb, p_is_synthetic boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type text := p_event ->> 'type';
  v_event_id text := p_event ->> 'event_id';
  v_m public.email_messages%rowtype;
  v_status text;
  v_bounce text;
  v_occurred timestamptz;
  v_applied boolean := false;
  v_soft int;
  v_msg jsonb := p_event -> 'message';
  v_to text[];
  v_refs text[];
  v_from text;
  v_token text;
  v_org uuid;
  v_conv public.conversations%rowtype;
  v_method text := 'none';
  v_match text := 'unmatched';
  v_text text;
  v_sha text;
  v_dup uuid;
  v_id uuid;
  v_count int;
  v_ref text;
  v_route text := 'reply';
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'Unknown email provider.' using errcode = '22023';
  end if;
  if v_event_id is null or char_length(v_event_id) not between 1 and 300 or v_type not in ('delivery', 'inbound') then
    raise exception 'The event needs a type and an id.' using errcode = '22023';
  end if;

  if v_type = 'delivery' then
    v_status := p_event ->> 'status';
    v_bounce := p_event ->> 'bounce_type';
    if v_status not in ('delivered', 'bounced', 'complained', 'opened', 'clicked')
       or (v_status = 'bounced' and v_bounce not in ('hard', 'soft')) then
      raise exception 'Unknown delivery status.' using errcode = '22023';
    end if;
    begin
      v_occurred := coalesce((p_event ->> 'occurred_at')::timestamptz, now());
    exception when others then
      raise exception 'The event time is not valid.' using errcode = '22023';
    end;
    select * into v_m from public.email_messages m
    where m.provider_key = p_provider and m.provider_message_id = p_event ->> 'provider_message_id' for update;
    if not found then
      return jsonb_build_object('stored', false, 'reason', 'unknown_message');
    end if;
    if exists (select 1 from public.email_delivery_events e where e.provider_key = p_provider and e.provider_event_id = v_event_id) then
      return jsonb_build_object('stored', false, 'duplicate', true);
    end if;

    if v_status in ('opened', 'clicked') then
      -- Opens and clicks are counts and first times, never a status: they come
      -- only from identities with tracking on, and opens are often automatic.
      update public.email_messages set
        first_opened_at = case when v_status = 'opened' then coalesce(first_opened_at, v_occurred) else first_opened_at end,
        open_count = open_count + (v_status = 'opened')::int,
        first_clicked_at = case when v_status = 'clicked' then coalesce(first_clicked_at, v_occurred) else first_clicked_at end,
        click_count = click_count + (v_status = 'clicked')::int
      where id = v_m.id;
      v_applied := true;
    elsif v_status = 'delivered' and v_m.status = 'sent' then
      update public.email_messages set status = 'delivered', delivered_at = v_occurred where id = v_m.id;
      v_applied := true;
      perform private.publish_event(v_m.organisation_id, 'email.delivered', 'email_message', v_m.id,
        jsonb_build_object('campaign_id', v_m.campaign_id), 'email.delivered:' || v_m.id::text, 'webhook', p_provider,
        'email', null, null, null, null, v_m.is_synthetic);
    elsif v_status = 'bounced' and v_bounce = 'hard' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set status = 'bounced', bounce_type = 'hard', bounced_at = v_occurred where id = v_m.id;
      v_applied := true;
      if v_m.is_test then
        -- The test inbox bounced, not the prospect: end the test sequence only.
        if v_m.enrolment_id is not null then
          perform private.stop_enrolment(v_m.enrolment_id, 'hard_bounce', 'webhook', p_provider);
        end if;
      else
        perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'hard_bounce', v_m.contact_id, v_m.id,
                                        'The address hard-bounced.', null, v_m.is_synthetic);
        update public.business_contacts set status = 'invalid', status_reason = 'Hard bounce'
        where id = v_m.contact_id and status = 'active';
        if v_m.business_id is not null then
          perform private.stop_business_outreach(v_m.business_id, 'hard_bounce', 'webhook', p_provider);
        end if;
      end if;
    elsif v_status = 'bounced' and v_bounce = 'soft' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set bounce_type = 'soft', bounced_at = v_occurred where id = v_m.id and bounce_type is null;
      v_applied := true;
      select count(*) into v_soft from public.email_messages m
      where m.organisation_id = v_m.organisation_id and m.to_address = v_m.to_address and m.bounce_type = 'soft'
        and m.bounced_at > now() - interval '30 days';
      if v_soft >= 3 and not v_m.is_test then
        perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'soft_bounce_limit', v_m.contact_id,
                                        v_m.id, 'Three soft bounces in 30 days.', null, v_m.is_synthetic);
        if v_m.business_id is not null then
          perform private.stop_business_outreach(v_m.business_id, 'hard_bounce', 'webhook', p_provider);
        end if;
      end if;
    elsif v_status = 'complained' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set status = 'complained', complained_at = v_occurred where id = v_m.id;
      v_applied := true;
      if v_m.is_test then
        -- The test inbox reported spam, not the prospect: end the test sequence only.
        if v_m.enrolment_id is not null then
          perform private.stop_enrolment(v_m.enrolment_id, 'complaint', 'webhook', p_provider);
        end if;
      else
        perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'complaint', v_m.contact_id, v_m.id,
                                        'The recipient marked an email as spam.', null, v_m.is_synthetic);
        if v_m.business_id is not null then
          perform private.stop_business_outreach(v_m.business_id, 'complaint', 'webhook', p_provider);
        end if;
      end if;
      perform private.raise_exception_record(
        v_m.organisation_id, 'email.complaint', 'warning', 'A recipient marked an email as spam',
        'The address is suppressed and outreach to the business stopped. Review the campaign and its template.',
        jsonb_build_object('message_id', v_m.id, 'campaign_id', v_m.campaign_id), 'email_message', v_m.id,
        'email_complaint:' || v_m.id::text, null
      );
      perform private.publish_event(v_m.organisation_id, 'email.complained', 'email_message', v_m.id,
        jsonb_build_object('campaign_id', v_m.campaign_id), 'email.complained:' || v_m.id::text, 'webhook', p_provider,
        'email', null, null, null, null, v_m.is_synthetic);
    end if;
    if v_applied and v_status = 'bounced' then
      perform private.publish_event(v_m.organisation_id, 'email.bounced', 'email_message', v_m.id,
        jsonb_build_object('campaign_id', v_m.campaign_id, 'bounce_type', v_bounce),
        'email.bounced:' || v_m.id::text || ':' || v_event_id, 'webhook', p_provider, 'email', null, null, null, null,
        v_m.is_synthetic);
    end if;
    insert into public.email_delivery_events (organisation_id, provider_key, provider_event_id, message_id, event_type,
                                              bounce_type, occurred_at, applied, is_synthetic, url)
    values (v_m.organisation_id, p_provider, v_event_id, v_m.id, v_status, v_bounce, v_occurred, v_applied,
            coalesce(p_is_synthetic, false) or v_m.is_synthetic,
            case when v_status = 'clicked' then left(nullif(btrim(p_event ->> 'url'), ''), 2000) end);
    return jsonb_build_object('stored', true, 'applied', v_applied, 'message_id', v_m.id);
  end if;

  -- Inbound mail.
  if v_msg is null or jsonb_typeof(v_msg) <> 'object' then
    raise exception 'The inbound message is required.' using errcode = '22023';
  end if;
  if exists (select 1 from public.inbound_emails i where i.provider_key = p_provider and i.provider_event_id = v_event_id) then
    return jsonb_build_object('stored', false, 'duplicate', true);
  end if;
  v_from := private.normalise_email(v_msg ->> 'from_address');
  if v_from is null then
    raise exception 'The sender address is not valid.' using errcode = '22023';
  end if;
  select coalesce(array_agg(lower(btrim(x)))  filter (where x is not null), '{}') into v_to
  from jsonb_array_elements_text(coalesce(v_msg -> 'to', '[]'::jsonb)) x;
  select coalesce(array_agg(btrim(x)), '{}') into v_refs
  from (select x from jsonb_array_elements_text(coalesce(v_msg -> 'references', '[]'::jsonb)) x limit 50) r;
  v_text := left(coalesce(v_msg ->> 'text', ''), 100000);

  -- 0. Addressed to an organisation's Google inbound address (owner decision of 2026-12-17): Google's
  --    emails about review reports, forwarded by the owner's Gmail. Never a reply: no conversation is
  --    matched, so nothing stops, pauses, suppresses or unsubscribes. An address that is also a
  --    sending identity's is never taken for it (replies to that identity stay replies).
  select g.organisation_id into v_org from public.google_email_settings g
  where g.inbound_address = any (v_to)
    and not exists (select 1 from public.sending_identities s where s.from_address = g.inbound_address and s.status <> 'retired')
  limit 1;
  if v_org is not null then
    v_route := 'google';
  end if;

  -- 1. Our reply alias.
  select substring(t from '^reply\+([0-9a-f]{16,64})@') into v_token from unnest(v_to) t
  where t ~ '^reply\+[0-9a-f]{16,64}@' limit 1;
  if v_route = 'google' then
    v_token := null;
  end if;
  if v_token is not null then
    select * into v_conv from public.conversations c where c.reply_token = v_token;
    if v_conv.id is not null then
      v_method := 'alias';
    end if;
  end if;
  -- 2. In-Reply-To, then References, against our Message-IDs.
  if v_route = 'reply' and v_conv.id is null and v_msg ->> 'in_reply_to' is not null then
    select c.* into v_conv from public.email_messages m join public.conversations c on c.id = m.conversation_id
    where m.message_id_header = btrim(v_msg ->> 'in_reply_to');
    if v_conv.id is not null then
      v_method := 'in_reply_to';
    end if;
  end if;
  if v_route = 'reply' and v_conv.id is null and cardinality(v_refs) > 0 then
    select c.* into v_conv from public.email_messages m join public.conversations c on c.id = m.conversation_id
    where m.message_id_header = any (v_refs) order by m.created_at desc limit 1;
    if v_conv.id is not null then
      v_method := 'references';
    end if;
  end if;
  if v_route = 'google' then
    -- The organisation is the Google address's; the email stays unmatched to any conversation.
    null;
  elsif v_conv.id is not null then
    v_org := v_conv.organisation_id;
    v_match := 'matched';
  else
    -- 3. Sent to one of our identities: find the organisation, then the sender's conversation.
    select s.organisation_id into v_org from public.sending_identities s
    where s.from_address = any (v_to) and s.status <> 'retired' order by s.created_at limit 1;
    if v_org is null then
      return jsonb_build_object('stored', false, 'reason', 'unknown_recipient');
    end if;
    select count(*) into v_count from public.conversations c where c.organisation_id = v_org and c.contact_address = v_from;
    if v_count = 1 then
      select * into v_conv from public.conversations c where c.organisation_id = v_org and c.contact_address = v_from;
      v_method := 'sender';
      v_match := 'matched';
    elsif v_count > 1 then
      v_method := 'sender';
      v_match := 'ambiguous';
    end if;
  end if;

  v_sha := encode(sha256(convert_to(coalesce(v_msg ->> 'subject', '') || chr(30) || v_text, 'UTF8')), 'hex');
  select i.id into v_dup from public.inbound_emails i
  where i.organisation_id = v_org and i.message_id_header = nullif(btrim(v_msg ->> 'message_id'), '')
    and i.body_sha256 = v_sha limit 1;

  insert into public.inbound_emails (
    organisation_id, conversation_id, business_id, provider_key, provider_event_id, message_id_header, in_reply_to,
    "references", from_address, from_name, to_addresses, subject, text_body, attachments, auto_submitted, body_sha256,
    match_method, match_status, duplicate_of, is_synthetic, is_test, route
  ) values (
    v_org, v_conv.id, v_conv.business_id, p_provider, v_event_id, left(nullif(btrim(v_msg ->> 'message_id'), ''), 998),
    left(nullif(btrim(v_msg ->> 'in_reply_to'), ''), 998), v_refs, v_from, left(nullif(btrim(v_msg ->> 'from_name'), ''), 200),
    v_to, left(v_msg ->> 'subject', 998), v_text,
    (select coalesce(jsonb_agg(jsonb_build_object('filename', left(a ->> 'filename', 255),
                                                  'content_type', left(a ->> 'content_type', 100),
                                                  'size', (a ->> 'size')::bigint)), '[]'::jsonb)
     from (select a from jsonb_array_elements(coalesce(v_msg -> 'attachments', '[]'::jsonb)) a limit 20) x),
    coalesce((v_msg ->> 'auto_submitted')::boolean, false), v_sha, v_method, v_match, v_dup,
    coalesce(p_is_synthetic, false) or coalesce(v_conv.is_synthetic, false), coalesce(v_conv.is_test, false), v_route
  )
  returning id into v_id;

  if v_dup is null then
    perform private.publish_event(
      v_org, 'email.received', 'inbound_email', v_id,
      jsonb_build_object('provider_key', p_provider, 'match_status', v_match, 'conversation_id', v_conv.id),
      'email.received:' || v_id::text, 'webhook', p_provider, 'email', null, null, null, null,
      coalesce(p_is_synthetic, false) or coalesce(v_conv.is_synthetic, false)
    );
  end if;
  return jsonb_build_object('stored', true, 'inbound_id', v_id, 'duplicate', v_dup is not null, 'match_status', v_match);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Inbound processing (worker): the route goes to the handler; replies never
--    take Google's emails (latest definitions: 20261211001300_inbound_inbox.sql
--    and 20261216000700_outreach_test_inbox.sql; unchanged otherwise)
-- -----------------------------------------------------------------------------
create or replace function public.inbound_process_record(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid, p_classification jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_i public.inbound_emails%rowtype;
  v_c public.conversations%rowtype;
  v_category text := p_classification ->> 'category';
  v_until timestamptz;
  v_days int;
  v_contact uuid;
  v_automatic boolean;
  v_status text;
begin
  select * into v_i from public.inbound_emails i
  where i.id = p_inbound_id and i.organisation_id = v_job.organisation_id for update;
  if not found then
    raise exception 'Inbound email not found.' using errcode = 'P0002';
  end if;
  if v_i.processed_at is not null then
    return jsonb_build_object('duplicate', true);
  end if;
  -- Google's emails are never replies: they are recorded by google_email_record, never here.
  if v_i.route = 'google' then
    raise exception 'This email was sent to the Google inbound address: it is recorded as a Google report email, never as a reply.'
      using errcode = '22023';
  end if;
  if v_category is null or not (v_category = any (private.inbound_categories()))
     or coalesce(p_classification ->> 'classifier_key', '') !~ '^[a-z][a-z0-9_]{1,39}$'
     or coalesce(p_classification ->> 'classifier_version', '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$'
     or jsonb_typeof(coalesce(p_classification -> 'reasons', '[]'::jsonb)) <> 'array' then
    raise exception 'The classification is not valid.' using errcode = '22023';
  end if;
  update public.inbound_emails set
    category = v_category, classifier_key = p_classification ->> 'classifier_key',
    classifier_version = p_classification ->> 'classifier_version',
    classification_reasons = coalesce(p_classification -> 'reasons', '[]'::jsonb), processed_at = now()
  where id = v_i.id;

  if v_i.match_status <> 'matched' then
    perform private.raise_exception_record(
      v_i.organisation_id, 'email.unmatched_inbound', 'info', 'Inbound email could not be matched to a conversation',
      'It is in the inbox''s unmatched view.', jsonb_build_object('inbound_id', v_i.id, 'match_status', v_i.match_status),
      'inbound_email', v_i.id, 'unmatched_inbound:' || to_char(now(), 'YYYYMMDD'), null
    );
    -- A security threat is escalated even when unmatched.
    if v_category = 'potential_security_threat' then
      perform private.raise_exception_record(
        v_i.organisation_id, 'email.security_threat', 'critical', 'Possible payment-detail fraud in an inbound email',
        'An email asked to change bank or payment details. Nothing was changed. Verify by phone using known details.',
        jsonb_build_object('inbound_id', v_i.id), 'inbound_email', v_i.id, 'security_threat:' || v_i.id::text, null
      );
    end if;
    return jsonb_build_object('duplicate', false, 'matched', false, 'category', v_category);
  end if;

  select * into v_c from public.conversations c where c.id = v_i.conversation_id for update;
  v_automatic := v_category in ('automatic_reply', 'out_of_office');
  v_contact := v_c.contact_id;

  if v_automatic then
    -- Not a reply: sequences wait instead of stopping.
    v_days := private.setting_int(v_i.organisation_id, 'email.auto_reply_pause_days', 1, 30, 7);
    begin
      v_until := least(now() + interval '30 days',
                       coalesce((p_classification ->> 'return_date')::timestamptz, now() + make_interval(days => v_days)));
    exception when others then
      v_until := now() + make_interval(days => v_days);
    end;
    update public.campaign_enrolments set paused_until = v_until where business_id = v_c.business_id and status = 'active';
    update public.email_messages m set send_after = greatest(m.send_after, v_until)
    where m.status = 'queued' and m.enrolment_id in (
      select e.id from public.campaign_enrolments e where e.business_id = v_c.business_id and e.status = 'active');
  elsif v_c.is_test then
    -- A reply in a test conversation came from the test inbox: it ends the
    -- test sequence and changes nothing for the real business or contact.
    perform private.stop_enrolment(e.id,
      case v_category when 'unsubscribe' then 'unsubscribed' when 'complaint' then 'complaint'
                      when 'not_interested' then 'declined' else 'replied' end,
      'automation', v_job.locked_by)
    from public.campaign_enrolments e where e.conversation_id = v_c.id and e.status = 'active';
  else
    -- Any real reply stops automated marketing for the business before anything else.
    perform private.stop_business_outreach(v_c.business_id,
      case v_category when 'unsubscribe' then 'unsubscribed' when 'complaint' then 'complaint'
                      when 'not_interested' then 'declined' else 'replied' end,
      'automation', v_job.locked_by);
  end if;

  if v_category = 'unsubscribe' and not v_c.is_test then
    perform private.apply_unsubscribe(v_i.organisation_id, v_c.contact_address, v_contact, null, 'reply', v_i.is_synthetic);
  elsif v_category = 'complaint' and not v_c.is_test then
    perform private.add_suppression(v_i.organisation_id, 'address', v_c.contact_address, 'complaint', v_contact, v_i.id,
                                    'The recipient complained by reply.', null, v_i.is_synthetic);
    perform private.raise_exception_record(
      v_i.organisation_id, 'email.complaint', 'warning', 'A recipient complained by reply',
      'Outreach to the business stopped and the address is suppressed. A person should respond.',
      jsonb_build_object('inbound_id', v_i.id, 'conversation_id', v_c.id), 'conversation', v_c.id,
      'email_complaint_reply:' || v_i.id::text, null
    );
  elsif v_category = 'not_interested' and not v_c.is_test then
    perform private.add_suppression(v_i.organisation_id, 'address', v_c.contact_address, 'declined', v_contact, v_i.id,
                                    'The recipient declined by reply.', null, v_i.is_synthetic);
  elsif v_category = 'potential_security_threat' then
    update public.conversations set automation_paused = true, paused_at = now(), paused_by = null,
      pause_reason = 'Possible payment-detail fraud: automation paused.'
    where id = v_c.id;
    perform private.raise_exception_record(
      v_i.organisation_id, 'email.security_threat', 'critical', 'Possible payment-detail fraud in a reply',
      'A reply asked to change bank or payment details. Nothing was changed. Verify by phone using known details.',
      jsonb_build_object('inbound_id', v_i.id, 'conversation_id', v_c.id), 'conversation', v_c.id,
      'security_threat:' || v_i.id::text, null
    );
  end if;

  v_status := case
    when v_automatic then v_c.status
    when v_category = 'unsubscribe' then 'closed'
    else 'needs_attention' end;
  update public.conversations set
    status = case when v_status <> status then v_status else status end,
    unread_count = unread_count + 1,
    last_inbound_at = v_i.received_at, last_message_at = greatest(coalesce(last_message_at, v_i.received_at), v_i.received_at),
    awaiting = case when v_automatic then awaiting when v_category = 'unsubscribe' then null else 'us' end,
    last_category = v_category
  where id = v_c.id;

  if not v_automatic then
    perform private.publish_event(
      v_i.organisation_id, 'email.replied', 'inbound_email', v_i.id,
      jsonb_build_object('conversation_id', v_c.id, 'business_id', v_c.business_id, 'category', v_category),
      'email.replied:' || v_i.id::text, 'automation', v_job.locked_by, 'worker', v_job.correlation_id, v_job.event_id,
      null, null, v_i.is_synthetic
    );
  end if;
  return jsonb_build_object('duplicate', false, 'matched', true, 'category', v_category);
end;
$$;

create or replace function public.inbound_process_begin(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_i public.inbound_emails%rowtype;
begin
  select * into v_i from public.inbound_emails i where i.id = p_inbound_id and i.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_i.processed_at is not null then
    return jsonb_build_object('action', 'skip', 'reason', 'already_processed');
  end if;
  return jsonb_build_object('action', 'classify', 'inbound', jsonb_build_object(
    'id', v_i.id, 'subject', v_i.subject, 'text', v_i.text_body, 'from_address', v_i.from_address,
    'auto_submitted', v_i.auto_submitted, 'match_status', v_i.match_status, 'conversation_id', v_i.conversation_id,
    'received_at', v_i.received_at, 'route', v_i.route, 'match_method', v_i.match_method));
end;
$$;

-- The inbox's unmatched view lists replies only: Google's emails have their own list.
create or replace function public.list_unmatched_inbound(p_organisation_id uuid, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'inbox.read');
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', i.id, 'from_address', i.from_address, 'from_name', i.from_name, 'subject', i.subject,
            'text', left(i.text_body, 2000), 'match_status', i.match_status, 'category', i.category,
            'received_at', i.received_at, 'is_synthetic', i.is_synthetic) order by i.received_at desc), '[]'::jsonb)
          from (select * from public.inbound_emails i
                where i.organisation_id = p_organisation_id and i.conversation_id is null and i.duplicate_of is null
                  and i.route = 'reply'
                order by i.received_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) i);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Recording Google's emails (worker, after the TypeScript reading)
-- -----------------------------------------------------------------------------
-- p_parsed (src/lib/google/report-email.ts):
--   {type: 'forwarding_confirmation', parser_version, code, link, requested_by}
--   {type: 'report', parser_version, kind, reasons[], references[], hints{business_name, reviewer_name,
--    review_text}, forwarded_from_google}
-- Only an email sent to the Google inbound address, or one from a Google address and about reviews that is
-- not a reply in a thread of ours (no conversation, or one found by its sender alone), is accepted; anything
-- else is refused (it stays on the reply path). A sender-only link to a conversation is removed.
create function public.google_email_record(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid, p_parsed jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_i public.inbound_emails%rowtype;
  v_type text := p_parsed ->> 'type';
  v_version text := p_parsed ->> 'parser_version';
  v_code text;
  v_link text;
  v_requester text;
  v_kind text := p_parsed ->> 'kind';
  v_refs text[];
  v_reasons text[];
  v_hints jsonb;
  v_business text;
  v_reviewer text;
  v_review text;
  v_forwarded boolean;
  v_ids uuid[];
  v_reports uuid[];
  v_order uuid;
  v_report uuid;
  v_method text;
  v_note text;
  v_status text;
  v_id uuid;
begin
  if p_parsed is null or jsonb_typeof(p_parsed) <> 'object' then
    raise exception 'The reading of the email is required.' using errcode = '22023';
  end if;
  select * into v_i from public.inbound_emails i
  where i.id = p_inbound_id and i.organisation_id = v_job.organisation_id for update;
  if not found then
    raise exception 'Inbound email not found.' using errcode = 'P0002';
  end if;
  if v_i.processed_at is not null then
    return jsonb_build_object('duplicate', true);
  end if;
  -- Fail closed: only Google's emails are taken off the reply path.
  if not (v_i.route = 'google'
          or ((v_i.conversation_id is null or v_i.match_method = 'sender') and private.is_google_address(v_i.from_address)
              and (coalesce(v_i.subject, '') || ' ' || coalesce(v_i.text_body, '')) ~* '\mreviews?\M')) then
    raise exception 'This email is not Google''s: it was not sent to the Google inbound address, or from a Google address about a review.'
      using errcode = '22023';
  end if;
  if coalesce(v_version, '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then
    raise exception 'The reading of the email needs its parser version.' using errcode = '22023';
  end if;

  if v_type = 'forwarding_confirmation' then
    if v_i.from_address <> 'forwarding-noreply@google.com' or coalesce(v_i.subject, '') !~* 'gmail[[:space:]]+forwarding[[:space:]]+confirmation' then
      raise exception 'This is not Gmail''s forwarding confirmation.' using errcode = '22023';
    end if;
    v_code := nullif(btrim(coalesce(p_parsed ->> 'code', '')), '');
    v_link := nullif(btrim(coalesce(p_parsed ->> 'link', '')), '');
    if v_code is not null and v_code !~ '^[0-9]{6,12}$' then
      raise exception 'Gmail''s confirmation code is not valid.' using errcode = '22023';
    end if;
    -- Only Gmail's own confirm link on a Gmail settings host is ever shown to the owner.
    if v_link is not null and (char_length(v_link) > 2000
        or v_link !~ '^https://(mail-settings|mail|isolated\.mail)\.google\.com/mail/[^[:space:]<>"'']*vf-[^[:space:]<>"'']+$') then
      raise exception 'Gmail''s confirmation link is not a Gmail settings link.' using errcode = '22023';
    end if;
    v_requester := private.normalise_email(p_parsed ->> 'requested_by');
    insert into public.google_email_settings (organisation_id, forwarding_code, forwarding_link, forwarding_requested_by,
                                              forwarding_received_at, forwarding_inbound_id)
    values (v_i.organisation_id, v_code, v_link, v_requester, v_i.received_at, v_i.id)
    on conflict (organisation_id) do update set
      forwarding_code = excluded.forwarding_code,
      forwarding_link = excluded.forwarding_link,
      forwarding_requested_by = excluded.forwarding_requested_by,
      forwarding_received_at = excluded.forwarding_received_at,
      forwarding_inbound_id = excluded.forwarding_inbound_id;
    update public.inbound_emails set route = 'google', processed_at = now(), classifier_key = 'google_report',
      classifier_version = v_version, classification_reasons = '["Gmail forwarding confirmation"]'::jsonb,
      conversation_id = null, business_id = null, match_method = 'none', match_status = 'unmatched'
    where id = v_i.id;
    perform private.write_audit(
      v_i.organisation_id, 'automation', v_job.locked_by, 'google_email.forwarding_confirmation', 'organisation',
      v_i.organisation_id::text, null, null,
      jsonb_build_object('inbound_id', v_i.id, 'has_code', v_code is not null, 'has_link', v_link is not null),
      v_job.correlation_id, 'email'
    );
    perform private.publish_event(
      v_i.organisation_id, 'google_email.forwarding_confirmation', 'organisation', v_i.organisation_id,
      jsonb_build_object('has_code', v_code is not null, 'has_link', v_link is not null),
      'google_email.forwarding_confirmation:' || v_i.id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_i.is_synthetic
    );
    return jsonb_build_object('duplicate', false, 'type', 'forwarding_confirmation');
  end if;

  if v_type is distinct from 'report' then
    raise exception 'Unknown kind of Google email.' using errcode = '22023';
  end if;
  if v_kind is null or v_kind not in ('received', 'in_review', 'needs_info', 'removed', 'not_removed', 'unknown') then
    raise exception 'Unknown status in a Google email.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_parsed -> 'references', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_parsed -> 'references', '[]'::jsonb)) > 20
     or jsonb_typeof(coalesce(p_parsed -> 'reasons', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_parsed -> 'hints', '{}'::jsonb)) <> 'object' then
    raise exception 'The reading of the email is not valid.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct r), '{}'::text[]) into v_refs
  from (select private.normalise_google_reference(x) as r
        from jsonb_array_elements_text(coalesce(p_parsed -> 'references', '[]'::jsonb)) x) y
  where r is not null and char_length(r) between 3 and 100;
  select coalesce(array_agg(left(x, 200) order by n), '{}'::text[]) into v_reasons
  from (select x, n from jsonb_array_elements_text(coalesce(p_parsed -> 'reasons', '[]'::jsonb)) with ordinality as t(x, n)
        where btrim(x) <> '' limit 20) y;
  v_hints := coalesce(p_parsed -> 'hints', '{}'::jsonb);
  v_business := left(nullif(btrim(coalesce(v_hints ->> 'business_name', '')), ''), 200);
  v_reviewer := left(nullif(btrim(coalesce(v_hints ->> 'reviewer_name', '')), ''), 120);
  v_review := left(nullif(btrim(coalesce(v_hints ->> 'review_text', '')), ''), 1000);
  v_forwarded := jsonb_typeof(p_parsed -> 'forwarded_from_google') = 'boolean' and (p_parsed ->> 'forwarded_from_google')::boolean;

  -- 1. Google's reference on one of the organisation's reports.
  if cardinality(v_refs) > 0 then
    select array_agg(distinct r.id) into v_ids from public.google_reports r
    where r.organisation_id = v_i.organisation_id and r.google_reference is not null
      and private.normalise_google_reference(r.google_reference) = any (v_refs);
    if coalesce(cardinality(v_ids), 0) = 1 then
      v_report := v_ids[1];
      v_method := 'reference';
      select r.order_id into v_order from public.google_reports r where r.id = v_report;
    elsif coalesce(cardinality(v_ids), 0) > 1 then
      v_note := 'Its reference is on ' || cardinality(v_ids) || ' reports: assign it to the right one.';
    end if;
  end if;
  -- 2. The business of an open order with reviews waiting for Google, and the reviewer of one of them.
  if v_method is null and v_note is null and v_business is not null and v_reviewer is not null then
    select array_agg(distinct o.id), array_agg(distinct i.report_id) filter (where i.report_id is not null)
    into v_ids, v_reports
    from public.review_orders o
    join public.businesses b on b.id = o.business_id
    join public.review_order_items i on i.order_id = o.id and i.status = 'reported'
    where o.organisation_id = v_i.organisation_id and o.status = 'accepted'
      and b.normalised_name = private.normalise_business_name(v_business)
      and private.normalise_person_name(i.author_label) = private.normalise_person_name(v_reviewer);
    if coalesce(cardinality(v_ids), 0) = 1 then
      v_order := v_ids[1];
      v_method := 'business_reviewer';
      if coalesce(cardinality(v_reports), 0) = 1 then
        v_report := v_reports[1];
      end if;
    elsif coalesce(cardinality(v_ids), 0) > 1 then
      v_note := 'The business and reviewer match ' || cardinality(v_ids) || ' orders: assign it to the right one.';
    end if;
  end if;
  -- 3. Otherwise staff assign it.
  if v_method is null and v_note is null then
    v_note := case
      when cardinality(v_refs) > 0 then 'No report has its reference yet, and the business and reviewer did not match one order.'
      when v_business is null or v_reviewer is null then 'It names no reference, or not both the business and the reviewer.'
      else 'The business and reviewer match no review waiting for Google.' end;
  end if;

  v_status := case when v_kind in ('removed', 'not_removed', 'unknown') then 'pending' else 'info' end;
  insert into public.google_report_emails (
    organisation_id, inbound_email_id, received_at, from_address, google_sender, subject, body_text, kind, "references",
    hints, reasons, parser_version, matched_report_id, matched_order_id, match_method, match_note, status, is_synthetic, is_test
  ) values (
    v_i.organisation_id, v_i.id, v_i.received_at, v_i.from_address, private.is_google_address(v_i.from_address) or v_forwarded,
    v_i.subject, left(v_i.text_body, 20000), v_kind, v_refs,
    jsonb_build_object('business_name', v_business, 'reviewer_name', v_reviewer, 'review_text', v_review),
    v_reasons, v_version, v_report, v_order, v_method, case when v_method is null then v_note end, v_status,
    v_i.is_synthetic, v_i.is_test
  )
  returning id into v_id;
  -- Never part of a conversation: a link made by the sender alone is removed (it is not a reply).
  update public.inbound_emails set route = 'google', processed_at = now(), classifier_key = 'google_report',
    classifier_version = v_version, classification_reasons = to_jsonb(v_reasons),
    conversation_id = null, business_id = null, match_method = 'none', match_status = 'unmatched'
  where id = v_i.id;
  perform private.write_audit(
    v_i.organisation_id, 'automation', v_job.locked_by, 'google_email.received', 'google_report_email', v_id::text, null, null,
    jsonb_build_object('inbound_id', v_i.id, 'kind', v_kind, 'status', v_status, 'match_method', v_method,
                       'order_id', v_order, 'report_id', v_report),
    v_job.correlation_id, 'email'
  );
  perform private.publish_event(
    v_i.organisation_id, 'google_email.received', 'google_report_email', v_id,
    jsonb_build_object('kind', v_kind, 'status', v_status, 'matched', v_order is not null, 'match_method', v_method,
                       'order_id', v_order),
    'google_email.received:' || v_id::text, 'automation', v_job.locked_by, 'worker', v_job.correlation_id, v_job.event_id,
    null, null, v_i.is_synthetic
  );
  return jsonb_build_object('duplicate', false, 'type', 'report', 'email_id', v_id, 'kind', v_kind, 'status', v_status,
                            'matched', v_order is not null);
end;
$$;

-- Publishes google_email.changed and writes the audit row for a staff action on a Google email.
create function private.google_email_changed(p_e public.google_report_emails, p_change text, p_user uuid, p_reason text,
                                             p_before jsonb, p_after jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_after public.google_report_emails%rowtype;
begin
  select * into v_after from public.google_report_emails e where e.id = p_e.id;
  perform private.write_audit(
    p_e.organisation_id, 'user', p_user::text, 'google_email.' || p_change, 'google_report_email', p_e.id::text, p_reason,
    p_before, p_after, null, 'cases'
  );
  perform private.publish_event(
    p_e.organisation_id, 'google_email.changed', 'google_report_email', p_e.id,
    jsonb_build_object('change', p_change, 'status', v_after.status, 'order_id', v_after.matched_order_id),
    'google_email.changed:' || p_e.id::text || ':' || p_change || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', p_user::text, 'cases', null, null, null, null, p_e.is_synthetic
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Staff: the Google inbound address (Settings > Email)
-- -----------------------------------------------------------------------------
create function public.set_google_inbound_address(p_organisation_id uuid, p_address text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'email.settings');
  v_raw text := nullif(btrim(coalesce(p_address, '')), '');
  v_address text;
  v_before public.google_email_settings%rowtype;
begin
  if v_raw is not null then
    v_address := private.normalise_email(v_raw);
    if v_address is null then
      raise exception 'Enter a valid email address: the MailerSend inbound route''s address.' using errcode = '22023';
    end if;
    if private.is_google_address(v_address) or private.email_domain(v_address) in ('gmail.com', 'googlemail.com') then
      raise exception 'Use the MailerSend inbound route''s address, not a Google or Gmail address.' using errcode = '22023';
    end if;
    if v_address ~ '^reply\+' then
      raise exception 'That is a reply address. Use a separate inbound route address for Google''s emails.' using errcode = '22023';
    end if;
    -- Email to this address is never treated as a reply, so it must not be one replies arrive at.
    if exists (select 1 from public.sending_identities s where s.from_address = v_address and s.status <> 'retired') then
      raise exception 'A sending identity uses that address, and replies to it must stay replies. Use a separate inbound route address.'
        using errcode = '23514';
    end if;
    if exists (select 1 from public.outreach_policies p where p.organisation_id = p_organisation_id and p.test_inbox_address = v_address) then
      raise exception 'That is the test inbox. Use a separate inbound route address for Google''s emails.' using errcode = '23514';
    end if;
    if exists (select 1 from public.google_email_settings g where g.inbound_address = v_address and g.organisation_id <> p_organisation_id) then
      raise exception 'Another organisation already uses that address.' using errcode = '23505';
    end if;
  end if;
  select * into v_before from public.google_email_settings g where g.organisation_id = p_organisation_id for update;
  insert into public.google_email_settings (organisation_id, inbound_address, changed_by, changed_at)
  values (p_organisation_id, v_address, v_user, now())
  on conflict (organisation_id) do update set
    inbound_address = excluded.inbound_address,
    changed_by = excluded.changed_by,
    changed_at = excluded.changed_at,
    -- A new address needs Gmail's confirmation again.
    forwarding_code = case when google_email_settings.inbound_address is distinct from excluded.inbound_address then null
                           else google_email_settings.forwarding_code end,
    forwarding_link = case when google_email_settings.inbound_address is distinct from excluded.inbound_address then null
                           else google_email_settings.forwarding_link end,
    forwarding_requested_by = case when google_email_settings.inbound_address is distinct from excluded.inbound_address then null
                                   else google_email_settings.forwarding_requested_by end,
    forwarding_received_at = case when google_email_settings.inbound_address is distinct from excluded.inbound_address then null
                                  else google_email_settings.forwarding_received_at end,
    forwarding_inbound_id = case when google_email_settings.inbound_address is distinct from excluded.inbound_address then null
                                 else google_email_settings.forwarding_inbound_id end;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'google_email.settings_changed', 'organisation', p_organisation_id::text, null,
    jsonb_build_object('inbound_address', v_before.inbound_address), jsonb_build_object('inbound_address', v_address),
    null, 'email'
  );
  perform private.publish_event(
    p_organisation_id, 'google_email.settings_changed', 'organisation', p_organisation_id,
    jsonb_build_object('address_set', v_address is not null),
    'google_email.settings_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, false
  );
  return jsonb_build_object('inbound_address', v_address);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Staff: Google's emails
-- -----------------------------------------------------------------------------

-- Records Google's decision from one of its emails, for reported reviews of the matched order, through
-- the existing record_review_outcome (basis: Google's decision; the note names the email). One call per
-- review, so every rule of the outcome (and the order's completion) applies unchanged.
create function public.confirm_google_report_email(p_email_id uuid, p_item_ids uuid[], p_outcome text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.google_report_emails%rowtype;
  v_user uuid;
  v_ids uuid[] := array(select distinct x from unnest(coalesce(p_item_ids, '{}'::uuid[])) x where x is not null);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_expected text;
  v_tz text;
  v_evidence text;
  v_item uuid;
begin
  select * into v_e from public.google_report_emails e where e.id = p_email_id for update;
  if not found then
    raise exception 'Google email not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'cases.verify');
  if v_e.status not in ('pending', 'info') then
    raise exception 'This Google email is already confirmed or dismissed.' using errcode = '23514';
  end if;
  if v_e.matched_order_id is null then
    raise exception 'Assign the email to a report first: it is not matched to an order.' using errcode = '23514';
  end if;
  if p_outcome is null or p_outcome not in ('removed', 'stays_online') then
    raise exception 'Choose removed or stays online.' using errcode = '22023';
  end if;
  if cardinality(v_ids) = 0 then
    raise exception 'Choose the reviews Google decided.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'Choose at most 50 reviews.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  -- Going against the reading, or trusting an email that is not from Google, needs the person's own words.
  v_expected := case v_e.kind when 'removed' then 'removed' when 'not_removed' then 'stays_online' end;
  if (v_expected is distinct from p_outcome or not v_e.google_sender) and coalesce(char_length(v_note), 0) < 10 then
    raise exception 'Say what Google''s email says (at least 10 characters): %', case
      when not v_e.google_sender then 'it is not from a Google address.'
      when v_expected is null then 'the CRM could not read a decision in it.'
      else 'your decision differs from what the CRM read.' end
      using errcode = '22023';
  end if;
  if (select count(*) from public.review_order_items i
      where i.id = any (v_ids) and i.organisation_id = v_e.organisation_id and i.order_id = v_e.matched_order_id
        and i.status = 'reported') <> cardinality(v_ids) then
    raise exception 'Only reviews of the matched order that are reported and waiting for Google''s decision can be confirmed.'
      using errcode = '23514';
  end if;
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_e.organisation_id;
  v_evidence := left(
    'Google''s email of ' || to_char(v_e.received_at at time zone v_tz, 'FMDD FMMonth YYYY')
    || ' ("' || left(coalesce(nullif(btrim(v_e.subject), ''), 'no subject'), 150) || '")'
    || case when cardinality(v_e."references") > 0 then ', reference ' || array_to_string(v_e."references", ', ') else '' end
    || case when v_note is not null then ': ' || v_note else '.' end,
    1000);
  foreach v_item in array v_ids loop
    perform public.record_review_outcome(v_item, p_outcome, 'google_decision', v_evidence);
  end loop;
  update public.google_report_emails set status = 'confirmed', decided_by = v_user, decided_at = now(), decision_note = v_note,
    confirmed_outcome = p_outcome, confirmed_item_ids = v_ids
  where id = v_e.id;
  perform private.google_email_changed(v_e, 'confirmed', v_user, v_note,
    jsonb_build_object('status', v_e.status),
    jsonb_build_object('status', 'confirmed', 'outcome', p_outcome, 'items', to_jsonb(v_ids), 'order_id', v_e.matched_order_id));
  return jsonb_build_object('email_id', v_e.id, 'status', 'confirmed', 'outcome', p_outcome, 'items', cardinality(v_ids));
end;
$$;

-- Matches an email to a report of an open order by hand.
create function public.assign_google_report_email(p_email_id uuid, p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.google_report_emails%rowtype;
  v_user uuid;
  v_r public.google_reports%rowtype;
  v_status text;
begin
  select * into v_e from public.google_report_emails e where e.id = p_email_id for update;
  if not found then
    raise exception 'Google email not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'orders.manage');
  if v_e.status not in ('pending', 'info') then
    raise exception 'This Google email is already confirmed or dismissed.' using errcode = '23514';
  end if;
  select * into v_r from public.google_reports r where r.id = p_report_id and r.organisation_id = v_e.organisation_id;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  select o.status into v_status from public.review_orders o where o.id = v_r.order_id;
  if v_status <> 'accepted' then
    raise exception 'Choose a report of an open order.' using errcode = '23514';
  end if;
  update public.google_report_emails set matched_report_id = v_r.id, matched_order_id = v_r.order_id, match_method = 'staff',
    match_note = null
  where id = v_e.id;
  perform private.google_email_changed(v_e, 'assigned', v_user, null,
    jsonb_build_object('report_id', v_e.matched_report_id, 'order_id', v_e.matched_order_id, 'match_method', v_e.match_method),
    jsonb_build_object('report_id', v_r.id, 'order_id', v_r.order_id, 'match_method', 'staff'));
  return jsonb_build_object('email_id', v_e.id, 'report_id', v_r.id, 'order_id', v_r.order_id);
end;
$$;

-- Sets an email aside: not about our reports, a duplicate, or handled another way.
create function public.dismiss_google_report_email(p_email_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.google_report_emails%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_e from public.google_report_emails e where e.id = p_email_id for update;
  if not found then
    raise exception 'Google email not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'orders.manage');
  if v_e.status not in ('pending', 'info') then
    raise exception 'This Google email is already confirmed or dismissed.' using errcode = '23514';
  end if;
  if v_reason is null or char_length(v_reason) not between 3 and 500 then
    raise exception 'Say why the email is dismissed (3 to 500 characters).' using errcode = '22023';
  end if;
  update public.google_report_emails set status = 'dismissed', decided_by = v_user, decided_at = now(), decision_note = v_reason
  where id = v_e.id;
  perform private.google_email_changed(v_e, 'dismissed', v_user, v_reason,
    jsonb_build_object('status', v_e.status), jsonb_build_object('status', 'dismissed'));
  return jsonb_build_object('email_id', v_e.id, 'status', 'dismissed');
end;
$$;

-- Stores a reference from Google's email on its report (which has none yet), through the existing
-- set_google_reference. Later emails then match the report by reference.
create function public.save_google_reference_from_email(p_email_id uuid, p_reference text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.google_report_emails%rowtype;
  v_user uuid;
  v_ref text := private.normalise_google_reference(p_reference);
  v_r public.google_reports%rowtype;
begin
  select * into v_e from public.google_report_emails e where e.id = p_email_id for update;
  if not found then
    raise exception 'Google email not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_e.organisation_id, 'cases.manage');
  if v_e.matched_report_id is null then
    raise exception 'Match the email to a report first.' using errcode = '23514';
  end if;
  if v_ref is null or not (v_ref = any (v_e."references")) then
    raise exception 'Choose one of the references in Google''s email.' using errcode = '22023';
  end if;
  select * into v_r from public.google_reports r where r.id = v_e.matched_report_id for update;
  if v_r.google_reference is not null then
    raise exception 'This report already has Google''s reference.' using errcode = '23514';
  end if;
  perform public.set_google_reference(v_r.id, v_ref);
  perform private.google_email_changed(v_e, 'reference_saved', v_user, null,
    jsonb_build_object('report_id', v_r.id, 'google_reference', null),
    jsonb_build_object('report_id', v_r.id, 'google_reference', v_ref));
  return jsonb_build_object('email_id', v_e.id, 'report_id', v_r.id, 'google_reference', v_ref);
end;
$$;

-- -----------------------------------------------------------------------------
-- 11. Read model: the Google emails list (Orders > Google emails, and one order's in the customer file)
-- -----------------------------------------------------------------------------
create function public.get_google_report_emails(p_organisation_id uuid, p_order_id uuid default null, p_limit int default 500)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_emails jsonb;
  v_orders uuid[];
begin
  perform private.require_permission(p_organisation_id, 'orders.read');
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'received_at', e.received_at, 'from_address', e.from_address, 'google_sender', e.google_sender,
           'subject', e.subject, 'snippet', left(regexp_replace(coalesce(e.body_text, ''), '[[:space:]]+', ' ', 'g'), 280),
           'kind', e.kind, 'references', to_jsonb(e."references"), 'hints', e.hints, 'reasons', to_jsonb(e.reasons),
           'match_method', e.match_method, 'match_note', e.match_note, 'status', e.status, 'decided_by', e.decided_by,
           'decided_at', e.decided_at, 'decision_note', e.decision_note, 'confirmed_outcome', e.confirmed_outcome,
           'confirmed_item_ids', to_jsonb(e.confirmed_item_ids), 'is_test', e.is_test,
           'order', case when o.id is null then null else jsonb_build_object(
             'id', o.id, 'order_label', o.order_label, 'business_id', o.business_id, 'business_name', b.display_name,
             'status', o.status) end,
           'report', case when r.id is null then null else jsonb_build_object(
             'id', r.id, 'part', r.part, 'channel', r.channel, 'google_reference', r.google_reference) end
         ) order by e.received_at desc, e.id desc), '[]'::jsonb),
         array_agg(distinct e.matched_order_id) filter (where e.matched_order_id is not null and e.status in ('pending', 'info'))
  into v_emails, v_orders
  from (select * from public.google_report_emails x
        where x.organisation_id = p_organisation_id and (p_order_id is null or x.matched_order_id = p_order_id)
        order by x.received_at desc, x.id desc limit v_limit) e
  left join public.review_orders o on o.id = e.matched_order_id
  left join public.businesses b on b.id = o.business_id
  left join public.google_reports r on r.id = e.matched_report_id;

  return jsonb_build_object(
    'emails', v_emails,
    -- The reviews a confirmation can apply to: reported and waiting, in the orders of open emails.
    'reported_items', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', i.id, 'order_id', i.order_id, 'report_id', i.report_id, 'rating', i.rating,
               'published_at', i.published_at, 'author_label', i.author_label) order by i.order_id, i.published_at desc), '[]'::jsonb)
      from public.review_order_items i
      where i.organisation_id = p_organisation_id and i.status = 'reported'
        and i.order_id = any (coalesce(v_orders, '{}'::uuid[]))),
    -- Reports an email can be assigned to: every part of every open order.
    'open_reports', case when p_order_id is not null then '[]'::jsonb else (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'order_id', r.order_id, 'order_label', o.order_label, 'business_name', b.display_name,
               'part', r.part, 'channel', r.channel, 'google_reference', r.google_reference, 'reported_at', r.reported_at,
               'waiting', (select count(*) from public.review_order_items i where i.report_id = r.id and i.status = 'reported'))
             order by r.reported_at desc), '[]'::jsonb)
      from (select * from public.google_reports x where x.organisation_id = p_organisation_id
            order by x.reported_at desc limit 1000) r
      join public.review_orders o on o.id = r.order_id and o.status = 'accepted'
      left join public.businesses b on b.id = o.business_id) end,
    'counts', (
      select jsonb_build_object(
        'total', count(*),
        'pending', count(*) filter (where e.status = 'pending'),
        'info', count(*) filter (where e.status = 'info'),
        'confirmed', count(*) filter (where e.status = 'confirmed'),
        'dismissed', count(*) filter (where e.status = 'dismissed'),
        'unmatched', count(*) filter (where e.status in ('pending', 'info') and e.matched_order_id is null),
        'needs_info', count(*) filter (where e.status = 'info' and e.kind = 'needs_info'))
      from public.google_report_emails e
      where e.organisation_id = p_organisation_id and (p_order_id is null or e.matched_order_id = p_order_id)),
    'last_received_at', (
      select max(e.received_at) from public.google_report_emails e
      where e.organisation_id = p_organisation_id and (p_order_id is null or e.matched_order_id = p_order_id))
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 12. Function grants
-- -----------------------------------------------------------------------------
revoke execute on function
  private.is_google_address(text),
  private.normalise_google_reference(text),
  private.normalise_person_name(text),
  private.google_email_changed(public.google_report_emails, text, uuid, text, jsonb, jsonb)
from public, anon, authenticated;

revoke execute on function
  public.google_email_record(uuid, uuid, uuid, jsonb),
  public.set_google_inbound_address(uuid, text),
  public.confirm_google_report_email(uuid, uuid[], text, text),
  public.assign_google_report_email(uuid, uuid),
  public.dismiss_google_report_email(uuid, text),
  public.save_google_reference_from_email(uuid, text),
  public.get_google_report_emails(uuid, uuid, int)
from public, anon, authenticated;

grant execute on function public.google_email_record(uuid, uuid, uuid, jsonb) to service_role;

grant execute on function
  public.set_google_inbound_address(uuid, text),
  public.confirm_google_report_email(uuid, uuid[], text, text),
  public.assign_google_report_email(uuid, uuid),
  public.dismiss_google_report_email(uuid, text),
  public.save_google_reference_from_email(uuid, text),
  public.get_google_report_emails(uuid, uuid, int)
to authenticated;
