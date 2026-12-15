-- =============================================================================
-- Email deliverability guardrails (owner request, 2026-12-15).
--
-- Keeps a new sending domain out of spam folders and stops a bad one before
-- it hurts the domain's reputation. Nothing here sends email.
--
--   * Warm-up: a new identity starts at 20 emails a day and rises over six
--     weeks to its own daily limit (private.warmup_cap_for_day, mirrored in
--     src/lib/email/warmup.ts). The clock starts with the first email sent.
--   * Pacing: a minimum gap between two emails from one identity (default 90
--     seconds, plus up to 30 seconds of jitter), so a day's mail goes out
--     evenly through the sending window instead of in bursts; and at most 20
--     emails an hour to one receiving domain (gmail.com, bigpond.com, ...).
--   * Reputation guard: a real identity whose hard-bounce or complaint rate
--     over 7 days passes its threshold is suspended at once, its campaigns
--     pause and a person is told. Traffic is never moved to another identity.
--     Warnings are raised at half the threshold.
--   * Warm-up, pacing and the domain limit apply to real identities only:
--     simulated mail never reaches a mailbox provider, and simulation runs
--     should stay fast. The reputation guard is the same.
--   * DNS checks: the email.check_dns job reads the sending domain's SPF,
--     DKIM and DMARC records, the reply domain's MX and the return-path CNAME,
--     and sets the verified flags that approval needs.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Identity settings and state
-- -----------------------------------------------------------------------------
alter table public.sending_identities
  add column warmup_enabled boolean not null default true,
  add column warmup_started_on date,
  add column min_gap_seconds int not null default 90 check (min_gap_seconds between 0 and 3600),
  add column per_domain_hourly_limit int not null default 20 check (per_domain_hourly_limit between 1 and 1000),
  add column last_send_started_at timestamptz,
  -- What the DNS check expects. MailerSend shows the DKIM record names on the
  -- domain's page; they are entered here as shown.
  add column spf_include text not null default '_spf.mailersend.net'
    check (spf_include ~ '^[a-z0-9_]([a-z0-9_-]{0,62}\.)*[a-z0-9-]{1,63}$'),
  add column dkim_records text[] not null default '{}'
    check (cardinality(dkim_records) <= 4),
  add column return_path_host text not null default 'mta'
    check (return_path_host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  add column inbound_mx_host text not null default 'inbound.mailersend.net'
    check (inbound_mx_host ~ '^[a-z0-9]([a-z0-9-]{0,61}\.)+[a-z0-9-]{1,63}$'),
  add column mx_verified boolean not null default false,
  add column return_path_verified boolean not null default false,
  add column dns_checked_at timestamptz,
  add column dns_results jsonb check (dns_results is null or pg_column_size(dns_results) < 20000);

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('email.bounce_suspend_bp', 'Hard-bounce rate over 7 days, in basis points (500 = 5%), at which a real sending identity is suspended. A warning is raised at half.', 'number', '500'),
  ('email.complaint_suspend_bp', 'Spam-complaint rate over 7 days, in basis points (30 = 0.3%), at which a real sending identity is suspended. A warning is raised at half.', 'number', '30'),
  ('email.reputation_min_sample', 'Emails an identity must have sent in 7 days before its rates can suspend it (three complaints suspend regardless).', 'number', '50');

-- -----------------------------------------------------------------------------
-- 2. Warm-up
-- -----------------------------------------------------------------------------
-- Emails a day allowed on day N of warm-up (day 1 = the first day with a send).
create function private.warmup_cap_for_day(p_day int)
returns int
language sql
immutable
set search_path = ''
as $$
  select case
    when p_day <= 3 then 20
    when p_day <= 7 then 40
    when p_day <= 14 then 75
    when p_day <= 21 then 125
    when p_day <= 28 then 200
    when p_day <= 42 then 350
    else null
  end;
$$;

-- Today's limit for an identity: its daily limit, capped by warm-up.
create function private.identity_daily_cap(p_si public.sending_identities, p_today date)
returns int
language sql
stable
set search_path = ''
as $$
  select case
    when not p_si.warmup_enabled then p_si.daily_limit
    else least(p_si.daily_limit, coalesce(private.warmup_cap_for_day(
      case when p_si.warmup_started_on is null then 1 else (p_today - p_si.warmup_started_on) + 1 end
    ), p_si.daily_limit))
  end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Reputation
-- -----------------------------------------------------------------------------
-- Sent, delivered, bounced and complained counts for mail sent in the last p_days.
create function private.identity_reputation(p_identity_id uuid, p_days int)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'sent', count(*),
    'delivered', count(*) filter (where m.delivered_at is not null),
    'hard_bounced', count(*) filter (where m.status = 'bounced' and m.bounce_type = 'hard'),
    'soft_bounced', count(*) filter (where m.bounce_type = 'soft'),
    'complained', count(*) filter (where m.status = 'complained')
  )
  from public.email_messages m
  where m.sending_identity_id = p_identity_id and m.sent_at > now() - make_interval(days => p_days);
$$;

-- Suspends a real, approved identity whose 7-day rates pass the thresholds,
-- and warns at half. Runs after a hard bounce or a complaint is applied.
create function private.check_identity_reputation(p_identity_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_si public.sending_identities%rowtype;
  v_rep jsonb;
  v_sent int;
  v_bounced int;
  v_complained int;
  v_bounce_bp int;
  v_complaint_bp int;
  v_min int;
  v_reason text;
  v_warn text;
  v_campaign uuid;
begin
  select * into v_si from public.sending_identities s where s.id = p_identity_id for update;
  if not found or v_si.is_synthetic or v_si.status <> 'approved' then
    return;
  end if;
  v_rep := private.identity_reputation(v_si.id, 7);
  v_sent := (v_rep ->> 'sent')::int;
  v_bounced := (v_rep ->> 'hard_bounced')::int;
  v_complained := (v_rep ->> 'complained')::int;
  v_bounce_bp := private.setting_int(v_si.organisation_id, 'email.bounce_suspend_bp', 50, 2000, 500);
  v_complaint_bp := private.setting_int(v_si.organisation_id, 'email.complaint_suspend_bp', 5, 500, 30);
  v_min := private.setting_int(v_si.organisation_id, 'email.reputation_min_sample', 10, 10000, 50);
  if v_sent = 0 then
    return;
  end if;

  if v_complained >= 3
     or (v_sent >= v_min and v_complained * 10000 >= v_complaint_bp * v_sent) then
    v_reason := format('Automatically suspended: %s spam complaints from %s emails in 7 days (limit %s%%).',
                       v_complained, v_sent, round(v_complaint_bp / 100.0, 2));
  elsif v_sent >= v_min and v_bounced * 10000 >= v_bounce_bp * v_sent then
    v_reason := format('Automatically suspended: %s hard bounces from %s emails in 7 days (limit %s%%).',
                       v_bounced, v_sent, round(v_bounce_bp / 100.0, 2));
  elsif v_sent >= v_min and (v_complained * 20000 >= v_complaint_bp * v_sent or v_bounced * 20000 >= v_bounce_bp * v_sent) then
    v_warn := format('%s hard bounces and %s complaints from %s emails in the last 7 days, over half the suspension limits.',
                     v_bounced, v_complained, v_sent);
  end if;

  if v_warn is not null then
    perform private.raise_exception_record(
      v_si.organisation_id, 'email.reputation', 'warning', 'Sending identity close to its bounce or complaint limit',
      v_warn || ' Check the audience and the template before it is suspended.',
      jsonb_build_object('identity_id', v_si.id, 'reputation', v_rep), 'sending_identity', v_si.id,
      'email_reputation_warning:' || v_si.id::text || ':' || current_date::text, null
    );
    return;
  end if;
  if v_reason is null then
    return;
  end if;

  update public.sending_identities set status = 'suspended', status_reason = v_reason where id = v_si.id;
  for v_campaign in select c.id from public.email_campaigns c where c.sending_identity_id = v_si.id and c.status = 'active' loop
    perform private.pause_campaign(v_campaign, 'identity_unavailable',
      'The sending identity was suspended for its bounce or complaint rate. Traffic is not moved to another identity.');
  end loop;
  perform private.write_audit(
    v_si.organisation_id, 'system', null, 'email.identity_suspended', 'sending_identity', v_si.id::text, v_reason,
    jsonb_build_object('status', 'approved'), jsonb_build_object('status', 'suspended', 'reputation', v_rep), null, 'email'
  );
  perform private.raise_exception_record(
    v_si.organisation_id, 'email.reputation', 'critical', 'Sending identity suspended for its bounce or complaint rate',
    v_reason || ' Its campaigns are paused. Find the cause (list quality, template, frequency) before approving it again.',
    jsonb_build_object('identity_id', v_si.id, 'reputation', v_rep), 'sending_identity', v_si.id,
    'email_reputation_suspended:' || v_si.id::text || ':' || current_date::text, null
  );
  perform private.publish_event(
    v_si.organisation_id, 'email.identity_changed', 'sending_identity', v_si.id,
    jsonb_build_object('change', 'suspended', 'status', 'suspended'),
    'email.identity_changed:' || v_si.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'system', null, 'email', null, null, null, null, false
  );
end;
$$;

create function private.email_reputation_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.sending_identity_id is not null and not new.is_synthetic
     and new.status in ('bounced', 'complained') and old.status is distinct from new.status then
    perform private.check_identity_reputation(new.sending_identity_id);
  end if;
  return null;
end;
$$;

create trigger email_messages_reputation
  after update of status on public.email_messages
  for each row execute function private.email_reputation_trigger();

-- -----------------------------------------------------------------------------
-- 4. Pre-send gate: warm-up cap, pacing and the receiving-domain limit
--    (20261211001500_commercial.sql's definition, with those checks added
--    after the per-minute limit; the rest is unchanged)
-- -----------------------------------------------------------------------------
create or replace function public.email_send_begin(p_message_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_m public.email_messages%rowtype;
  v_c public.email_campaigns%rowtype;
  v_e public.campaign_enrolments%rowtype;
  v_si public.sending_identities%rowtype;
  v_cv public.conversations%rowtype;
  v_v public.email_template_versions%rowtype;
  v_t public.email_templates%rowtype;
  v_b public.businesses%rowtype;
  v_o public.opportunities%rowtype;
  v_elig jsonb;
  v_sup public.suppression_entries%rowtype;
  v_mode text;
  v_tz text;
  v_org_tz text;
  v_next timestamptz;
  v_count int;
  v_spent bigint;
  v_cap int;
  v_last timestamptz;
begin
  select * into v_m from public.email_messages m
  where m.id = p_message_id and m.organisation_id = v_job.organisation_id for update;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_m.status <> 'queued' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_queued');
  end if;
  select o.execution_mode, coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_mode, v_org_tz
  from public.organisations o where o.id = v_m.organisation_id;
  select * into v_si from public.sending_identities s where s.id = v_m.sending_identity_id;
  select * into v_b from public.businesses b where b.id = v_m.business_id;
  if v_m.conversation_id is not null then
    select * into v_cv from public.conversations c where c.id = v_m.conversation_id;
  end if;

  -- Campaign and sequence state.
  if v_m.kind = 'campaign' then
    select * into v_c from public.email_campaigns c where c.id = v_m.campaign_id;
    select * into v_e from public.campaign_enrolments e where e.id = v_m.enrolment_id;
    if v_c.status in ('cancelled', 'completed') or v_e.status is distinct from 'active' then
      update public.email_messages set status = 'cancelled', cancelled_reason = 'The campaign or sequence ended.',
        current_job_id = null where id = v_m.id;
      return jsonb_build_object('action', 'skip', 'reason', 'sequence_ended');
    end if;
    if v_c.status <> 'active' then
      return private.hold_email_message(v_m.id, 'Campaign is ' || replace(v_c.status, '_', ' ') || '.', 15);
    end if;
    if v_e.paused_until is not null and v_e.paused_until > now() then
      update public.email_messages set send_after = v_e.paused_until, current_job_id = null,
        waiting_reason = 'Paused after an automatic reply.' where id = v_m.id;
      return jsonb_build_object('action', 'hold', 'reason', 'auto_reply_pause');
    end if;
  end if;

  -- Sending identity.
  if v_si.status <> 'approved' then
    if v_m.kind = 'campaign' then
      perform private.pause_campaign(v_c.id, 'identity_unavailable',
        'The sending identity is ' || replace(v_si.status, '_', ' ') || '. Traffic is not moved to another identity.');
    end if;
    return private.hold_email_message(v_m.id, 'Sending identity is not approved.', 30);
  end if;
  if v_mode = 'live' and (v_si.is_synthetic or v_m.is_synthetic) then
    return private.block_email_message(v_m.id, 'live_synthetic_mismatch',
      'Synthetic identities and synthetic recipients cannot be used in live mode.', v_job.locked_by);
  end if;

  -- Manual takeover holds automated mail for the conversation.
  -- Phase 5: AI-written replies are automated mail too.
  if (v_m.kind = 'campaign' or v_m.origin = 'ai') and v_cv.automation_paused then
    return private.hold_email_message(v_m.id, 'A person took over this conversation.', 60);
  end if;

  -- Eligibility, checked now (fail closed).
  if v_m.kind = 'campaign' then
    v_elig := private.marketing_eligibility(v_m.contact_id);
    if v_elig ->> 'status' <> 'eligible' then
      perform private.stop_enrolment(v_e.id, case when v_elig ->> 'status' = 'suppressed' then 'unsubscribed' else 'ineligible' end,
                                     'automation', v_job.locked_by);
      return jsonb_build_object('action', 'skip', 'reason', 'ineligible', 'detail', v_elig -> 'reasons');
    end if;
    select * into v_o from public.opportunities o where o.id = v_e.opportunity_id;
    if v_o.id is null or v_o.status <> 'qualified' or v_o.compliance_status <> 'eligible' or v_b.status <> 'active' then
      perform private.stop_enrolment(v_e.id, 'opportunity_closed', 'automation', v_job.locked_by);
      return jsonb_build_object('action', 'skip', 'reason', 'opportunity_closed');
    end if;
  elsif v_m.kind = 'reply' then
    v_sup := private.suppression_for(v_m.organisation_id, v_m.to_address);
    if v_sup.id is not null then
      return private.block_email_message(v_m.id, 'suppressed', 'The address is suppressed (' || v_sup.reason || ').', v_job.locked_by);
    end if;
  end if;

  -- Template version still approved.
  if v_m.template_version_id is not null then
    select * into v_v from public.email_template_versions v where v.id = v_m.template_version_id;
    select * into v_t from public.email_templates t where t.id = v_v.template_id;
    if v_v.status <> 'approved' and v_m.kind = 'campaign' then
      perform private.stop_enrolment(v_e.id, 'template_unavailable', 'automation', v_job.locked_by);
      return private.block_email_message(v_m.id, 'template_unavailable', 'The template version is no longer approved.', v_job.locked_by);
    end if;
  end if;

  -- Sending window (recipient's local time) and rate limits.
  if v_m.kind = 'campaign' then
    v_tz := private.state_timezone(v_b.state, v_org_tz);
    v_next := private.next_send_window(v_tz, v_c.send_window_start, v_c.send_window_end, v_c.send_days, now());
    if v_next is null or v_next > now() + interval '1 second' then
      return jsonb_build_object('action', 'defer', 'reason', 'outside_window',
        'delay_seconds', greatest(60, least(86400, ceil(extract(epoch from (coalesce(v_next, now() + interval '1 day') - now())))::int)),
        'message', 'Outside the sending window in the recipient''s time zone.');
    end if;
    select count(*) into v_count from public.email_messages m
    where m.campaign_id = v_c.id and m.sent_at >= date_trunc('day', now() at time zone v_org_tz) at time zone v_org_tz;
    if v_count >= v_c.daily_send_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'campaign_daily_limit', 'delay_seconds', 3600,
                                'message', 'The campaign''s daily limit was reached.');
    end if;
  end if;
  -- Serialise the identity's sends so the limits and the pacing below hold
  -- under concurrent workers.
  select * into v_si from public.sending_identities s where s.id = v_si.id for update;
  -- Warm-up, pacing and the receiving-domain limit protect a real domain's
  -- reputation; simulated identities keep only their own limits.
  v_cap := case when v_si.is_synthetic then v_si.daily_limit
                else private.identity_daily_cap(v_si, (now() at time zone v_org_tz)::date) end;
  select count(*) into v_count from public.email_messages m
  where m.sending_identity_id = v_si.id and m.sent_at >= date_trunc('day', now() at time zone v_org_tz) at time zone v_org_tz;
  if v_count >= v_cap then
    if v_cap < v_si.daily_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'identity_warmup_limit', 'delay_seconds', 3600,
                                'message', format('The sending identity is warming up: today''s limit is %s.', v_cap));
    end if;
    return jsonb_build_object('action', 'defer', 'reason', 'identity_daily_limit', 'delay_seconds', 3600,
                              'message', 'The sending identity''s daily limit was reached.');
  end if;
  select count(*) into v_count from public.email_messages m
  where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 minute';
  if v_count >= v_si.per_minute_limit then
    return jsonb_build_object('action', 'defer', 'reason', 'identity_rate_limit', 'delay_seconds', 60,
                              'message', 'The sending identity''s per-minute limit was reached.');
  end if;
  -- Pacing: a minimum gap between emails from the identity, plus jitter, so the
  -- day's mail goes out evenly rather than in bursts.
  v_last := greatest(v_si.last_send_started_at,
                     (select max(m.sent_at) from public.email_messages m where m.sending_identity_id = v_si.id));
  if not v_si.is_synthetic and v_si.min_gap_seconds > 0 and v_last is not null
     and v_last > now() - make_interval(secs => v_si.min_gap_seconds) then
    return jsonb_build_object('action', 'defer', 'reason', 'identity_pacing',
      'delay_seconds', greatest(5, ceil(v_si.min_gap_seconds - extract(epoch from (now() - v_last)))::int + floor(random() * 30)::int),
      'message', 'Spacing emails from this identity.');
  end if;
  -- At most per_domain_hourly_limit emails an hour to one receiving domain.
  select count(*) into v_count from public.email_messages m
  where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 hour'
    and private.email_domain(m.to_address) = private.email_domain(v_m.to_address);
  if not v_si.is_synthetic and v_count >= v_si.per_domain_hourly_limit then
    return jsonb_build_object('action', 'defer', 'reason', 'recipient_domain_limit', 'delay_seconds', 900 + floor(random() * 300)::int,
                              'message', 'The hourly limit for this receiving domain was reached.');
  end if;

  -- Campaign budget: never raised automatically.
  if v_m.kind = 'campaign' then
    select coalesce(sum(m.cost_micros), 0) into v_spent from public.email_messages m where m.campaign_id = v_c.id;
    if v_spent + v_si.cost_micros_per_email > v_c.budget_micros then
      perform private.pause_campaign(v_c.id, 'budget_exhausted', 'The campaign spent its budget. Raising it needs approval.');
      return private.hold_email_message(v_m.id, 'Campaign budget exhausted.', 60);
    end if;
  end if;

  update public.email_messages set status = 'sending', current_job_id = p_job_id, waiting_reason = null where id = v_m.id;
  update public.sending_identities set last_send_started_at = now(),
    warmup_started_on = case when is_synthetic then warmup_started_on
                             else coalesce(warmup_started_on, (now() at time zone v_org_tz)::date) end
  where id = v_si.id;

  return jsonb_build_object(
    'action', 'send',
    'message', jsonb_build_object(
      'id', v_m.id, 'kind', v_m.kind, 'organisation_id', v_m.organisation_id, 'contact_id', v_m.contact_id,
      'to_address', v_m.to_address, 'to_name', v_m.to_name, 'staff_body', v_m.staff_body,
      'conversation_subject', v_cv.subject, 'is_synthetic', v_m.is_synthetic or v_si.is_synthetic),
    'identity', jsonb_build_object(
      'id', v_si.id, 'provider_key', v_si.provider_key, 'from_name', v_si.from_name, 'from_address', v_si.from_address,
      'reply_domain', v_si.reply_domain, 'company_name', v_si.company_name, 'company_abn', v_si.company_abn,
      'postal_address', v_si.postal_address),
    'reply_token', v_cv.reply_token,
    'template', case when v_v.id is null then null else jsonb_build_object(
      'version_id', v_v.id, 'subject', v_v.subject, 'text_body', v_v.text_body, 'html_body', v_v.html_body,
      'variables', v_v.variables, 'is_commercial', v_t.is_commercial) end,
    'variables', private.email_render_variables(v_m.id),
    'is_commercial', case when v_m.kind = 'test' then coalesce(v_t.is_commercial, true)
                          when v_m.kind = 'reply' then true else v_t.is_commercial end,
    'execution_mode', v_mode
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Events and the DNS check job
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('email.dns_check_requested', 1, 'sending_identity', 'Staff asked for a sending identity''s DNS records to be checked.', false),
  ('email.dns_checked', 1, 'sending_identity', 'A sending identity''s SPF, DKIM, DMARC, MX and return-path records were checked.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'email.check_dns',
  'Checks a sending identity''s SPF, DKIM, DMARC, MX and return-path DNS records.',
  'business', 'jobs_default', 3, 30, 600, 60, array['all_automation'], null
);

insert into public.event_subscriptions (event_type, handler_key) values
  ('email.dns_check_requested', 'email.check_dns');

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.request_identity_dns_check(p_identity_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.sending_identities%rowtype;
  v_user uuid;
  v_event uuid;
begin
  select * into v_s from public.sending_identities s where s.id = p_identity_id;
  if not found then
    raise exception 'Sending identity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_s.organisation_id, 'email.settings');
  if v_s.status = 'retired' then
    raise exception 'A retired identity cannot be checked.' using errcode = '23514';
  end if;
  v_event := private.publish_event(
    v_s.organisation_id, 'email.dns_check_requested', 'sending_identity', v_s.id,
    jsonb_build_object('domain', private.email_domain(v_s.from_address)),
    'email.dns_check_requested:' || v_s.id::text || ':' || floor(extract(epoch from now()) / 30)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, v_s.is_synthetic
  );
  perform private.write_audit(
    v_s.organisation_id, 'user', v_user::text, 'email.dns_check_requested', 'sending_identity', v_s.id::text, null, null,
    jsonb_build_object('domain', private.email_domain(v_s.from_address), 'event_id', v_event), null, 'email'
  );
  return v_event;
end;
$$;

-- Pacing, warm-up and the DNS records the check expects. Turning warm-up off
-- or removing the gap between emails needs a reason. Changing what the DNS
-- check expects clears the verified flags until the next check.
create function public.set_identity_deliverability(p_identity_id uuid, p_settings jsonb, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.sending_identities%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_keys text[];
  v_warmup boolean;
  v_gap int;
  v_domain_limit int;
  v_spf text;
  v_dkim text[];
  v_rp text;
  v_mx text;
  v_dns_changed boolean;
begin
  select * into v_s from public.sending_identities s where s.id = p_identity_id for update;
  if not found then
    raise exception 'Sending identity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_s.organisation_id, 'email.settings');
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'Settings are required.' using errcode = '22023';
  end if;
  select array_agg(k) into v_keys from jsonb_object_keys(p_settings) k;
  if not (coalesce(v_keys, '{}') <@ array['warmup_enabled', 'min_gap_seconds', 'per_domain_hourly_limit', 'spf_include',
                                         'dkim_records', 'return_path_host', 'inbound_mx_host']) then
    raise exception 'Unknown setting.' using errcode = '22023';
  end if;
  begin
    v_warmup := coalesce((p_settings ->> 'warmup_enabled')::boolean, v_s.warmup_enabled);
    v_gap := coalesce((p_settings ->> 'min_gap_seconds')::int, v_s.min_gap_seconds);
    v_domain_limit := coalesce((p_settings ->> 'per_domain_hourly_limit')::int, v_s.per_domain_hourly_limit);
  exception when others then
    raise exception 'A setting has the wrong type.' using errcode = '22023';
  end;
  v_spf := lower(btrim(coalesce(p_settings ->> 'spf_include', v_s.spf_include)));
  v_rp := lower(btrim(coalesce(p_settings ->> 'return_path_host', v_s.return_path_host)));
  v_mx := lower(btrim(coalesce(p_settings ->> 'inbound_mx_host', v_s.inbound_mx_host)));
  if p_settings ? 'dkim_records' then
    if jsonb_typeof(p_settings -> 'dkim_records') <> 'array' then
      raise exception 'DKIM records must be a list.' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct lower(btrim(x))) filter (where btrim(x) <> ''), '{}')
      into v_dkim from jsonb_array_elements_text(p_settings -> 'dkim_records') x;
    if cardinality(v_dkim) > 4 or exists (
      select 1 from unnest(v_dkim) d where d !~ '^[a-z0-9_]([a-z0-9_-]{0,62}\.)*[a-z0-9_-]{1,63}$' or char_length(d) > 253
    ) then
      raise exception 'Enter up to four DKIM record names, such as ms1._domainkey.example.com.au.' using errcode = '22023';
    end if;
  else
    v_dkim := v_s.dkim_records;
  end if;
  if v_gap not between 0 and 3600 or v_domain_limit not between 1 and 1000 then
    raise exception 'The gap must be 0 to 3,600 seconds and the domain limit 1 to 1,000 an hour.' using errcode = '22023';
  end if;
  if ((v_s.warmup_enabled and not v_warmup) or (v_s.min_gap_seconds > 0 and v_gap = 0))
     and (v_reason is null or char_length(v_reason) < 10) then
    raise exception 'Turning warm-up or pacing off needs a reason of at least 10 characters.' using errcode = '22023';
  end if;
  v_dns_changed := v_spf is distinct from v_s.spf_include or v_dkim is distinct from v_s.dkim_records
                   or v_rp is distinct from v_s.return_path_host or v_mx is distinct from v_s.inbound_mx_host;
  update public.sending_identities set
    warmup_enabled = v_warmup, min_gap_seconds = v_gap, per_domain_hourly_limit = v_domain_limit,
    spf_include = v_spf, dkim_records = v_dkim, return_path_host = v_rp, inbound_mx_host = v_mx,
    spf_verified = case when v_dns_changed and not is_synthetic then false else spf_verified end,
    dkim_verified = case when v_dns_changed and not is_synthetic then false else dkim_verified end,
    dmarc_verified = case when v_dns_changed and not is_synthetic then false else dmarc_verified end,
    mx_verified = case when v_dns_changed and not is_synthetic then false else mx_verified end,
    return_path_verified = case when v_dns_changed and not is_synthetic then false else return_path_verified end,
    dns_checked_at = case when v_dns_changed then null else dns_checked_at end
  where id = v_s.id;
  perform private.write_audit(
    v_s.organisation_id, 'user', v_user::text, 'email.identity_deliverability_changed', 'sending_identity', v_s.id::text, v_reason,
    jsonb_build_object('warmup_enabled', v_s.warmup_enabled, 'min_gap_seconds', v_s.min_gap_seconds,
      'per_domain_hourly_limit', v_s.per_domain_hourly_limit, 'spf_include', v_s.spf_include, 'dkim_records', v_s.dkim_records,
      'return_path_host', v_s.return_path_host, 'inbound_mx_host', v_s.inbound_mx_host),
    jsonb_build_object('warmup_enabled', v_warmup, 'min_gap_seconds', v_gap, 'per_domain_hourly_limit', v_domain_limit,
      'spf_include', v_spf, 'dkim_records', v_dkim, 'return_path_host', v_rp, 'inbound_mx_host', v_mx),
    null, 'email'
  );
  perform private.publish_event(
    v_s.organisation_id, 'email.identity_changed', 'sending_identity', v_s.id,
    jsonb_build_object('change', 'updated', 'status', v_s.status),
    'email.identity_changed:' || v_s.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, v_s.is_synthetic
  );
end;
$$;

-- Everything the deliverability page shows, per identity.
create function public.get_deliverability(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today date;
  v_result jsonb;
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;
  v_today := (now() at time zone v_tz)::date;
  select jsonb_build_object(
    'today', v_today,
    'thresholds', jsonb_build_object(
      'bounce_suspend_bp', private.setting_int(p_organisation_id, 'email.bounce_suspend_bp', 50, 2000, 500),
      'complaint_suspend_bp', private.setting_int(p_organisation_id, 'email.complaint_suspend_bp', 5, 500, 30),
      'min_sample', private.setting_int(p_organisation_id, 'email.reputation_min_sample', 10, 10000, 50)),
    'identities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id, 'label', s.label, 'provider_key', s.provider_key, 'status', s.status, 'status_reason', s.status_reason,
        'is_synthetic', s.is_synthetic, 'from_address', s.from_address, 'from_domain', private.email_domain(s.from_address),
        'reply_domain', s.reply_domain, 'daily_limit', s.daily_limit, 'per_minute_limit', s.per_minute_limit,
        'min_gap_seconds', s.min_gap_seconds, 'per_domain_hourly_limit', s.per_domain_hourly_limit,
        'warmup_enabled', s.warmup_enabled, 'warmup_started_on', s.warmup_started_on,
        'warmup_day', case when s.warmup_started_on is null then null else (v_today - s.warmup_started_on) + 1 end,
        'today_cap', case when s.is_synthetic then s.daily_limit else private.identity_daily_cap(s, v_today) end,
        'sent_today', (select count(*) from public.email_messages m
                       where m.sending_identity_id = s.id and m.sent_at >= v_today::timestamp at time zone v_tz),
        'queued', (select count(*) from public.email_messages m where m.sending_identity_id = s.id and m.status = 'queued'),
        'last_sent_at', (select max(m.sent_at) from public.email_messages m where m.sending_identity_id = s.id),
        'week', private.identity_reputation(s.id, 7),
        'month', private.identity_reputation(s.id, 30),
        'spf_verified', s.spf_verified, 'dkim_verified', s.dkim_verified, 'dmarc_verified', s.dmarc_verified,
        'mx_verified', s.mx_verified, 'return_path_verified', s.return_path_verified,
        'spf_include', s.spf_include, 'dkim_records', to_jsonb(s.dkim_records), 'return_path_host', s.return_path_host,
        'inbound_mx_host', s.inbound_mx_host, 'dns_checked_at', s.dns_checked_at, 'dns_results', s.dns_results
      ) order by s.status = 'retired', s.created_at)
      from public.sending_identities s where s.organisation_id = p_organisation_id
    ), '[]'::jsonb),
    'suppressions_30d', coalesce((
      select jsonb_object_agg(x.reason, x.n) from (
        select e.reason, count(*) as n from public.suppression_entries e
        where e.organisation_id = p_organisation_id and e.created_at > now() - interval '30 days' group by e.reason
      ) x
    ), '{}'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Worker RPCs for email.check_dns
-- -----------------------------------------------------------------------------
create function public.email_dns_begin(p_identity_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_s public.sending_identities%rowtype;
begin
  select * into v_s from public.sending_identities s
  where s.id = p_identity_id and s.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_s.status = 'retired' then
    return jsonb_build_object('action', 'skip', 'reason', 'retired');
  end if;
  return jsonb_build_object(
    'action', case when v_s.is_synthetic then 'simulate' else 'check' end,
    'from_domain', private.email_domain(v_s.from_address), 'reply_domain', v_s.reply_domain,
    'spf_include', v_s.spf_include, 'dkim_records', to_jsonb(v_s.dkim_records),
    'return_path_host', v_s.return_path_host, 'inbound_mx_host', v_s.inbound_mx_host
  );
end;
$$;

create function public.email_dns_record(p_identity_id uuid, p_job_id uuid, p_lease_token uuid, p_results jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_s public.sending_identities%rowtype;
  v_status jsonb := '{}'::jsonb;
  v_key text;
  v_st text;
  v_spf boolean;
  v_dkim boolean;
  v_dmarc boolean;
  v_mx boolean;
  v_rp boolean;
begin
  select * into v_s from public.sending_identities s
  where s.id = p_identity_id and s.organisation_id = v_job.organisation_id for update;
  if not found then
    return jsonb_build_object('recorded', false);
  end if;
  if p_results is null or jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) <> 5
     or pg_column_size(p_results) >= 20000 then
    raise exception 'The DNS results are not valid.' using errcode = '22023';
  end if;
  for v_key, v_st in select r ->> 'key', r ->> 'status' from jsonb_array_elements(p_results) r loop
    if v_key not in ('spf', 'dkim', 'dmarc', 'mx', 'return_path') or v_st not in ('pass', 'warn', 'fail') or v_status ? v_key then
      raise exception 'The DNS results are not valid.' using errcode = '22023';
    end if;
    v_status := v_status || jsonb_build_object(v_key, v_st);
  end loop;
  v_spf := v_status ->> 'spf' = 'pass';
  v_dkim := v_status ->> 'dkim' = 'pass';
  -- p=none (monitoring only) is a warning, not a failure.
  v_dmarc := v_status ->> 'dmarc' in ('pass', 'warn');
  v_mx := v_status ->> 'mx' = 'pass';
  v_rp := v_status ->> 'return_path' = 'pass';
  update public.sending_identities set
    spf_verified = v_spf, dkim_verified = v_dkim, dmarc_verified = v_dmarc, mx_verified = v_mx,
    return_path_verified = v_rp, dns_checked_at = now(), dns_results = p_results
  where id = v_s.id;
  -- An approved real identity whose records stop passing keeps sending (DNS can
  -- flicker), but a person is told at once.
  if v_s.status = 'approved' and not v_s.is_synthetic and not (v_spf and v_dkim and v_dmarc) then
    perform private.raise_exception_record(
      v_s.organisation_id, 'email.dns', 'error', 'Sending domain DNS records no longer pass',
      'SPF, DKIM or DMARC failed the latest check for ' || private.email_domain(v_s.from_address)
        || '. Fix the records or suspend the identity; mail failing authentication goes to spam.',
      jsonb_build_object('identity_id', v_s.id, 'status', v_status), 'sending_identity', v_s.id,
      'email_dns_failed:' || v_s.id::text || ':' || current_date::text, null
    );
  end if;
  perform private.publish_event(
    v_s.organisation_id, 'email.dns_checked', 'sending_identity', v_s.id,
    jsonb_build_object('spf', v_spf, 'dkim', v_dkim, 'dmarc', v_dmarc, 'mx', v_mx, 'return_path', v_rp),
    'email.dns_checked:' || v_s.id::text || ':' || p_job_id::text,
    'system', null, 'email', null, null, null, null, v_s.is_synthetic
  );
  return jsonb_build_object('recorded', true, 'status', v_status);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Grants
-- -----------------------------------------------------------------------------
revoke execute on function
  public.request_identity_dns_check(uuid),
  public.set_identity_deliverability(uuid, jsonb, text),
  public.get_deliverability(uuid),
  public.email_dns_begin(uuid, uuid, uuid),
  public.email_dns_record(uuid, uuid, uuid, jsonb)
from public, anon;

grant execute on function
  public.request_identity_dns_check(uuid),
  public.set_identity_deliverability(uuid, jsonb, text),
  public.get_deliverability(uuid)
to authenticated;

revoke execute on function
  public.email_dns_begin(uuid, uuid, uuid),
  public.email_dns_record(uuid, uuid, uuid, jsonb)
from authenticated;

grant execute on function
  public.email_dns_begin(uuid, uuid, uuid),
  public.email_dns_record(uuid, uuid, uuid, jsonb)
to service_role;
