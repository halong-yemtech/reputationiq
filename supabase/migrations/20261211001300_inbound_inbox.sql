-- =============================================================================
-- Phase 4 (3 of 3): inbound email, delivery events, unsubscribe and the
-- unified inbox (specification §10–12; EMAIL_ENGINE.md §4.3–4.6, §6, §8).
--
--   POST /api/webhooks/email/[provider] verifies the signature, then calls
--   ingest_email_event (service role):
--     delivery events -> message status, suppression on hard bounce and
--                        complaint, sequence stops (applied in the same
--                        transaction; out-of-order events are recorded, not applied)
--     inbound mail    -> organisation and conversation matched by reply alias,
--                        In-Reply-To / References, then sender; stored;
--                        email.received -> email.process_inbound
--   email.process_inbound classifies deterministically (rules; AI
--   classification arrives in Phase 5) and applies the effects:
--     any real reply stops the business's sequences before anything else;
--     automatic replies pause them; unsubscribe and complaint suppress;
--     a request to change bank details is a security threat (critical).
--   Inbound text is data. It never changes settings, prices, payment details
--   or permissions, and links in it are never fetched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and read access
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('inbox.read', 'outreach', 'Read conversations and inbound email in the unified inbox.', false),
  ('inbox.reply', 'outreach', 'Take over conversations, reply as staff and change conversation status.', false),
  ('inbox.resume_automation', 'outreach', 'Resume automation on a conversation a person took over.', false);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key from public.roles r cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('inbox.read', 'inbox.reply', 'inbox.resume_automation');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'inbox.read'), ('operations', 'inbox.reply'), ('operations', 'inbox.resume_automation'),
  ('sales', 'inbox.read'), ('sales', 'inbox.reply'),
  ('finance', 'inbox.read');

drop policy email_messages_read on public.email_messages;
drop policy conversations_read on public.conversations;
create policy email_messages_read on public.email_messages
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read'))
                                     or organisation_id in (select private.permitted_org_ids('inbox.read')));
create policy conversations_read on public.conversations
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read'))
                                     or organisation_id in (select private.permitted_org_ids('inbox.read')));

-- -----------------------------------------------------------------------------
-- 2. Inbound email
-- -----------------------------------------------------------------------------
create function private.inbound_categories()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['interested', 'asking_for_price', 'requesting_information', 'ready_to_proceed', 'negotiating',
               'counteroffer', 'not_interested', 'unsubscribe', 'complaint', 'automatic_reply', 'out_of_office',
               'payment_confirmation', 'evidence_submission', 'existing_customer_enquiry', 'unknown',
               'potential_security_threat'];
$$;

create table public.inbound_emails (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete set null,
  business_id uuid references public.businesses (id) on delete set null,
  provider_key text not null,
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 300),
  message_id_header text check (message_id_header is null or char_length(message_id_header) <= 998),
  in_reply_to text check (in_reply_to is null or char_length(in_reply_to) <= 998),
  "references" text[] not null default '{}'::text[] check (cardinality("references") <= 50),
  from_address text not null check (char_length(from_address) between 3 and 254),
  from_name text check (from_name is null or char_length(from_name) <= 200),
  to_addresses text[] not null default '{}'::text[] check (cardinality(to_addresses) <= 50),
  subject text check (subject is null or char_length(subject) <= 998),
  -- Plain text only. HTML is converted to text on receipt and never rendered in the app.
  text_body text check (text_body is null or char_length(text_body) <= 100000),
  -- Attachment metadata only; files are not stored in Phase 4 (evidence handling is Phase 6).
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  auto_submitted boolean not null default false,
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  match_method text not null check (match_method in ('alias', 'in_reply_to', 'references', 'sender', 'none')),
  match_status text not null check (match_status in ('matched', 'unmatched', 'ambiguous')),
  duplicate_of uuid references public.inbound_emails (id) on delete set null,
  category text check (category is null or category = any (private.inbound_categories())),
  classifier_key text,
  classifier_version text,
  classification_reasons jsonb check (classification_reasons is null or jsonb_typeof(classification_reasons) = 'array'),
  processed_at timestamptz,
  is_synthetic boolean not null default false,
  received_at timestamptz not null default now(),
  unique (provider_key, provider_event_id)
);

create index inbound_emails_conversation_idx on public.inbound_emails (conversation_id, received_at);
create index inbound_emails_org_idx on public.inbound_emails (organisation_id, received_at desc, id desc);
create index inbound_emails_message_id_idx on public.inbound_emails (organisation_id, message_id_header);

-- -----------------------------------------------------------------------------
-- 3. Events and handler
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('email.received', 1, 'inbound_email', 'An inbound email was received and stored.', true),
  ('email.replied', 1, 'inbound_email', 'A matched reply was processed (sequences stopped, category recorded).', true),
  ('conversation.changed', 1, 'conversation', 'A conversation was taken over, resumed, replied to, closed or reopened.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('email.process_inbound', 'Classifies one inbound email with deterministic rules and applies the outreach effects.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('email.received', 'email.process_inbound');

-- -----------------------------------------------------------------------------
-- 4. Internals
-- -----------------------------------------------------------------------------
create function private.conversation_changed(p_conversation_id uuid, p_change text, p_actor_type text, p_actor_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.conversations%rowtype;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id;
  perform private.publish_event(
    v_c.organisation_id, 'conversation.changed', 'conversation', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'change', p_change, 'status', v_c.status,
                       'automation_paused', v_c.automation_paused),
    'conversation.changed:' || v_c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    p_actor_type, p_actor_id, 'inbox', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

-- Unsubscribe by link, one-click or reply: suppress the address and stop outreach to it at once.
create function private.apply_unsubscribe(
  p_organisation_id uuid, p_address text, p_contact_id uuid, p_message_id uuid, p_channel text, p_is_synthetic boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_already boolean;
  v_business uuid;
begin
  v_already := (private.suppression_for(p_organisation_id, p_address)).id is not null;
  perform private.add_suppression(p_organisation_id, 'address', p_address, 'unsubscribe', p_contact_id, p_message_id,
                                  'Recipient unsubscribed (' || p_channel || ').', null, p_is_synthetic);
  for v_business in
    select distinct c.business_id from public.business_contacts c
    where c.organisation_id = p_organisation_id and c.kind = 'email' and c.value = private.normalise_email(p_address)
  loop
    perform private.stop_business_outreach(v_business, 'unsubscribed', 'system', null);
  end loop;
  if not v_already and p_contact_id is not null then
    select c.business_id into v_business from public.business_contacts c where c.id = p_contact_id;
    perform private.publish_event(
      p_organisation_id, 'contact.unsubscribed', 'business_contact', p_contact_id,
      jsonb_build_object('business_id', v_business, 'channel', p_channel, 'message_id', p_message_id),
      'contact.unsubscribed:' || p_contact_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
      'system', null, 'email', null, null, null, null, coalesce(p_is_synthetic, false)
    );
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Webhook ingestion (service role; called after signature verification)
-- -----------------------------------------------------------------------------
create function public.ingest_email_event(p_provider text, p_event jsonb, p_is_synthetic boolean default false)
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
    if v_status not in ('delivered', 'bounced', 'complained') or (v_status = 'bounced' and v_bounce not in ('hard', 'soft')) then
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

    if v_status = 'delivered' and v_m.status = 'sent' then
      update public.email_messages set status = 'delivered', delivered_at = v_occurred where id = v_m.id;
      v_applied := true;
      perform private.publish_event(v_m.organisation_id, 'email.delivered', 'email_message', v_m.id,
        jsonb_build_object('campaign_id', v_m.campaign_id), 'email.delivered:' || v_m.id::text, 'webhook', p_provider,
        'email', null, null, null, null, v_m.is_synthetic);
    elsif v_status = 'bounced' and v_bounce = 'hard' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set status = 'bounced', bounce_type = 'hard', bounced_at = v_occurred where id = v_m.id;
      v_applied := true;
      perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'hard_bounce', v_m.contact_id, v_m.id,
                                      'The address hard-bounced.', null, v_m.is_synthetic);
      update public.business_contacts set status = 'invalid', status_reason = 'Hard bounce'
      where id = v_m.contact_id and status = 'active';
      if v_m.business_id is not null then
        perform private.stop_business_outreach(v_m.business_id, 'hard_bounce', 'webhook', p_provider);
      end if;
    elsif v_status = 'bounced' and v_bounce = 'soft' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set bounce_type = 'soft', bounced_at = v_occurred where id = v_m.id and bounce_type is null;
      v_applied := true;
      select count(*) into v_soft from public.email_messages m
      where m.organisation_id = v_m.organisation_id and m.to_address = v_m.to_address and m.bounce_type = 'soft'
        and m.bounced_at > now() - interval '30 days';
      if v_soft >= 3 then
        perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'soft_bounce_limit', v_m.contact_id,
                                        v_m.id, 'Three soft bounces in 30 days.', null, v_m.is_synthetic);
        if v_m.business_id is not null then
          perform private.stop_business_outreach(v_m.business_id, 'hard_bounce', 'webhook', p_provider);
        end if;
      end if;
    elsif v_status = 'complained' and v_m.status in ('sent', 'delivered') then
      update public.email_messages set status = 'complained', complained_at = v_occurred where id = v_m.id;
      v_applied := true;
      perform private.add_suppression(v_m.organisation_id, 'address', v_m.to_address, 'complaint', v_m.contact_id, v_m.id,
                                      'The recipient marked an email as spam.', null, v_m.is_synthetic);
      if v_m.business_id is not null then
        perform private.stop_business_outreach(v_m.business_id, 'complaint', 'webhook', p_provider);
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
                                              bounce_type, occurred_at, applied, is_synthetic)
    values (v_m.organisation_id, p_provider, v_event_id, v_m.id, v_status, v_bounce, v_occurred, v_applied,
            coalesce(p_is_synthetic, false) or v_m.is_synthetic);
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

  -- 1. Our reply alias.
  select substring(t from '^reply\+([0-9a-f]{16,64})@') into v_token from unnest(v_to) t
  where t ~ '^reply\+[0-9a-f]{16,64}@' limit 1;
  if v_token is not null then
    select * into v_conv from public.conversations c where c.reply_token = v_token;
    if v_conv.id is not null then
      v_method := 'alias';
    end if;
  end if;
  -- 2. In-Reply-To, then References, against our Message-IDs.
  if v_conv.id is null and v_msg ->> 'in_reply_to' is not null then
    select c.* into v_conv from public.email_messages m join public.conversations c on c.id = m.conversation_id
    where m.message_id_header = btrim(v_msg ->> 'in_reply_to');
    if v_conv.id is not null then
      v_method := 'in_reply_to';
    end if;
  end if;
  if v_conv.id is null and cardinality(v_refs) > 0 then
    select c.* into v_conv from public.email_messages m join public.conversations c on c.id = m.conversation_id
    where m.message_id_header = any (v_refs) order by m.created_at desc limit 1;
    if v_conv.id is not null then
      v_method := 'references';
    end if;
  end if;
  if v_conv.id is not null then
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
    match_method, match_status, duplicate_of, is_synthetic
  ) values (
    v_org, v_conv.id, v_conv.business_id, p_provider, v_event_id, left(nullif(btrim(v_msg ->> 'message_id'), ''), 998),
    left(nullif(btrim(v_msg ->> 'in_reply_to'), ''), 998), v_refs, v_from, left(nullif(btrim(v_msg ->> 'from_name'), ''), 200),
    v_to, left(v_msg ->> 'subject', 998), v_text,
    (select coalesce(jsonb_agg(jsonb_build_object('filename', left(a ->> 'filename', 255),
                                                  'content_type', left(a ->> 'content_type', 100),
                                                  'size', (a ->> 'size')::bigint)), '[]'::jsonb)
     from (select a from jsonb_array_elements(coalesce(v_msg -> 'attachments', '[]'::jsonb)) a limit 20) x),
    coalesce((v_msg ->> 'auto_submitted')::boolean, false), v_sha, v_method, v_match, v_dup,
    coalesce(p_is_synthetic, false) or coalesce(v_conv.is_synthetic, false)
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
-- 6. Inbound processing (worker)
-- -----------------------------------------------------------------------------
create function public.inbound_process_begin(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid)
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
    'received_at', v_i.received_at));
end;
$$;

create function public.inbound_process_record(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid, p_classification jsonb)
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
  else
    -- Any real reply stops automated marketing for the business before anything else.
    perform private.stop_business_outreach(v_c.business_id,
      case v_category when 'unsubscribe' then 'unsubscribed' when 'complaint' then 'complaint'
                      when 'not_interested' then 'declined' else 'replied' end,
      'automation', v_job.locked_by);
  end if;

  if v_category = 'unsubscribe' then
    perform private.apply_unsubscribe(v_i.organisation_id, v_c.contact_address, v_contact, null, 'reply', v_i.is_synthetic);
  elsif v_category = 'complaint' then
    perform private.add_suppression(v_i.organisation_id, 'address', v_c.contact_address, 'complaint', v_contact, v_i.id,
                                    'The recipient complained by reply.', null, v_i.is_synthetic);
    perform private.raise_exception_record(
      v_i.organisation_id, 'email.complaint', 'warning', 'A recipient complained by reply',
      'Outreach to the business stopped and the address is suppressed. A person should respond.',
      jsonb_build_object('inbound_id', v_i.id, 'conversation_id', v_c.id), 'conversation', v_c.id,
      'email_complaint_reply:' || v_i.id::text, null
    );
  elsif v_category = 'not_interested' then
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

-- Unsubscribe from the signed link or RFC 8058 one-click (service role; the route verifies the token).
create function public.process_unsubscribe(p_organisation_id uuid, p_contact_id uuid, p_message_id uuid, p_channel text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
begin
  if p_channel not in ('link', 'one_click') then
    raise exception 'Unknown unsubscribe channel.' using errcode = '22023';
  end if;
  select * into v_c from public.business_contacts c where c.id = p_contact_id and c.organisation_id = p_organisation_id;
  if not found or v_c.kind <> 'email' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_recipient');
  end if;
  perform private.apply_unsubscribe(p_organisation_id, v_c.value, v_c.id,
    (select m.id from public.email_messages m where m.id = p_message_id and m.organisation_id = p_organisation_id),
    p_channel, v_c.is_synthetic);
  return jsonb_build_object('ok', true);
end;
$$;

-- What the public unsubscribe page shows: the sender and a masked address.
create function public.get_unsubscribe_target(p_organisation_id uuid, p_contact_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'masked_address', left(c.value, 1) || '***@' || private.email_domain(c.value),
    'sender', coalesce((select s.company_name from public.sending_identities s
                        where s.organisation_id = c.organisation_id and s.status = 'approved'
                        order by s.created_at limit 1), o.name),
    'already_unsubscribed', (private.suppression_for(c.organisation_id, c.value)).id is not null
  )
  from public.business_contacts c join public.organisations o on o.id = c.organisation_id
  where c.id = p_contact_id and c.organisation_id = p_organisation_id and c.kind = 'email';
$$;

-- -----------------------------------------------------------------------------
-- 7. Staff RPCs: the inbox
-- -----------------------------------------------------------------------------
create function public.list_conversations(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_view text := coalesce(nullif(v_filters ->> 'view', ''), 'all');
  v_q text := nullif(lower(btrim(v_filters ->> 'q')), '');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_rows jsonb;
begin
  perform private.require_permission(p_organisation_id, 'inbox.read');
  if v_view not in ('all', 'unread', 'needs_attention', 'awaiting_us', 'awaiting_customer', 'taken_over', 'closed')
     or (v_q is not null and char_length(v_q) > 120) then
    raise exception 'Unknown inbox filter.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_at := (v_filters #>> '{cursor,at}')::timestamptz;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown inbox filter.' using errcode = '22023';
    end;
  end if;
  select coalesce(jsonb_agg(r order by (r ->> 'sort_at')::timestamptz desc, r ->> 'id' desc), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'id', c.id, 'status', c.status, 'subject', c.subject, 'contact_address', c.contact_address,
      'unread_count', c.unread_count, 'awaiting', c.awaiting, 'automation_paused', c.automation_paused,
      'last_category', c.last_category, 'last_message_at', c.last_message_at, 'last_inbound_at', c.last_inbound_at,
      'is_synthetic', c.is_synthetic, 'business', private.business_summary(c.business_id),
      'sort_at', coalesce(c.last_message_at, c.created_at)
    ) as r
    from public.conversations c
    join public.businesses b on b.id = c.business_id
    where c.organisation_id = p_organisation_id
      and (v_view = 'all' and c.status <> 'closed'
           or v_view = 'unread' and c.unread_count > 0
           or v_view = 'needs_attention' and c.status = 'needs_attention'
           or v_view = 'awaiting_us' and c.awaiting = 'us' and c.status <> 'closed'
           or v_view = 'awaiting_customer' and c.awaiting = 'customer' and c.status <> 'closed'
           or v_view = 'taken_over' and c.automation_paused
           or v_view = 'closed' and c.status = 'closed')
      and (v_q is null or strpos(lower(b.display_name), v_q) > 0 or strpos(c.contact_address, v_q) > 0)
      and (v_cursor_at is null or (coalesce(c.last_message_at, c.created_at), c.id) < (v_cursor_at, v_cursor_id))
    order by coalesce(c.last_message_at, c.created_at) desc, c.id desc
    limit v_limit + 1
  ) page;
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e - 'sort_at' order by o), '[]'::jsonb)
             from jsonb_array_elements(v_rows) with ordinality t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then jsonb_build_object(
      'at', v_rows -> (v_limit - 1) ->> 'sort_at', 'id', v_rows -> (v_limit - 1) ->> 'id') end
  );
end;
$$;

create function public.list_unmatched_inbound(p_organisation_id uuid, p_limit int default 50)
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
                order by i.received_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) i);
end;
$$;

create function public.get_conversation(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.conversations%rowtype;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id;
  if not found then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_c.organisation_id, 'inbox.read');
  return jsonb_build_object(
    'conversation', to_jsonb(v_c) - 'organisation_id' - 'reply_token',
    'business', private.business_summary(v_c.business_id),
    'contact', (select private.contact_json(ct) from public.business_contacts ct where ct.id = v_c.contact_id),
    'opportunity', (select jsonb_build_object('id', o.id, 'status', o.status, 'compliance_status', o.compliance_status,
                                              'score', o.score, 'expected_value_micros', o.expected_value_micros,
                                              'owner_id', o.owner_id, 'next_action', o.next_action)
                    from public.opportunities o where o.business_id = v_c.business_id),
    'indicators', (select jsonb_build_object('confirmed_count', i.confirmed_count, 'flagged_count', i.flagged_count,
                                             'dataset', i.dataset, 'retrieved_count', i.retrieved_count,
                                             'reported_rating', i.reported_rating)
                   from public.business_review_indicators i where i.business_id = v_c.business_id),
    'enrolments', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', e.id, 'campaign_id', e.campaign_id, 'campaign_name', cp.name, 'status', e.status,
                     'stop_reason', e.stop_reason, 'current_step', e.current_step, 'paused_until', e.paused_until,
                     'enrolled_at', e.enrolled_at, 'finished_at', e.finished_at) order by e.enrolled_at desc), '[]'::jsonb)
                   from public.campaign_enrolments e join public.email_campaigns cp on cp.id = e.campaign_id
                   where e.conversation_id = v_c.id),
    'timeline', (select coalesce(jsonb_agg(t.item order by t.at, t.id), '[]'::jsonb) from (
      select m.created_at as at, m.id, jsonb_build_object(
        'direction', 'outbound', 'id', m.id, 'kind', m.kind, 'status', m.status, 'subject', m.subject,
        'text', coalesce(m.text_body, m.staff_body), 'at', coalesce(m.sent_at, m.created_at), 'to_address', m.to_address,
        'step_number', m.step_number, 'block_reason', m.block_reason, 'waiting_reason', m.waiting_reason,
        'send_after', m.send_after, 'created_by', m.created_by) as item
      from public.email_messages m where m.conversation_id = v_c.id
      union all
      select i.received_at, i.id, jsonb_build_object(
        'direction', 'inbound', 'id', i.id, 'subject', i.subject, 'text', i.text_body, 'at', i.received_at,
        'from_address', i.from_address, 'from_name', i.from_name, 'category', i.category,
        'reasons', i.classification_reasons, 'attachments', i.attachments, 'auto_submitted', i.auto_submitted)
      from public.inbound_emails i where i.conversation_id = v_c.id and i.duplicate_of is null
      order by 1 desc limit 200) t)
  );
end;
$$;

create function public.update_conversation(p_conversation_id uuid, p_action text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.conversations%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_change text;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  if p_action = 'mark_read' then
    v_user := private.require_permission(v_c.organisation_id, 'inbox.read');
    update public.conversations set unread_count = 0 where id = v_c.id;
    return;
  elsif p_action = 'resume' then
    v_user := private.require_permission(v_c.organisation_id, 'inbox.resume_automation');
    if not v_c.automation_paused then
      raise exception 'Automation is not paused on this conversation.' using errcode = '23514';
    end if;
    if v_reason is null or char_length(v_reason) < 5 then
      raise exception 'Give a reason of at least 5 characters to resume automation.' using errcode = '22023';
    end if;
    update public.conversations set automation_paused = false, paused_by = null, paused_at = null, pause_reason = null
    where id = v_c.id;
    v_change := 'resumed';
  elsif p_action in ('take_over', 'close', 'reopen', 'needs_attention') then
    v_user := private.require_permission(v_c.organisation_id, 'inbox.reply');
    if p_action = 'take_over' then
      if v_c.automation_paused then
        raise exception 'This conversation is already taken over.' using errcode = '23514';
      end if;
      update public.conversations set automation_paused = true, paused_by = v_user, paused_at = now(),
        pause_reason = coalesce(left(v_reason, 300), 'Taken over by staff.')
      where id = v_c.id;
      v_change := 'taken_over';
    elsif p_action = 'close' then
      update public.conversations set status = 'closed', awaiting = null where id = v_c.id and status <> 'closed';
      v_change := 'closed';
    elsif p_action = 'reopen' then
      update public.conversations set status = 'open' where id = v_c.id and status = 'closed';
      v_change := 'reopened';
    else
      update public.conversations set status = 'needs_attention' where id = v_c.id and status <> 'needs_attention';
      v_change := 'needs_attention';
    end if;
  else
    raise exception 'Unknown conversation action.' using errcode = '22023';
  end if;
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'conversation.' || v_change, 'conversation', v_c.id::text, v_reason,
    jsonb_build_object('status', v_c.status, 'automation_paused', v_c.automation_paused), null, null, 'inbox'
  );
  perform private.conversation_changed(v_c.id, v_change, 'user', v_user::text);
end;
$$;

-- A staff-written reply. Sending one takes the conversation over (automation pauses).
create function public.send_conversation_reply(p_conversation_id uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.conversations%rowtype;
  v_user uuid;
  v_body text := nullif(btrim(p_body), '');
  v_identity uuid;
  v_id uuid;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'inbox.reply');
  if v_body is null or char_length(v_body) > 20000 then
    raise exception 'Write a reply of 1 to 20,000 characters.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.inbound_emails i where i.conversation_id = v_c.id and i.from_address = v_c.contact_address) then
    raise exception 'Staff replies answer a message from the contact; this conversation has none.' using errcode = '23514';
  end if;
  if (private.suppression_for(v_c.organisation_id, v_c.contact_address)).id is not null then
    raise exception 'The address is suppressed, so no email can be sent to it.' using errcode = '23514';
  end if;
  select m.sending_identity_id into v_identity from public.email_messages m
  join public.sending_identities s on s.id = m.sending_identity_id and s.status = 'approved'
  where m.conversation_id = v_c.id and m.sent_at is not null
  order by m.sent_at desc limit 1;
  if v_identity is null then
    raise exception 'No approved sending identity has written to this contact.' using errcode = '23514';
  end if;
  insert into public.email_messages (
    organisation_id, kind, conversation_id, business_id, contact_id, sending_identity_id, to_address, staff_body,
    idempotency_key, created_by, is_synthetic
  ) values (
    v_c.organisation_id, 'reply', v_c.id, v_c.business_id, v_c.contact_id, v_identity, v_c.contact_address, v_body,
    'reply:' || v_c.id::text || ':' || md5(v_body) || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    v_user, v_c.is_synthetic
  )
  on conflict (organisation_id, idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'That reply was already sent.' using errcode = '23505';
  end if;
  update public.conversations set
    automation_paused = true, paused_by = coalesce(paused_by, v_user), paused_at = coalesce(paused_at, now()),
    pause_reason = coalesce(pause_reason, 'A person replied.'), unread_count = 0,
    status = case when status = 'needs_attention' then 'open' else status end
  where id = v_c.id;
  perform private.enqueue_email_send(v_id, 'reply');
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'conversation.replied', 'conversation', v_c.id::text, null, null,
    jsonb_build_object('message_id', v_id), null, 'inbox'
  );
  perform private.conversation_changed(v_c.id, 'replied', 'user', v_user::text);
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.inbound_emails enable row level security;
create policy inbound_emails_read on public.inbound_emails
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('inbox.read')));
grant select on public.inbound_emails to authenticated;
grant all on public.inbound_emails to service_role;

revoke execute on function
  public.ingest_email_event(text, jsonb, boolean),
  public.inbound_process_begin(uuid, uuid, uuid),
  public.inbound_process_record(uuid, uuid, uuid, jsonb),
  public.process_unsubscribe(uuid, uuid, uuid, text),
  public.get_unsubscribe_target(uuid, uuid),
  public.list_conversations(uuid, jsonb, int),
  public.list_unmatched_inbound(uuid, int),
  public.get_conversation(uuid),
  public.update_conversation(uuid, text, text),
  public.send_conversation_reply(uuid, text)
from public, anon;

grant execute on function
  public.list_conversations(uuid, jsonb, int),
  public.list_unmatched_inbound(uuid, int),
  public.get_conversation(uuid),
  public.update_conversation(uuid, text, text),
  public.send_conversation_reply(uuid, text)
to authenticated;

grant execute on function
  public.ingest_email_event(text, jsonb, boolean),
  public.inbound_process_begin(uuid, uuid, uuid),
  public.inbound_process_record(uuid, uuid, uuid, jsonb),
  public.process_unsubscribe(uuid, uuid, uuid, text),
  public.get_unsubscribe_target(uuid, uuid)
to service_role;
