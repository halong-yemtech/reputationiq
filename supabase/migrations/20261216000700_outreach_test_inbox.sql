-- =============================================================================
-- Automated outreach, phase 1: test inbox, business days, public holidays and
-- open/click tracking (owner decisions, 2026-12-16; docs/OUTREACH_STRATEGY.md).
--
-- Test inbox
--   * A campaign is a test campaign unless it is created with test_mode false
--     (email_campaigns.test_mode, default true). Phase 1 lock: a campaign that
--     is not a test never sends while the organisation is live; its email is
--     held. Lifting the lock needs a later migration and the owner's decision.
--   * A test campaign enrols qualified leads with any usable email contact:
--     consent is not needed, because nothing reaches the prospect. Suppressed,
--     invalid and harvested addresses are still skipped.
--   * email_send_begin swaps the recipient for the organisation's test inbox
--     (outreach_policies.test_inbox_address) and holds the message when none is
--     set. The prospect's address stays on the message as the intended one.
--   * Real email while the organisation is in simulation: only a test message,
--     only to the test inbox, only when the owner turned test_inbox_live on and
--     the identity is real. The worker also needs LIVE_SIDE_EFFECTS_ENABLED;
--     every other live path still needs execution_mode = 'live' as well.
--   * Bounces, complaints, unsubscribes and replies on test mail change only
--     the test sequence: no suppression, no invalid contact, no unsubscribe of
--     the real address, and test mail never counts as contact with the business
--     (relationship stage, deal journey).
--
-- Scheduling
--   * Sending windows skip public holidays (national, or the recipient's
--     state), from public_holidays: seeded rows (organisation_id null) plus an
--     organisation's own. Per campaign (skip_public_holidays, default true).
--   * Follow-up delays are business days in the recipient's time zone (Monday
--     to Friday, and not holidays when the campaign skips them), at the same
--     local time of day. They were calendar days.
--
-- Tracking
--   * Per sending identity, track_opens and track_clicks (off by default). The
--     provider sends opened and clicked events; they are counts and first
--     times on the message, never a status.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Columns
-- -----------------------------------------------------------------------------
alter table public.outreach_policies
  add column test_inbox_address text check (test_inbox_address is null or char_length(test_inbox_address) between 3 and 254),
  add column test_inbox_live boolean not null default false,
  add column test_inbox_changed_by uuid references public.profiles (id) on delete set null,
  add column test_inbox_changed_at timestamptz,
  add constraint outreach_policies_test_inbox_live_needs_address check (not test_inbox_live or test_inbox_address is not null);

alter table public.email_campaigns
  add column test_mode boolean not null default true,
  add column skip_public_holidays boolean not null default true;

alter table public.campaign_enrolments add column is_test boolean not null default false;
alter table public.conversations add column is_test boolean not null default false;
alter table public.inbound_emails add column is_test boolean not null default false;

alter table public.email_messages
  add column is_test boolean not null default false,
  -- Where a test message actually went (to_address keeps the intended recipient).
  add column test_inbox_address text check (test_inbox_address is null or char_length(test_inbox_address) <= 254),
  add column first_opened_at timestamptz,
  add column open_count int not null default 0 check (open_count >= 0),
  add column first_clicked_at timestamptz,
  add column click_count int not null default 0 check (click_count >= 0),
  add column test_unsubscribed_at timestamptz;

alter table public.sending_identities
  add column track_opens boolean not null default false,
  add column track_clicks boolean not null default false;

alter table public.email_delivery_events drop constraint email_delivery_events_event_type_check;
alter table public.email_delivery_events add constraint email_delivery_events_event_type_check
  check (event_type in ('delivered', 'bounced', 'complained', 'unsubscribed', 'opened', 'clicked'));
alter table public.email_delivery_events add column url text check (url is null or char_length(url) <= 2000);

-- -----------------------------------------------------------------------------
-- 2. Public holidays
-- -----------------------------------------------------------------------------
create table public.public_holidays (
  id uuid primary key default gen_random_uuid(),
  -- null: seeded for everyone; otherwise added by the organisation.
  organisation_id uuid references public.organisations (id) on delete cascade,
  holiday_date date not null,
  -- null: every state.
  state text references public.au_states (code),
  name text not null check (char_length(name) between 2 and 80),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index public_holidays_unique_idx on public.public_holidays (
  coalesce(organisation_id, '00000000-0000-0000-0000-000000000000'::uuid), holiday_date, coalesce(state, ''));
create index public_holidays_date_idx on public.public_holidays (holiday_date);

alter table public.public_holidays enable row level security;
create policy public_holidays_read on public.public_holidays
  for select to authenticated
  using (organisation_id is null or organisation_id in (select private.permitted_org_ids('campaigns.read')));
grant select on public.public_holidays to authenticated;
grant all on public.public_holidays to service_role;

-- National days and Western Australia's own (all current prospects are in WA),
-- December 2026 to December 2027, with Monday substitutes where the day falls
-- on a weekend. Other states' own days are added by staff.
insert into public.public_holidays (holiday_date, state, name) values
  ('2026-12-25', null, 'Christmas Day'),
  ('2026-12-28', null, 'Boxing Day (observed)'),
  ('2027-01-01', null, 'New Year''s Day'),
  ('2027-01-26', null, 'Australia Day'),
  ('2027-03-26', null, 'Good Friday'),
  ('2027-03-29', null, 'Easter Monday'),
  ('2027-12-27', null, 'Christmas Day (observed)'),
  ('2027-12-28', null, 'Boxing Day (observed)'),
  ('2027-03-01', 'WA', 'Labour Day'),
  ('2027-04-26', 'WA', 'Anzac Day (observed)'),
  ('2027-06-07', 'WA', 'WA Day'),
  ('2027-09-27', 'WA', 'King''s Birthday');

-- -----------------------------------------------------------------------------
-- 3. Helpers
-- -----------------------------------------------------------------------------
create function private.is_public_holiday(p_organisation_id uuid, p_day date, p_state text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.public_holidays h
    where h.holiday_date = p_day
      and (h.state is null or h.state = p_state)
      and (h.organisation_id is null or h.organisation_id = p_organisation_id));
$$;

-- The first moment at or after p_from inside the window that is not a public
-- holiday in the recipient's state (when the campaign skips holidays).
create function private.next_send_window_for(
  p_organisation_id uuid, p_state text, p_tz text, p_start int, p_end int, p_days int[], p_from timestamptz,
  p_skip_holidays boolean
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from timestamptz := p_from;
  v_next timestamptz;
  v_day date;
begin
  for i in 1..30 loop
    v_next := private.next_send_window(p_tz, p_start, p_end, p_days, v_from);
    if v_next is null then
      return null;
    end if;
    v_day := (v_next at time zone p_tz)::date;
    if not p_skip_holidays or not private.is_public_holiday(p_organisation_id, v_day, p_state) then
      return v_next;
    end if;
    v_from := (v_day + 1)::timestamp at time zone p_tz;
  end loop;
  return null;
end;
$$;

-- p_from plus p_days business days (Monday to Friday and, when the campaign
-- skips them, not a public holiday in the state), at the same local time of day.
create function private.add_business_days(
  p_organisation_id uuid, p_state text, p_tz text, p_from timestamptz, p_days int, p_skip_holidays boolean
)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_local timestamp := p_from at time zone p_tz;
  v_day date := (p_from at time zone p_tz)::date;
  v_count int := 0;
begin
  if coalesce(p_days, 0) <= 0 then
    return p_from;
  end if;
  while v_count < p_days loop
    v_day := v_day + 1;
    if extract(isodow from v_day) < 6
       and not (p_skip_holidays and private.is_public_holiday(p_organisation_id, v_day, p_state)) then
      v_count := v_count + 1;
    end if;
  end loop;
  return (v_day + v_local::time) at time zone p_tz;
end;
$$;

-- A contact a test may be addressed to: an active, unsuppressed email address
-- of an active business that did not come from harvested data. Consent is not
-- checked: a test reaches only the test inbox.
create function private.test_contact_usable(p_contact_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
begin
  select * into v_c from public.business_contacts c where c.id = p_contact_id;
  if not found or v_c.kind <> 'email' or v_c.status <> 'active' or v_c.is_harvested then
    return false;
  end if;
  if not exists (select 1 from public.businesses b where b.id = v_c.business_id and b.status = 'active') then
    return false;
  end if;
  return (private.suppression_for(v_c.organisation_id, v_c.value)).id is null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Events and staff RPCs
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('compliance.test_inbox_changed', 1, 'organisation', 'An owner set the test inbox or turned real email to it on or off.', true),
  ('email.holidays_changed', 1, 'organisation', 'Staff added or removed a public holiday that sending windows skip.', false);

-- Owner only: the test inbox address, and whether test email is really sent to it.
create function public.set_test_inbox(p_organisation_id uuid, p_address text, p_live boolean, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'compliance.manage');
  v_reason text := nullif(btrim(p_reason), '');
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_before public.outreach_policies%rowtype;
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can set the test inbox.' using errcode = '42501';
  end if;
  if p_live is null then
    raise exception 'Choose whether test email is really sent.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  if v_address is not null then
    v_address := private.normalise_email(v_address);
    if v_address is null then
      raise exception 'Enter a valid email address for the test inbox.' using errcode = '22023';
    end if;
  end if;
  if p_live and v_address is null then
    raise exception 'Set the test inbox address before sending real test email.' using errcode = '22023';
  end if;
  select * into v_before from public.outreach_policies p where p.organisation_id = p_organisation_id;
  insert into public.outreach_policies (organisation_id, test_inbox_address, test_inbox_live, test_inbox_changed_by, test_inbox_changed_at)
  values (p_organisation_id, v_address, p_live, v_user, now())
  on conflict (organisation_id) do update set
    test_inbox_address = excluded.test_inbox_address,
    test_inbox_live = excluded.test_inbox_live,
    test_inbox_changed_by = excluded.test_inbox_changed_by,
    test_inbox_changed_at = excluded.test_inbox_changed_at;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'compliance.test_inbox_changed', 'organisation', p_organisation_id::text,
    v_reason, jsonb_build_object('test_inbox_address', v_before.test_inbox_address, 'test_inbox_live', coalesce(v_before.test_inbox_live, false)),
    jsonb_build_object('test_inbox_address', v_address, 'test_inbox_live', p_live), null, 'compliance'
  );
  perform private.publish_event(
    p_organisation_id, 'compliance.test_inbox_changed', 'organisation', p_organisation_id,
    jsonb_build_object('live', p_live, 'address_set', v_address is not null),
    'compliance.test_inbox_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'compliance', null, null, null, null, false
  );
  return jsonb_build_object('test_inbox_address', v_address, 'test_inbox_live', p_live);
end;
$$;

-- Open and click tracking for one sending identity.
create function public.set_identity_tracking(p_identity_id uuid, p_track_opens boolean, p_track_clicks boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.sending_identities%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_s from public.sending_identities s where s.id = p_identity_id for update;
  if not found then
    raise exception 'Sending identity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_s.organisation_id, 'email.settings');
  if p_track_opens is null or p_track_clicks is null then
    raise exception 'Choose whether opens and clicks are tracked.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 10 or char_length(v_reason) > 500 then
    raise exception 'Give a reason of 10 to 500 characters.' using errcode = '22023';
  end if;
  if v_s.status = 'retired' then
    raise exception 'A retired identity cannot be changed.' using errcode = '23514';
  end if;
  if v_s.track_opens = p_track_opens and v_s.track_clicks = p_track_clicks then
    return;
  end if;
  update public.sending_identities set track_opens = p_track_opens, track_clicks = p_track_clicks where id = v_s.id;
  perform private.write_audit(
    v_s.organisation_id, 'user', v_user::text, 'email.identity_tracking_changed', 'sending_identity', v_s.id::text, v_reason,
    jsonb_build_object('track_opens', v_s.track_opens, 'track_clicks', v_s.track_clicks),
    jsonb_build_object('track_opens', p_track_opens, 'track_clicks', p_track_clicks), null, 'email'
  );
  perform private.publish_event(
    v_s.organisation_id, 'email.identity_changed', 'sending_identity', v_s.id,
    jsonb_build_object('change', 'updated', 'status', v_s.status),
    'email.identity_changed:' || v_s.id::text || ':tracking:' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, v_s.is_synthetic
  );
end;
$$;

create function public.add_public_holiday(p_organisation_id uuid, p_date date, p_state text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'campaigns.manage');
  v_state text := nullif(upper(btrim(coalesce(p_state, ''))), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_id uuid;
begin
  if p_date is null or p_date < current_date - 7 or p_date > current_date + 1100 then
    raise exception 'Choose a date within the next three years.' using errcode = '22023';
  end if;
  if v_state is not null and not exists (select 1 from public.au_states s where s.code = v_state) then
    raise exception 'Unknown state.' using errcode = '22023';
  end if;
  if v_name is null or char_length(v_name) not between 2 and 80 then
    raise exception 'Give the holiday a name of 2 to 80 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from public.public_holidays h
             where h.holiday_date = p_date and coalesce(h.state, '') = coalesce(v_state, '')
               and (h.organisation_id is null or h.organisation_id = p_organisation_id)) then
    raise exception 'That holiday is already listed.' using errcode = '23505';
  end if;
  insert into public.public_holidays (organisation_id, holiday_date, state, name, created_by)
  values (p_organisation_id, p_date, v_state, v_name, v_user)
  returning id into v_id;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'email.holiday_added', 'public_holiday', v_id::text, null, null,
    jsonb_build_object('holiday_date', p_date, 'state', v_state, 'name', v_name), null, 'email'
  );
  perform private.publish_event(
    p_organisation_id, 'email.holidays_changed', 'organisation', p_organisation_id,
    jsonb_build_object('change', 'added', 'holiday_date', p_date, 'state', v_state),
    'email.holidays_changed:' || v_id::text || ':added', 'user', v_user::text, 'email', null, null, null, null, false
  );
  return v_id;
end;
$$;

create function public.remove_public_holiday(p_holiday_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_h public.public_holidays%rowtype;
  v_user uuid;
begin
  select * into v_h from public.public_holidays h where h.id = p_holiday_id;
  if not found or v_h.organisation_id is null then
    raise exception 'Only holidays your organisation added can be removed.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_h.organisation_id, 'campaigns.manage');
  delete from public.public_holidays where id = v_h.id;
  perform private.write_audit(
    v_h.organisation_id, 'user', v_user::text, 'email.holiday_removed', 'public_holiday', v_h.id::text, null,
    jsonb_build_object('holiday_date', v_h.holiday_date, 'state', v_h.state, 'name', v_h.name), null, null, 'email'
  );
  perform private.publish_event(
    v_h.organisation_id, 'email.holidays_changed', 'organisation', v_h.organisation_id,
    jsonb_build_object('change', 'removed', 'holiday_date', v_h.holiday_date, 'state', v_h.state),
    'email.holidays_changed:' || v_h.id::text || ':removed', 'user', v_user::text, 'email', null, null, null, null, false
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Replaced functions (copied from their current definitions; changes marked)
-- -----------------------------------------------------------------------------

create or replace function private.schedule_email_work()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_room int;
  v_cand record;
  v_conv uuid;
  v_enr uuid;
  v_step public.email_sequence_steps%rowtype;
  v_contact public.business_contacts%rowtype;
  v_enrolled int := 0;
  v_queued int := 0;
  v_m record;
begin
  for v_c in
    select * from public.email_campaigns c where c.status = 'active'
      and cardinality(private.blocking_controls(c.organisation_id, array['all_automation', 'outbound_email'])) = 0
    order by c.activated_at
    for update skip locked
  loop
    select * into v_step from public.email_sequence_steps s where s.campaign_id = v_c.id and s.step_number = 1;
    v_room := least(50, v_c.max_recipients - (select count(*)::int from public.campaign_enrolments e where e.campaign_id = v_c.id));
    if v_room <= 0 then
      if not exists (select 1 from public.campaign_enrolments e where e.campaign_id = v_c.id and e.status = 'active') then
        update public.email_campaigns set status = 'completed', status_note = 'Every recipient finished the sequence.' where id = v_c.id;
        perform private.publish_event(
          v_c.organisation_id, 'campaign.changed', 'email_campaign', v_c.id,
          jsonb_build_object('change', 'completed', 'status', 'completed', 'reason', null),
          'campaign.changed:' || v_c.id::text || ':completed', 'system', null, 'outreach', null, null, null, null,
          v_c.is_synthetic
        );
      end if;
      continue;
    end if;
    continue when v_step.id is null;

    for v_cand in
      select o.id as opportunity_id, b.id as business_id, b.is_synthetic,
             (select c.id from public.business_contacts c
              where c.business_id = b.id and c.kind = 'email'
                and case when v_c.test_mode then private.test_contact_usable(c.id)
                         else private.marketing_eligibility(c.id) ->> 'status' = 'eligible' end
              order by c.created_at, c.id limit 1) as contact_id
      from public.opportunities o
      join public.businesses b on b.id = o.business_id
      where o.organisation_id = v_c.organisation_id and o.status = 'qualified' and o.compliance_status = 'eligible'
        and b.status = 'active'
        and (jsonb_array_length(coalesce(v_c.audience -> 'states', '[]'::jsonb)) = 0
             or b.state in (select jsonb_array_elements_text(v_c.audience -> 'states')))
        and (jsonb_array_length(coalesce(v_c.audience -> 'industry_keys', '[]'::jsonb)) = 0
             or b.industry_key in (select jsonb_array_elements_text(v_c.audience -> 'industry_keys')))
        and (v_c.audience ->> 'min_score' is null or o.score >= (v_c.audience ->> 'min_score')::numeric)
        and not exists (select 1 from public.campaign_enrolments e where e.campaign_id = v_c.id and e.business_id = b.id)
        and not exists (select 1 from public.campaign_enrolments e where e.business_id = b.id and e.status = 'active')
      order by o.score desc nulls last, o.id
      limit 200
    loop
      exit when v_room <= 0;
      continue when v_cand.contact_id is null;
      select * into v_contact from public.business_contacts c where c.id = v_cand.contact_id;
      v_conv := private.ensure_conversation(v_c.organisation_id, v_cand.business_id, v_contact.id, v_contact.value,
                                            v_cand.opportunity_id, v_cand.is_synthetic);
      -- A test campaign's conversation is a test conversation: replies to it come
      -- from the test inbox. One that already carries real mail is never reused.
      if v_c.test_mode then
        continue when exists (select 1 from public.email_messages m where m.conversation_id = v_conv and not m.is_test);
        update public.conversations set is_test = true where id = v_conv and not is_test;
      else
        continue when exists (select 1 from public.conversations cv where cv.id = v_conv and cv.is_test);
      end if;
      insert into public.campaign_enrolments (organisation_id, campaign_id, business_id, opportunity_id, contact_id,
                                              conversation_id, is_synthetic, is_test)
      values (v_c.organisation_id, v_c.id, v_cand.business_id, v_cand.opportunity_id, v_contact.id, v_conv,
              v_cand.is_synthetic, v_c.test_mode)
      on conflict do nothing
      returning id into v_enr;
      continue when v_enr is null;
      insert into public.email_messages (
        organisation_id, kind, campaign_id, enrolment_id, step_number, conversation_id, business_id, contact_id,
        sending_identity_id, template_version_id, to_address, to_name, idempotency_key, is_synthetic, is_test
      ) values (
        v_c.organisation_id, 'campaign', v_c.id, v_enr, 1, v_conv, v_cand.business_id, v_contact.id,
        v_c.sending_identity_id, v_step.template_version_id, v_contact.value, v_contact.display_name,
        'campaign:' || v_c.id::text || ':' || v_cand.business_id::text || ':' || v_contact.id::text || ':1',
        v_cand.is_synthetic, v_c.test_mode
      )
      on conflict do nothing;
      v_enrolled := v_enrolled + 1;
      v_room := v_room - 1;
    end loop;
  end loop;

  -- Queue send jobs for due messages that have none (a lost job is picked up again).
  for v_m in
    select m.id from public.email_messages m
    join public.conversations cv on cv.id = m.conversation_id
    where m.status = 'queued' and m.send_after <= now()
      and (m.current_job_id is null or not exists (
            select 1 from public.background_jobs j
            where j.id = m.current_job_id and j.status in ('queued', 'running', 'deferred', 'retry_scheduled')))
      and not cv.automation_paused
      and cardinality(private.blocking_controls(m.organisation_id, array['all_automation', 'outbound_email'])) = 0
    order by m.send_after
    limit 500
    for update of m skip locked
  loop
    perform private.enqueue_email_send(v_m.id, (extract(epoch from clock_timestamp()) * 1000)::bigint::text);
    v_queued := v_queued + 1;
  end loop;
  -- Test sends have no conversation.
  for v_m in
    select m.id from public.email_messages m
    where m.status = 'queued' and m.kind = 'test' and m.send_after <= now() and m.current_job_id is null
    limit 50
    for update skip locked
  loop
    perform private.enqueue_email_send(v_m.id, 'test');
    v_queued := v_queued + 1;
  end loop;
  return jsonb_build_object('enrolled', v_enrolled, 'queued', v_queued);
end;
$$;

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
  -- Test mode (20261216000700): the message goes to the organisation's test inbox.
  v_test boolean := false;
  v_policy public.outreach_policies%rowtype;
  v_to text;
  v_send_mode text;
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

  -- Test campaigns and their conversations deliver only to the test inbox,
  -- whatever address the contact has. No test inbox, no send.
  v_test := v_m.is_test or coalesce(v_cv.is_test, false);
  v_to := v_m.to_address;
  if v_test then
    select * into v_policy from public.outreach_policies p where p.organisation_id = v_m.organisation_id;
    v_to := v_policy.test_inbox_address;
    if v_to is null then
      return private.hold_email_message(v_m.id, 'Test email: set the test inbox under Administration, Email.', 60);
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
  -- Outreach phase 1 lock: only test campaigns send for real, even in live mode.
  if v_mode = 'live' and v_m.kind = 'campaign' and not v_test then
    return private.hold_email_message(v_m.id, 'Outreach phase 1: only test campaigns send real email.', 1440);
  end if;

  -- Manual takeover holds automated mail for the conversation.
  -- Phase 5: AI-written replies are automated mail too.
  if (v_m.kind = 'campaign' or v_m.origin = 'ai') and v_cv.automation_paused then
    return private.hold_email_message(v_m.id, 'A person took over this conversation.', 60);
  end if;

  -- Eligibility, checked now (fail closed).
  if v_m.kind = 'campaign' then
    v_elig := private.marketing_eligibility(v_m.contact_id);
    -- Nothing reaches the prospect in a test, so consent is not needed; a
    -- suppressed, invalid or harvested address still ends the test sequence.
    if v_test and private.test_contact_usable(v_m.contact_id) then
      v_elig := jsonb_build_object('status', 'eligible', 'reasons', '[]'::jsonb);
    end if;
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
    v_next := private.next_send_window_for(v_m.organisation_id, v_b.state, v_tz, v_c.send_window_start, v_c.send_window_end,
                                           v_c.send_days, now(), v_c.skip_public_holidays);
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
    and private.email_domain(coalesce(m.test_inbox_address, m.to_address)) = private.email_domain(v_to);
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

  -- Real email while the organisation is in simulation: only a test message,
  -- only to the test inbox, only with the owner's switch on and a real identity.
  v_send_mode := case
    when v_mode = 'live' then 'live'
    when v_test and coalesce(v_policy.test_inbox_live, false) and not v_si.is_synthetic and not v_m.is_synthetic
         and v_to = v_policy.test_inbox_address then 'live'
    else 'simulation' end;

  update public.email_messages set status = 'sending', current_job_id = p_job_id, waiting_reason = null,
    test_inbox_address = case when v_test then v_to end
  where id = v_m.id;
  update public.sending_identities set last_send_started_at = now(),
    warmup_started_on = case when is_synthetic then warmup_started_on
                             else coalesce(warmup_started_on, (now() at time zone v_org_tz)::date) end
  where id = v_si.id;

  return jsonb_build_object(
    'action', 'send',
    'message', jsonb_build_object(
      'id', v_m.id, 'kind', v_m.kind, 'organisation_id', v_m.organisation_id, 'contact_id', v_m.contact_id,
      'to_address', v_to, 'to_name', v_m.to_name, 'staff_body', v_m.staff_body,
      'is_test', v_test, 'intended_to_address', case when v_test then v_m.to_address end,
      'conversation_subject', v_cv.subject, 'is_synthetic', v_m.is_synthetic or v_si.is_synthetic),
    'identity', jsonb_build_object(
      'id', v_si.id, 'provider_key', v_si.provider_key, 'from_name', v_si.from_name, 'from_address', v_si.from_address,
      'reply_domain', v_si.reply_domain, 'company_name', v_si.company_name, 'company_abn', v_si.company_abn,
      'postal_address', v_si.postal_address, 'track_opens', v_si.track_opens, 'track_clicks', v_si.track_clicks),
    'reply_token', v_cv.reply_token,
    'template', case when v_v.id is null then null else jsonb_build_object(
      'version_id', v_v.id, 'subject', v_v.subject, 'text_body', v_v.text_body, 'html_body', v_v.html_body,
      'variables', v_v.variables, 'is_commercial', v_t.is_commercial) end,
    'variables', private.email_render_variables(v_m.id),
    'is_commercial', case when v_m.kind = 'test' then coalesce(v_t.is_commercial, true)
                          when v_m.kind = 'reply' then true else v_t.is_commercial end,
    'execution_mode', v_send_mode
  );
end;
$$;

create or replace function public.email_send_record(
  p_message_id uuid, p_job_id uuid, p_lease_token uuid, p_provider_key text, p_provider_message_id text,
  p_message_id_header text, p_subject text, p_text_body text, p_html_body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_m public.email_messages%rowtype;
  v_si public.sending_identities%rowtype;
  v_e public.campaign_enrolments%rowtype;
  v_next public.email_sequence_steps%rowtype;
  v_cost bigint;
  v_state text;
  v_tz text;
  v_skip boolean;
begin
  select * into v_m from public.email_messages m
  where m.id = p_message_id and m.organisation_id = v_job.organisation_id for update;
  if not found then
    raise exception 'Message not found.' using errcode = 'P0002';
  end if;
  if v_m.status <> 'sending' then
    return jsonb_build_object('duplicate', true, 'status', v_m.status);
  end if;
  if coalesce(p_provider_message_id, '') = '' or char_length(p_provider_message_id) > 300
     or coalesce(p_message_id_header, '') !~ '^<[^<>@\s]+@[^<>@\s]+>$' then
    raise exception 'The provider message id and Message-ID header are required.' using errcode = '22023';
  end if;
  select * into v_si from public.sending_identities s where s.id = v_m.sending_identity_id;
  v_cost := v_si.cost_micros_per_email;
  update public.email_messages set
    status = 'sent', provider_key = p_provider_key, provider_message_id = p_provider_message_id,
    message_id_header = p_message_id_header, subject = left(p_subject, 300), text_body = p_text_body,
    html_body = p_html_body, sent_at = now(), cost_micros = v_cost, current_job_id = null
  where id = v_m.id;
  if v_cost > 0 then
    perform public.record_cost_event(
      v_m.organisation_id, 'outbound_email', v_cost, 'AUD', 1, 'email_message:' || v_m.id::text, 1, 'message',
      p_provider_key, p_job_id, null, 'email_message', v_m.id, v_job.correlation_id, false, v_m.is_synthetic
    );
  end if;
  if v_m.conversation_id is not null then
    update public.conversations set
      last_outbound_at = now(), last_message_at = now(), awaiting = 'customer',
      subject = coalesce(subject, left(p_subject, 300))
    where id = v_m.conversation_id;
  end if;

  -- Next step, or the end of the sequence.
  if v_m.kind = 'campaign' then
    select * into v_e from public.campaign_enrolments e where e.id = v_m.enrolment_id for update;
    update public.campaign_enrolments set current_step = greatest(current_step, v_m.step_number) where id = v_e.id;
    select * into v_next from public.email_sequence_steps s
    where s.campaign_id = v_m.campaign_id and s.step_number = v_m.step_number + 1;
    -- Delays are business days in the recipient's time zone (weekends and
    -- public holidays skipped), at the same local time of day.
    select b.state into v_state from public.businesses b where b.id = v_m.business_id;
    select private.state_timezone(v_state, coalesce(nullif(o.timezone, ''), 'Australia/Sydney')) into v_tz
    from public.organisations o where o.id = v_m.organisation_id;
    select c.skip_public_holidays into v_skip from public.email_campaigns c where c.id = v_m.campaign_id;
    if v_next.id is null then
      perform private.stop_enrolment(v_e.id, 'sequence_complete', 'automation', v_job.locked_by);
    elsif v_e.status = 'active' then
      insert into public.email_messages (
        organisation_id, kind, campaign_id, enrolment_id, step_number, conversation_id, business_id, contact_id,
        sending_identity_id, template_version_id, to_address, to_name, send_after, idempotency_key, is_synthetic, is_test
      ) values (
        v_m.organisation_id, 'campaign', v_m.campaign_id, v_m.enrolment_id, v_next.step_number, v_m.conversation_id,
        v_m.business_id, v_m.contact_id, v_m.sending_identity_id, v_next.template_version_id, v_m.to_address, v_m.to_name,
        private.add_business_days(v_m.organisation_id, v_state, v_tz, now(), v_next.delay_days, coalesce(v_skip, true)),
        'campaign:' || v_m.campaign_id::text || ':' || v_m.business_id::text || ':' || v_m.contact_id::text || ':'
          || v_next.step_number::text,
        v_m.is_synthetic, v_m.is_test
      )
      on conflict do nothing;
    end if;
  end if;

  perform private.publish_event(
    v_m.organisation_id, 'email.sent', 'email_message', v_m.id,
    jsonb_build_object('kind', v_m.kind, 'campaign_id', v_m.campaign_id, 'business_id', v_m.business_id,
                       'step_number', v_m.step_number, 'provider_key', p_provider_key),
    'email.sent:' || v_m.id::text, 'automation', v_job.locked_by, 'worker', v_job.correlation_id, v_job.event_id,
    null, null, v_m.is_synthetic
  );
  return jsonb_build_object('duplicate', false, 'status', 'sent', 'cost_micros', v_cost);
end;
$$;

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
    match_method, match_status, duplicate_of, is_synthetic, is_test
  ) values (
    v_org, v_conv.id, v_conv.business_id, p_provider, v_event_id, left(nullif(btrim(v_msg ->> 'message_id'), ''), 998),
    left(nullif(btrim(v_msg ->> 'in_reply_to'), ''), 998), v_refs, v_from, left(nullif(btrim(v_msg ->> 'from_name'), ''), 200),
    v_to, left(v_msg ->> 'subject', 998), v_text,
    (select coalesce(jsonb_agg(jsonb_build_object('filename', left(a ->> 'filename', 255),
                                                  'content_type', left(a ->> 'content_type', 100),
                                                  'size', (a ->> 'size')::bigint)), '[]'::jsonb)
     from (select a from jsonb_array_elements(coalesce(v_msg -> 'attachments', '[]'::jsonb)) a limit 20) x),
    coalesce((v_msg ->> 'auto_submitted')::boolean, false), v_sha, v_method, v_match, v_dup,
    coalesce(p_is_synthetic, false) or coalesce(v_conv.is_synthetic, false), coalesce(v_conv.is_test, false)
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

create or replace function public.process_unsubscribe(p_organisation_id uuid, p_contact_id uuid, p_message_id uuid, p_channel text)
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
  -- A test email went to the test inbox, not to this contact: record the click only.
  if exists (select 1 from public.email_messages m
             where m.id = p_message_id and m.organisation_id = p_organisation_id and m.is_test) then
    update public.email_messages set test_unsubscribed_at = coalesce(test_unsubscribed_at, now()) where id = p_message_id;
    return jsonb_build_object('ok', true, 'test', true);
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

create or replace function public.ingest_provider_unsubscribe(
  p_provider text, p_event_id text, p_provider_message_id text, p_occurred_at timestamptz default null,
  p_is_synthetic boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'Unknown email provider.' using errcode = '22023';
  end if;
  if p_event_id is null or char_length(p_event_id) not between 1 and 300
     or p_provider_message_id is null or char_length(p_provider_message_id) not between 1 and 300 then
    raise exception 'The event needs an id and a message id.' using errcode = '22023';
  end if;
  select * into v_m from public.email_messages m
  where m.provider_key = p_provider and m.provider_message_id = p_provider_message_id for update;
  if not found then
    return jsonb_build_object('stored', false, 'reason', 'unknown_message');
  end if;
  if exists (select 1 from public.email_delivery_events e where e.provider_key = p_provider and e.provider_event_id = p_event_id) then
    return jsonb_build_object('stored', false, 'duplicate', true);
  end if;
  if v_m.is_test then
    update public.email_messages set test_unsubscribed_at = coalesce(test_unsubscribed_at, now()) where id = v_m.id;
  else
    perform private.apply_unsubscribe(v_m.organisation_id, v_m.to_address, v_m.contact_id, v_m.id, 'provider', v_m.is_synthetic);
  end if;
  insert into public.email_delivery_events (organisation_id, provider_key, provider_event_id, message_id, event_type,
                                            occurred_at, applied, is_synthetic)
  values (v_m.organisation_id, p_provider, p_event_id, v_m.id, 'unsubscribed', coalesce(p_occurred_at, now()), not v_m.is_test,
          coalesce(p_is_synthetic, false) or v_m.is_synthetic);
  return jsonb_build_object('stored', true, 'applied', not v_m.is_test, 'message_id', v_m.id);
end;
$$;

create or replace function public.upsert_sending_identity(p_organisation_id uuid, p_identity_id uuid, p_identity jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'email.settings');
  v_keys text[];
  v_provider text;
  v_address text;
  v_before public.sending_identities%rowtype;
  v_id uuid;
  v_material boolean;
begin
  if p_identity is null or jsonb_typeof(p_identity) <> 'object' then
    raise exception 'The sending identity is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_identity) k;
  if not (v_keys <@ array['label', 'from_name', 'from_address', 'reply_domain', 'provider_key', 'company_name', 'company_abn',
                          'postal_address', 'daily_limit', 'per_minute_limit', 'cost_micros_per_email']) then
    raise exception 'The sending identity has unknown fields.' using errcode = '22023';
  end if;
  v_provider := coalesce(private.cfg_text(p_identity, 'provider_key', 'Provider', 20, false), 'simulated');
  if v_provider not in ('simulated', 'resend', 'mailersend') then
    raise exception 'Unknown email provider.' using errcode = '22023';
  end if;
  v_address := private.normalise_email(p_identity ->> 'from_address');
  if v_address is null then
    raise exception 'Enter a valid from address.' using errcode = '22023';
  end if;
  if v_provider = 'simulated' and private.email_domain(v_address) !~ '(^|\.)(example\.(com|net|org)|example|test|invalid)$' then
    raise exception 'Simulated identities must use a reserved example domain (for example outreach.example).' using errcode = '22023';
  end if;
  if p_identity_id is not null then
    select * into v_before from public.sending_identities s
    where s.id = p_identity_id and s.organisation_id = p_organisation_id for update;
    if not found then
      raise exception 'Sending identity not found.' using errcode = 'P0002';
    end if;
    if v_before.status = 'retired' then
      raise exception 'A retired identity cannot change.' using errcode = '23514';
    end if;
  end if;
  begin
    if p_identity_id is null then
      insert into public.sending_identities (
        organisation_id, label, from_name, from_address, reply_domain, provider_key, company_name, company_abn,
        postal_address, daily_limit, per_minute_limit, cost_micros_per_email, is_synthetic, created_by
      ) values (
        p_organisation_id,
        private.cfg_text(p_identity, 'label', 'Label', 120, true),
        private.cfg_text(p_identity, 'from_name', 'From name', 120, true),
        v_address,
        lower(private.cfg_text(p_identity, 'reply_domain', 'Reply domain', 253, true)),
        v_provider,
        private.cfg_text(p_identity, 'company_name', 'Company name', 200, true),
        nullif(regexp_replace(coalesce(p_identity ->> 'company_abn', ''), '\s', '', 'g'), ''),
        private.cfg_text(p_identity, 'postal_address', 'Postal address', 300, true),
        coalesce((p_identity ->> 'daily_limit')::int, 200),
        coalesce((p_identity ->> 'per_minute_limit')::int, 10),
        coalesce((p_identity ->> 'cost_micros_per_email')::bigint, 1000),
        v_provider = 'simulated', v_user
      )
      returning id into v_id;
    else
      update public.sending_identities set
        label = private.cfg_text(p_identity, 'label', 'Label', 120, true),
        from_name = private.cfg_text(p_identity, 'from_name', 'From name', 120, true),
        from_address = v_address,
        reply_domain = lower(private.cfg_text(p_identity, 'reply_domain', 'Reply domain', 253, true)),
        provider_key = v_provider,
        company_name = private.cfg_text(p_identity, 'company_name', 'Company name', 200, true),
        company_abn = nullif(regexp_replace(coalesce(p_identity ->> 'company_abn', ''), '\s', '', 'g'), ''),
        postal_address = private.cfg_text(p_identity, 'postal_address', 'Postal address', 300, true),
        daily_limit = coalesce((p_identity ->> 'daily_limit')::int, daily_limit),
        per_minute_limit = coalesce((p_identity ->> 'per_minute_limit')::int, per_minute_limit),
        cost_micros_per_email = coalesce((p_identity ->> 'cost_micros_per_email')::bigint, cost_micros_per_email),
        is_synthetic = v_provider = 'simulated'
      where id = p_identity_id
      returning id into v_id;
      -- Changing who mail comes from needs approval again.
      v_material := v_before.from_address is distinct from v_address or v_before.provider_key is distinct from v_provider
                    or v_before.reply_domain is distinct from lower(p_identity ->> 'reply_domain');
      if v_material and v_before.status in ('approved', 'suspended') then
        update public.sending_identities set status = 'suspended',
          status_reason = 'Address, domain or provider changed; approve it again.' where id = v_id and status = 'approved';
      end if;
    end if;
  exception
    when unique_violation then
      raise exception 'Another identity already uses that address.' using errcode = '23505';
    when check_violation or invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Check the identity: valid ABN, postal address (10–300 characters), limits and cost.' using errcode = '22023';
  end;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_identity_id is null then 'email.identity_created' else 'email.identity_updated' end,
    'sending_identity', v_id::text, null, case when p_identity_id is null then null else to_jsonb(v_before) end,
    p_identity, null, 'email'
  );
  perform private.publish_event(
    p_organisation_id, 'email.identity_changed', 'sending_identity', v_id,
    jsonb_build_object('change', case when p_identity_id is null then 'created' else 'updated' end,
                       'status', (select s.status from public.sending_identities s where s.id = v_id)),
    'email.identity_changed:' || v_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, v_provider = 'simulated'
  );
  return v_id;
end;
$$;

create or replace function public.get_email_delivery_stats(p_organisation_id uuid, p_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 365);
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  return jsonb_build_object(
    'days', v_days,
    'by_identity', (select coalesce(jsonb_agg(x order by x ->> 'label'), '[]'::jsonb) from (
      select jsonb_build_object('identity_id', s.id, 'label', s.label, 'status', s.status,
        'sent', count(m.id) filter (where m.sent_at is not null),
        'delivered', count(m.id) filter (where m.status in ('delivered', 'complained') and m.delivered_at is not null),
        'bounced_hard', count(m.id) filter (where m.bounce_type = 'hard'),
        'bounced_soft', count(m.id) filter (where m.bounce_type = 'soft'),
        'complained', count(m.id) filter (where m.complained_at is not null),
        'opened', count(m.id) filter (where m.first_opened_at is not null),
        'clicked', count(m.id) filter (where m.first_clicked_at is not null),
        'track_opens', s.track_opens, 'track_clicks', s.track_clicks,
        'is_synthetic', s.is_synthetic) as x
      from public.sending_identities s
      left join public.email_messages m on m.sending_identity_id = s.id and m.kind = 'campaign'
        and m.sent_at > now() - make_interval(days => v_days)
      where s.organisation_id = p_organisation_id
      group by s.id) t),
    'by_campaign', (select coalesce(jsonb_agg(x order by x ->> 'name'), '[]'::jsonb) from (
      select jsonb_build_object('campaign_id', c.id, 'name', c.name, 'status', c.status,
        'enrolled', (select count(*) from public.campaign_enrolments e where e.campaign_id = c.id),
        'active', (select count(*) from public.campaign_enrolments e where e.campaign_id = c.id and e.status = 'active'),
        'sent', count(m.id) filter (where m.sent_at is not null),
        'delivered', count(m.id) filter (where m.delivered_at is not null),
        'bounced_hard', count(m.id) filter (where m.bounce_type = 'hard'),
        'complained', count(m.id) filter (where m.complained_at is not null),
        'blocked', count(m.id) filter (where m.status = 'blocked'),
        'opened', count(m.id) filter (where m.first_opened_at is not null),
        'clicked', count(m.id) filter (where m.first_clicked_at is not null),
        'test_mode', c.test_mode,
        'replied', (select count(*) from public.campaign_enrolments e where e.campaign_id = c.id and e.stop_reason = 'replied'),
        'unsubscribed', (select count(*) from public.campaign_enrolments e where e.campaign_id = c.id and e.stop_reason = 'unsubscribed'),
        'spent_micros', coalesce(sum(m.cost_micros), 0), 'budget_micros', c.budget_micros,
        'is_synthetic', c.is_synthetic) as x
      from public.email_campaigns c
      left join public.email_messages m on m.campaign_id = c.id and m.sent_at > now() - make_interval(days => v_days)
      where c.organisation_id = p_organisation_id
      group by c.id) t)
  );
end;
$$;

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
                 where cv.business_id = p_business_id and cv.last_inbound_at is not null and not cv.is_test) then 'replied'
    when exists (select 1 from public.email_messages m
                 where m.business_id = p_business_id and m.kind = 'campaign' and m.sent_at is not null and not m.is_test) then 'contacted'
    else 'none'
  end;
$$;

create or replace function private.deal_journey_rows(p_organisation_id uuid, p_business_id uuid default null)
returns table (
  business_id uuid, business_name text, suburb text, state text, is_synthetic boolean,
  emailed_at timestamptz, delivered_at timestamptz, emails_sent int, bounced boolean, suppressed boolean,
  replied_at timestamptz, last_inbound_at timestamptz, conversation_id uuid, conversation_status text,
  negotiation_id uuid, negotiation_status text, negotiating_at timestamptz,
  agreement_id uuid, agreement_status text, agreement_sent_at timestamptz, agreed_at timestamptz,
  cases_total int, cases_submitted int, submitted_at timestamptz, cases_unsuccessful int,
  removals_verified int, verified_at timestamptz, uninvoiced_cents bigint,
  invoice_id uuid, invoice_status text, invoiced_at timestamptz, invoiced_cents bigint, paid_cents bigint, paid_at timestamptz,
  overdue boolean, last_activity_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  em as (
    select m.business_id, min(m.sent_at) as emailed_at, min(m.delivered_at) as delivered_at, count(*)::int as emails_sent,
           bool_or(m.status = 'bounced' and m.bounce_type = 'hard') as bounced, max(m.sent_at) as last_sent_at
    from public.email_messages m
    where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null and m.business_id is not null
      and not m.is_test
      and (p_business_id is null or m.business_id = p_business_id)
    group by m.business_id
  ),
  rp as (
    select i.business_id, min(i.received_at) as replied_at, max(i.received_at) as last_inbound_at
    from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched' and not i.is_test
      and i.duplicate_of is null and not i.auto_submitted
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office')
      and (p_business_id is null or i.business_id = p_business_id)
    group by i.business_id
  ),
  cv as (
    select distinct on (c.business_id) c.business_id, c.id, c.status, c.last_message_at
    from public.conversations c
    where c.organisation_id = p_organisation_id and (p_business_id is null or c.business_id = p_business_id)
    order by c.business_id, c.last_message_at desc nulls last, c.created_at desc
  ),
  ng as (
    select distinct on (n.business_id) n.business_id, n.id, n.status, n.created_at, n.updated_at,
           min(n.created_at) over (partition by n.business_id) as first_at
    from public.negotiations n
    where n.organisation_id = p_organisation_id and (p_business_id is null or n.business_id = p_business_id)
    order by n.business_id, n.created_at desc
  ),
  ag as (
    select distinct on (a.business_id) a.business_id, a.id, a.status, a.updated_at,
           case when a.status <> 'draft' then coalesce((select min(e.occurred_at) from public.domain_events e
             where e.organisation_id = p_organisation_id and e.entity_id = a.id and e.event_type = 'agreement.sent'), a.state_entered_at) end as sent_at,
           min(a.accepted_at) over (partition by a.business_id) as first_accepted_at
    from public.agreements a
    where a.organisation_id = p_organisation_id and (p_business_id is null or a.business_id = p_business_id)
    order by a.business_id, (a.accepted_at is not null) desc, a.created_at desc
  ),
  rc as (
    select r.business_id, count(*)::int as total, count(r.submitted_at)::int as submitted, min(r.submitted_at) as submitted_at,
           count(*) filter (where r.status = 'closed_unsuccessful' or r.outcome = 'not_removed')::int as unsuccessful,
           max(r.updated_at) as updated_at
    from public.review_cases r
    where r.organisation_id = p_organisation_id and (p_business_id is null or r.business_id = p_business_id)
    group by r.business_id
  ),
  co as (
    select o.business_id, count(*)::int as verified, min(o.verified_at) as verified_at,
           coalesce(sum(o.total_cents) filter (where o.status = 'chargeable'), 0)::bigint as uninvoiced_cents
    from public.case_outcomes o
    where o.organisation_id = p_organisation_id and o.status <> 'void' and (p_business_id is null or o.business_id = p_business_id)
    group by o.business_id
  ),
  iv as (
    select i.business_id,
           (array_agg(i.id order by i.issue_date desc nulls last, i.created_at desc))[1] as latest_id,
           (array_agg(i.status order by i.issue_date desc nulls last, i.created_at desc))[1] as latest_status,
           min(i.issue_date)::timestamptz as invoiced_at,
           coalesce(sum(i.total_cents), 0)::bigint as total_cents, coalesce(sum(i.paid_cents), 0)::bigint as paid_cents,
           bool_and(i.status = 'paid') as all_paid,
           max(i.state_entered_at) filter (where i.status = 'paid') as paid_at,
           bool_or(i.status = 'overdue') as overdue, max(i.updated_at) as updated_at
    from public.invoices i
    where i.organisation_id = p_organisation_id and i.status not in ('draft', 'cancelled')
      and (p_business_id is null or i.business_id = p_business_id)
    group by i.business_id
  ),
  ids as (
    select em.business_id from em union select rp.business_id from rp union select ng.business_id from ng
    union select ag.business_id from ag union select rc.business_id from rc union select iv.business_id from iv
  )
  select
    b.id, b.display_name, b.suburb, b.state, b.is_synthetic,
    em.emailed_at, em.delivered_at, coalesce(em.emails_sent, 0), coalesce(em.bounced, false),
    exists (select 1 from public.business_contacts c
            where c.business_id = b.id and c.kind = 'email' and (private.suppression_for(c.organisation_id, c.value)).id is not null),
    rp.replied_at, rp.last_inbound_at, cv.id, cv.status,
    ng.id, ng.status, ng.first_at,
    ag.id, ag.status, ag.sent_at, ag.first_accepted_at,
    coalesce(rc.total, 0), coalesce(rc.submitted, 0), rc.submitted_at, coalesce(rc.unsuccessful, 0),
    coalesce(co.verified, 0), co.verified_at, coalesce(co.uninvoiced_cents, 0),
    iv.latest_id, iv.latest_status, iv.invoiced_at, coalesce(iv.total_cents, 0), coalesce(iv.paid_cents, 0),
    case when iv.all_paid then iv.paid_at end, coalesce(iv.overdue, false),
    greatest(em.last_sent_at, rp.last_inbound_at, cv.last_message_at, ng.updated_at, ag.updated_at, rc.updated_at, iv.updated_at)
  from ids
  join public.businesses b on b.id = ids.business_id
  left join em on em.business_id = b.id
  left join rp on rp.business_id = b.id
  left join cv on cv.business_id = b.id
  left join ng on ng.business_id = b.id
  left join ag on ag.business_id = b.id
  left join rc on rc.business_id = b.id
  left join co on co.business_id = b.id
  left join iv on iv.business_id = b.id
  where b.organisation_id = p_organisation_id;
$$;

create or replace function public.get_outreach_policy(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'contacts.read');
  return coalesce(
    (select to_jsonb(p) - 'organisation_id' from public.outreach_policies p where p.organisation_id = p_organisation_id),
    jsonb_build_object('allow_conspicuous_publication', false, 'legal_review_reference', null, 'changed_by', null,
                       'changed_at', null, 'allow_website_lookups', false, 'website_lookups_changed_by', null,
                       'website_lookups_changed_at', null, 'test_inbox_address', null, 'test_inbox_live', false,
                       'test_inbox_changed_by', null, 'test_inbox_changed_at', null));
end;
$$;

create or replace function private.funnel_units(p_organisation_id uuid)
returns table (metric text, unit_id uuid, business_id uuid, anchor_at timestamptz, outcome text, event_at timestamptz,
               industry_key text, state text, amount_cents bigint, paid_cents bigint, is_synthetic boolean)
language sql stable security definer set search_path = '' as $$
  with
  cfg as (
    select private.analytics_horizon(p_organisation_id, 'reply') as reply_days,
           private.analytics_horizon(p_organisation_id, 'agreement') as agreement_days,
           private.analytics_horizon(p_organisation_id, 'end_to_end') as e2e_days,
           coalesce((select o.timezone from public.organisations o where o.id = p_organisation_id), 'Australia/Sydney') as tz
  ),
  delivered as (
    select m.business_id, min(coalesce(m.delivered_at, m.sent_at)) as first_delivery, bool_or(m.is_synthetic) as syn
    from public.email_messages m
    where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.business_id is not null
      and m.status in ('delivered', 'complained') and not m.is_test
    group by m.business_id
  ),
  replies as (
    select i.business_id, min(i.received_at) as first_reply,
           min(i.received_at) filter (where i.category = any (private.positive_reply_categories())) as first_positive,
           bool_or(i.category is null) as unclassified, bool_or(i.is_synthetic) as syn
    from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched'
      and i.duplicate_of is null and not i.auto_submitted and not i.is_test
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office', 'potential_security_threat')
    group by i.business_id
  ),
  accepted as (
    select a.business_id, min(a.accepted_at) as accepted_at
    from public.agreements a where a.organisation_id = p_organisation_id and a.accepted_at is not null
    group by a.business_id
  ),
  declined as (
    select n.business_id, max(n.state_entered_at) as declined_at
    from public.negotiations n where n.organisation_id = p_organisation_id
    group by n.business_id having bool_and(n.status = 'declined')
  ),
  paid as (
    select i.business_id, min(i.state_entered_at) as paid_at
    from public.invoices i where i.organisation_id = p_organisation_id and i.status = 'paid'
    group by i.business_id
  )
  select 'qualification', o.id, o.business_id, o.created_at,
         case when o.status = 'qualified' then 's'
              when o.status = 'disqualified' and o.disqualified_by is not null
                   and coalesce(o.disqualification_code, '') <> 'duplicate' then 'f'
              when o.status in ('identified', 'assessed') then 'p' end,
         case when o.status = 'qualified' then o.qualified_at when o.status = 'disqualified' then o.disqualified_at end,
         b.industry_key, b.state, null::bigint, null::bigint, o.is_synthetic
  from public.opportunities o join public.businesses b on b.id = o.business_id
  where o.organisation_id = p_organisation_id
  union all
  select 'delivery', m.id, m.business_id, m.sent_at,
         case when m.status in ('delivered', 'complained') then 's' when m.status = 'bounced' then 'f'
              when m.status = 'sent' then 'p' end,
         coalesce(m.delivered_at, m.bounced_at), b.industry_key, b.state, null, null, m.is_synthetic
  from public.email_messages m join public.businesses b on b.id = m.business_id
  where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null and not m.is_test
  union all
  select 'reply', d.business_id, d.business_id, d.first_delivery,
         case when r.first_reply is not null and r.first_reply <= d.first_delivery + make_interval(days => cfg.reply_days) then 's'
              when now() > d.first_delivery + make_interval(days => cfg.reply_days) then 'f' else 'p' end,
         case when r.first_reply <= d.first_delivery + make_interval(days => cfg.reply_days) then r.first_reply end,
         b.industry_key, b.state, null, null, d.syn
  from delivered d cross join cfg join public.businesses b on b.id = d.business_id
  left join replies r on r.business_id = d.business_id
  union all
  select 'positive_reply', r.business_id, r.business_id, r.first_reply,
         case when r.first_positive is not null then 's' when not r.unclassified then 'f' else 'p' end,
         r.first_positive, b.industry_key, b.state, null, null, r.syn
  from replies r join public.businesses b on b.id = r.business_id
  union all
  select 'agreement', r.business_id, r.business_id, r.first_positive,
         case when a.accepted_at is not null and a.accepted_at <= r.first_positive + make_interval(days => cfg.agreement_days) then 's'
              when x.declined_at is not null or now() > r.first_positive + make_interval(days => cfg.agreement_days) then 'f'
              else 'p' end,
         coalesce(case when a.accepted_at <= r.first_positive + make_interval(days => cfg.agreement_days) then a.accepted_at end,
                  x.declined_at),
         b.industry_key, b.state, null, null, r.syn
  from replies r cross join cfg join public.businesses b on b.id = r.business_id
  left join accepted a on a.business_id = r.business_id
  left join declined x on x.business_id = r.business_id
  where r.first_positive is not null
  union all
  select 'case_submission', c.id, c.business_id, c.created_at,
         case when c.submitted_at is not null then 's' when c.status in ('closed_unsuccessful', 'not_eligible') then 'f' else 'p' end,
         coalesce(c.submitted_at, case when c.status in ('closed_unsuccessful', 'not_eligible') then c.state_entered_at end),
         b.industry_key, b.state, null, null, c.is_synthetic
  from public.review_cases c join public.businesses b on b.id = c.business_id
  where c.organisation_id = p_organisation_id
  union all
  select 'dispute_success', c.id, c.business_id, c.submitted_at,
         case when c.status in ('removal_verified', 'closed_successful') or c.outcome = 'removed' then 's'
              when c.status = 'closed_unsuccessful' then 'f' else 'p' end,
         case when c.status in ('removal_verified', 'closed_successful') or c.outcome = 'removed' then c.outcome_verified_at
              when c.status = 'closed_unsuccessful' then c.state_entered_at end,
         b.industry_key, b.state, null, null, c.is_synthetic
  from public.review_cases c join public.businesses b on b.id = c.business_id
  where c.organisation_id = p_organisation_id and c.submitted_at is not null
  union all
  select 'payment', i.id, i.business_id, (i.issue_date::timestamp) at time zone cfg.tz,
         case when i.status = 'paid' then 's' when i.status = 'written_off' then 'f' else 'p' end,
         case when i.status in ('paid', 'written_off') then i.state_entered_at end,
         b.industry_key, b.state, i.total_cents, i.paid_cents, i.is_synthetic
  from public.invoices i cross join cfg join public.businesses b on b.id = i.business_id
  where i.organisation_id = p_organisation_id and i.issue_date is not null and i.status not in ('draft', 'cancelled')
  union all
  select 'end_to_end', b.id, b.id, b.first_seen_at,
         case when p.paid_at is not null and p.paid_at <= b.first_seen_at + make_interval(days => cfg.e2e_days) then 's'
              when now() > b.first_seen_at + make_interval(days => cfg.e2e_days) then 'f' else 'p' end,
         case when p.paid_at <= b.first_seen_at + make_interval(days => cfg.e2e_days) then p.paid_at end,
         b.industry_key, b.state, null, null, b.is_synthetic
  from public.businesses b cross join cfg left join paid p on p.business_id = b.id
  where b.organisation_id = p_organisation_id and b.status <> 'merged';
$$;

create or replace function public.get_durations(p_organisation_id uuid, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean;
  v_tz text;
  v_rows jsonb;
  v_synthetic boolean;
begin
  perform private.require_permission(p_organisation_id, 'analytics.read');
  if p_kind not in ('email_to_reply', 'reply_to_agreement', 'agreement_to_submission', 'submission_to_decision',
                    'verified_to_invoice', 'invoice_to_payment') then
    raise exception 'Unknown duration.' using errcode = '22023';
  end if;
  v_live := private.org_is_live(p_organisation_id);
  select coalesce(o.timezone, 'Australia/Sydney') into v_tz from public.organisations o where o.id = p_organisation_id;

  with spans as (
    -- start, end (event or censoring time), outcome (null = censored)
    select d.first_delivery as started, coalesce(least(f.event_at, e.stopped_at), now()) as ended,
           case when f.event_at is not null and (e.stopped_at is null or f.event_at <= e.stopped_at) then 'reply'
                when e.stopped_at is not null then e.reason end as outcome, d.syn as is_synthetic
    from (select m.business_id, min(coalesce(m.delivered_at, m.sent_at)) as first_delivery, bool_or(m.is_synthetic) as syn
          from public.email_messages m
          where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.status in ('delivered', 'complained')
            and m.business_id is not null and not m.is_test
          group by m.business_id) d
    left join lateral (select min(i.received_at) as event_at from public.inbound_emails i
                       where i.organisation_id = p_organisation_id and i.business_id = d.business_id
                         and i.match_status = 'matched' and i.duplicate_of is null and not i.auto_submitted and not i.is_test
                         and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office', 'potential_security_threat')
                         and i.received_at >= d.first_delivery) f on true
    left join lateral (select min(ce.finished_at) as stopped_at,
                              (array_agg(case ce.stop_reason when 'unsubscribed' then 'unsubscribed' else 'complaint' end
                                         order by ce.finished_at))[1] as reason
                       from public.campaign_enrolments ce
                       where ce.business_id = d.business_id and ce.stop_reason in ('unsubscribed', 'complaint')
                         and ce.finished_at >= d.first_delivery) e on true
    where p_kind = 'email_to_reply'
    union all
    select f.anchor_at, coalesce(f.event_at, now()),
           case f.outcome when 's' then 'agreement' when 'f' then case when f.event_at is not null then 'declined' end end,
           f.is_synthetic
    from private.funnel_units(p_organisation_id) f
    where p_kind = 'reply_to_agreement' and f.metric = 'agreement'
    union all
    select c.created_at, coalesce(c.submitted_at, case when c.status in ('closed_unsuccessful', 'not_eligible') then c.state_entered_at end, now()),
           case when c.submitted_at is not null then 'submitted'
                when c.status in ('closed_unsuccessful', 'not_eligible') then 'closed' end,
           c.is_synthetic
    from public.review_cases c
    where p_kind = 'agreement_to_submission' and c.organisation_id = p_organisation_id
    union all
    select c.submitted_at,
           coalesce(c.official_decision_at, case when c.outcome_method = 'agreed_verification' then c.outcome_verified_at end, now()),
           case when c.official_decision_at is not null then 'decision_' || c.official_decision
                when c.outcome_method = 'agreed_verification' and c.outcome_verified_at is not null then 'decision_removed' end,
           c.is_synthetic
    from public.review_cases c
    where p_kind = 'submission_to_decision' and c.organisation_id = p_organisation_id and c.submitted_at is not null
    union all
    select o.verified_at, coalesce(inv.issued_at, now()), case when inv.issued_at is not null then 'invoiced' end, o.is_synthetic
    from public.case_outcomes o
    left join lateral (select min((i.issue_date::timestamp) at time zone v_tz) as issued_at
                       from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
                       where l.case_outcome_id = o.id and not l.released and i.issue_date is not null) inv on true
    where p_kind = 'verified_to_invoice' and o.organisation_id = p_organisation_id
    union all
    select (i.issue_date::timestamp) at time zone v_tz,
           case when i.status in ('paid', 'written_off', 'disputed', 'cancelled') then i.state_entered_at else now() end,
           case i.status when 'paid' then 'paid' when 'written_off' then 'written_off' end,
           i.is_synthetic
    from public.invoices i
    where p_kind = 'invoice_to_payment' and i.organisation_id = p_organisation_id and i.issue_date is not null
      and i.status <> 'draft'
  )
  select coalesce(jsonb_agg(jsonb_build_array(round((extract(epoch from (s.ended - s.started)) / 86400.0)::numeric, 3), s.outcome)), '[]'::jsonb),
         coalesce(bool_or(s.is_synthetic), false)
  into v_rows, v_synthetic
  from (select * from spans where started is not null and ended >= started and not (v_live and is_synthetic)
        order by started desc limit 20000) s;

  return jsonb_build_object('kind', p_kind, 'as_of', now(), 'rows', v_rows, 'is_synthetic', v_synthetic);
end;
$$;

create or replace function private.forecast_inputs(p_organisation_id uuid, p_discovered int, p_scenario text, p_target_cents bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_live boolean := private.org_is_live(p_organisation_id);
  v_m public.scoring_model_versions%rowtype := private.active_scoring_model(p_organisation_id);
  v_rates jsonb := '{}'::jsonb;
  v_assume text[] := '{}';
  v_stage record;
  v_est record;
  v_s bigint;
  v_f bigint;
  v_msgs numeric;
  v_cases jsonb;
  v_prices jsonb;
  v_since timestamptz := now() - interval '90 days';
  v_costs jsonb;
  v_labour jsonb := private.get_setting(p_organisation_id, 'analytics.labour');
  v_n bigint;
  v_price bigint;
  v_gst boolean;
begin
  for v_stage in select * from (values ('qualification', 'suitable_prospect'), ('delivery', 'email_delivery'), ('reply', 'reply'),
                                       ('positive_reply', 'positive_reply'), ('agreement', 'agreement'),
                                       ('case_success', 'dispute_success'), ('payment', 'payment')) t(k, stage) loop
    select e.posterior_alpha, e.posterior_beta, e.successes + e.failures as n, e.data_status into v_est
    from public.probability_estimates e
    where e.organisation_id = p_organisation_id and e.model_version_id = v_m.id and e.stage = v_stage.stage
      and e.segment_type = 'organisation';
    if v_est is null or v_est.posterior_alpha is null then
      v_rates := v_rates || jsonb_build_object(v_stage.k, jsonb_build_object('alpha', 1, 'beta', 1, 'n', 0));
      v_assume := v_assume || format('%s: no estimate yet, uniform prior', v_stage.k);
    else
      v_rates := v_rates || jsonb_build_object(v_stage.k, jsonb_build_object('alpha', v_est.posterior_alpha,
                                                                           'beta', v_est.posterior_beta, 'n', v_est.n));
      if v_est.n = 0 then
        v_assume := v_assume || format('%s: configured prior only (no outcomes yet)', v_stage.k);
      end if;
    end if;
  end loop;

  -- Contactable: qualified opportunities with an email contact.
  select count(*) filter (where exists (select 1 from public.business_contacts c where c.business_id = o.business_id and c.kind = 'email')),
         count(*) filter (where not exists (select 1 from public.business_contacts c where c.business_id = o.business_id and c.kind = 'email'))
  into v_s, v_f
  from public.opportunities o
  where o.organisation_id = p_organisation_id and o.status = 'qualified' and not (v_live and o.is_synthetic);
  v_rates := v_rates || jsonb_build_object('contactable', jsonb_build_object('alpha', 1 + v_s, 'beta', 1 + v_f, 'n', v_s + v_f));
  if v_s + v_f = 0 then
    v_assume := v_assume || 'contactable: no qualified opportunities yet, uniform prior'::text;
  end if;

  select avg(cnt) into v_msgs from (select count(*) as cnt from public.email_messages m
                                    where m.organisation_id = p_organisation_id and m.kind = 'campaign' and m.sent_at is not null
                                      and not m.is_test and not (v_live and m.is_synthetic) group by m.enrolment_id) x;
  if v_msgs is null then
    v_assume := v_assume || 'messages per prospect: no campaign emails yet, assumed 1'::text;
  end if;

  select jsonb_agg(cnt) into v_cases from (
    select count(c.id)::int as cnt from public.agreements a join public.review_cases c on c.agreement_id = a.id
    where a.organisation_id = p_organisation_id and a.accepted_at is not null and not (v_live and a.is_synthetic)
    group by a.id order by max(a.accepted_at) desc limit 2000) x;
  if v_cases is null then
    v_cases := '[1]'::jsonb;
    v_assume := v_assume || 'cases per agreement: no accepted agreements yet, assumed 1'::text;
  end if;

  select jsonb_agg(price) into v_prices from (
    select i.unit_price_cents as price from public.agreement_items i join public.agreements a on a.id = i.agreement_id
    where a.organisation_id = p_organisation_id and a.accepted_at is not null and not (v_live and a.is_synthetic)
    order by a.accepted_at desc limit 2000) x;
  if v_prices is null then
    -- No agreed prices yet: the active pricing version's standard price (what a quote would offer).
    select v.standard_unit_price_cents, v.gst_registered into v_price, v_gst
    from public.pricing_versions v where v.organisation_id = p_organisation_id and v.status = 'active';
    if v_price is not null then
      v_prices := jsonb_build_array(v_price);
      v_assume := v_assume || format('unit price: no accepted agreements yet, assumed the active price of A$%s%s',
                                     to_char(v_price / 100.0, 'FM999,999,990.00'),
                                     case when v_gst then ' ex GST' else ' (not registered for GST)' end);
    else
      v_prices := '[0]'::jsonb;
      v_assume := v_assume || 'unit price: no accepted agreements and no active pricing version, assumed A$0'::text;
    end if;
  end if;

  -- Unit costs over the last 90 days (AUD micros per unit).
  with c as (
    select c.category_key, sum(c.amount_micros) as micros from public.cost_events c
    where c.organisation_id = p_organisation_id and c.occurred_at >= v_since and not (v_live and c.is_synthetic)
    group by c.category_key
  )
  select jsonb_build_object(
    'discovery_per_business', coalesce((select sum(micros) from c where category_key in ('discovery_api', 'business_details_api',
                                         'contact_data_api', 'review_retrieval_api')), 0)::numeric
                              / greatest(1, (select count(*) from public.businesses b where b.organisation_id = p_organisation_id
                                               and b.first_seen_at >= v_since and not (v_live and b.is_synthetic))),
    'email', coalesce((select sum(micros) from c where category_key = 'outbound_email'), 0)::numeric
             / greatest(1, (select count(*) from public.email_messages m where m.organisation_id = p_organisation_id
                              and m.sent_at >= v_since and not (v_live and m.is_synthetic))),
    'ai_per_reply', coalesce((select sum(micros) from c where category_key like 'ai\_%'), 0)::numeric
                    / greatest(1, (select count(*) from public.inbound_emails i where i.organisation_id = p_organisation_id
                                     and i.received_at >= v_since and not (v_live and i.is_synthetic))),
    'monitoring_per_case', coalesce((select sum(micros) from c where category_key = 'review_monitoring_api'), 0)::numeric
                           / greatest(1, (select count(*) from public.review_cases rc where rc.organisation_id = p_organisation_id
                                            and rc.updated_at >= v_since and not (v_live and rc.is_synthetic))),
    'payment_processing_per_invoice', coalesce((select sum(micros) from c where category_key = 'payment_processing'), 0)::numeric
                                      / greatest(1, (select count(*) from public.invoices i where i.organisation_id = p_organisation_id
                                                       and i.status = 'paid' and i.state_entered_at >= v_since))
  ) into v_costs;
  select count(*) into v_n from public.cost_events c where c.organisation_id = p_organisation_id and c.occurred_at >= v_since;
  if v_n = 0 then
    v_assume := v_assume || 'unit costs: no costs recorded in the last 90 days'::text;
  end if;
  v_assume := v_assume || format('labour: %s minutes per case at %s cents per hour (settings)',
                                 coalesce(v_labour ->> 'minutes_per_case', '45'), coalesce(v_labour ->> 'rate_cents_per_hour', '5000'));

  return jsonb_build_object(
    'discovered', p_discovered,
    'rates', v_rates,
    'messages_per_prospect', round(least(10, greatest(1, coalesce(v_msgs, 1))), 4),
    'cases_per_agreement', v_cases,
    'unit_prices_cents', v_prices,
    'costs_micros', v_costs,
    'labour', jsonb_build_object('minutes_per_case', coalesce((v_labour ->> 'minutes_per_case')::numeric, 45),
                                 'rate_cents_per_hour', coalesce((v_labour ->> 'rate_cents_per_hour')::int, 5000)),
    'scenario', p_scenario,
    'target_contribution_cents', p_target_cents,
    'assumptions', to_jsonb(v_assume)
  );
end;
$$;

create or replace function private.campaign_material_hash(p_campaign_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select encode(sha256(convert_to((jsonb_build_object(
    'identity', c.sending_identity_id, 'audience', c.audience, 'daily', c.daily_send_limit, 'max', c.max_recipients,
    'budget', c.budget_micros, 'window', jsonb_build_array(c.send_window_start, c.send_window_end, to_jsonb(c.send_days)),
    'steps', (select coalesce(jsonb_agg(jsonb_build_array(s.step_number, s.template_version_id, s.delay_days)
                                         order by s.step_number), '[]'::jsonb)
              from public.email_sequence_steps s where s.campaign_id = c.id)
  -- Added only when not the default, so campaigns approved before keep their hash.
  ) || case when c.test_mode then '{}'::jsonb else jsonb_build_object('test_mode', false) end
    || case when c.skip_public_holidays then '{}'::jsonb else jsonb_build_object('skip_public_holidays', false) end
  )::text, 'UTF8')), 'hex')
  from public.email_campaigns c where c.id = p_campaign_id;
$$;

create or replace function public.upsert_email_campaign(p_organisation_id uuid, p_campaign_id uuid, p_campaign jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'campaigns.manage');
  v_keys text[];
  v_before public.email_campaigns%rowtype;
  v_id uuid;
  v_identity uuid;
  v_audience jsonb;
  v_step jsonb;
  v_n int := 0;
  v_vid uuid;
  v_hash_before text;
  v_hash_after text;
  v_change text;
begin
  if p_campaign is null or jsonb_typeof(p_campaign) <> 'object' then
    raise exception 'The campaign is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_campaign) k;
  if not (v_keys <@ array['name', 'description', 'sending_identity_id', 'audience', 'daily_send_limit', 'max_recipients',
                          'budget_micros', 'send_window_start', 'send_window_end', 'send_days', 'steps',
                          'test_mode', 'skip_public_holidays']) then
    raise exception 'The campaign has unknown fields.' using errcode = '22023';
  end if;
  if (p_campaign ? 'test_mode' and jsonb_typeof(p_campaign -> 'test_mode') <> 'boolean')
     or (p_campaign ? 'skip_public_holidays' and jsonb_typeof(p_campaign -> 'skip_public_holidays') <> 'boolean') then
    raise exception 'Test mode and public holidays are yes or no.' using errcode = '22023';
  end if;
  v_identity := private.try_uuid(p_campaign ->> 'sending_identity_id');
  if v_identity is not null and not exists (
    select 1 from public.sending_identities s where s.id = v_identity and s.organisation_id = p_organisation_id
      and s.status <> 'retired') then
    raise exception 'Choose a sending identity of this organisation.' using errcode = '22023';
  end if;
  v_audience := coalesce(p_campaign -> 'audience', '{}'::jsonb);
  if jsonb_typeof(v_audience) <> 'object'
     or exists (select 1 from jsonb_object_keys(v_audience) k where k not in ('states', 'industry_keys', 'min_score'))
     or jsonb_typeof(coalesce(v_audience -> 'states', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(v_audience -> 'industry_keys', '[]'::jsonb)) <> 'array'
     or exists (select 1 from jsonb_array_elements_text(coalesce(v_audience -> 'states', '[]'::jsonb)) x
                where not exists (select 1 from public.au_states s where s.code = x))
     or exists (select 1 from jsonb_array_elements_text(coalesce(v_audience -> 'industry_keys', '[]'::jsonb)) x
                where not exists (select 1 from public.industries i where i.key = x))
     or (v_audience ? 'min_score' and v_audience -> 'min_score' <> 'null'::jsonb
         and (jsonb_typeof(v_audience -> 'min_score') <> 'number' or (v_audience ->> 'min_score')::numeric not between 0 and 100)) then
    raise exception 'The audience is not valid (known states and industries, minimum score 0–100).' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_campaign -> 'steps', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_campaign -> 'steps', '[]'::jsonb)) > 5 then
    raise exception 'A sequence has at most 5 steps.' using errcode = '22023';
  end if;

  if p_campaign_id is not null then
    select * into v_before from public.email_campaigns c
    where c.id = p_campaign_id and c.organisation_id = p_organisation_id for update;
    if not found then
      raise exception 'Campaign not found.' using errcode = 'P0002';
    end if;
    if v_before.status in ('active', 'completed', 'cancelled') then
      raise exception 'Pause the campaign before changing it (finished campaigns cannot change).' using errcode = '23514';
    end if;
    v_hash_before := private.campaign_material_hash(p_campaign_id);
  end if;

  begin
    if p_campaign_id is null then
      insert into public.email_campaigns (
        organisation_id, name, description, sending_identity_id, audience, daily_send_limit, max_recipients,
        budget_micros, send_window_start, send_window_end, send_days, is_synthetic, created_by,
        test_mode, skip_public_holidays
      ) values (
        p_organisation_id, private.cfg_text(p_campaign, 'name', 'Name', 120, true),
        private.cfg_text(p_campaign, 'description', 'Description', 1000, false), v_identity, v_audience,
        coalesce((p_campaign ->> 'daily_send_limit')::int, 50), coalesce((p_campaign ->> 'max_recipients')::int, 100),
        coalesce((p_campaign ->> 'budget_micros')::bigint, 1000000),
        coalesce((p_campaign ->> 'send_window_start')::int, 9), coalesce((p_campaign ->> 'send_window_end')::int, 17),
        coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p_campaign -> 'send_days') x),
                 array[1, 2, 3, 4, 5]),
        coalesce((select s.is_synthetic from public.sending_identities s where s.id = v_identity), false), v_user,
        coalesce((p_campaign ->> 'test_mode')::boolean, true),
        coalesce((p_campaign ->> 'skip_public_holidays')::boolean, true)
      )
      returning id into v_id;
    else
      update public.email_campaigns set
        name = private.cfg_text(p_campaign, 'name', 'Name', 120, true),
        description = private.cfg_text(p_campaign, 'description', 'Description', 1000, false),
        sending_identity_id = v_identity, audience = v_audience,
        daily_send_limit = coalesce((p_campaign ->> 'daily_send_limit')::int, daily_send_limit),
        max_recipients = coalesce((p_campaign ->> 'max_recipients')::int, max_recipients),
        budget_micros = coalesce((p_campaign ->> 'budget_micros')::bigint, budget_micros),
        send_window_start = coalesce((p_campaign ->> 'send_window_start')::int, send_window_start),
        send_window_end = coalesce((p_campaign ->> 'send_window_end')::int, send_window_end),
        send_days = coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p_campaign -> 'send_days') x),
                             send_days),
        is_synthetic = coalesce((select s.is_synthetic from public.sending_identities s where s.id = v_identity), false),
        test_mode = coalesce((p_campaign ->> 'test_mode')::boolean, test_mode),
        skip_public_holidays = coalesce((p_campaign ->> 'skip_public_holidays')::boolean, skip_public_holidays)
      where id = p_campaign_id
      returning id into v_id;
    end if;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Check the limits: daily 1–5000, recipients 1–100000, budget, sending hours and days.' using errcode = '22023';
  end;

  if p_campaign ? 'steps' then
    delete from public.email_sequence_steps where campaign_id = v_id;
    for v_step in select e from jsonb_array_elements(p_campaign -> 'steps') e loop
      v_n := v_n + 1;
      v_vid := private.try_uuid(v_step ->> 'template_version_id');
      if v_vid is null or not exists (
        select 1 from public.email_template_versions v join public.email_templates t on t.id = v.template_id
        where v.id = v_vid and v.organisation_id = p_organisation_id and v.status = 'approved'
          and t.category = case when v_n = 1 then 'initial_outreach' else 'follow_up' end) then
        raise exception 'Step %: choose an approved % template version.', v_n,
          case when v_n = 1 then 'initial outreach' else 'follow-up' end using errcode = '22023';
      end if;
      begin
        insert into public.email_sequence_steps (organisation_id, campaign_id, step_number, template_version_id, delay_days)
        values (p_organisation_id, v_id, v_n, v_vid, case when v_n = 1 then 0 else (v_step ->> 'delay_days')::int end);
      exception when check_violation or invalid_text_representation or null_value_not_allowed or not_null_violation then
        raise exception 'Step %: follow-ups wait 1 to 60 business days after the previous step.', v_n using errcode = '22023';
      end;
    end loop;
  end if;

  -- A material change after submission or approval needs approval again.
  v_hash_after := private.campaign_material_hash(v_id);
  if p_campaign_id is not null and v_hash_after is distinct from v_hash_before then
    if v_before.status = 'pending_approval' then
      update public.email_campaigns set status = 'draft' where id = v_id;
    elsif v_before.status in ('approved', 'paused') then
      update public.email_campaigns set status = 'pending_approval', submitted_by = v_user, submitted_at = now(),
        approval_hash = null, status_note = 'Changed after approval; approve again.' where id = v_id;
    end if;
  end if;
  v_change := case when p_campaign_id is null then 'created' else 'updated' end;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'campaign.' || v_change, 'email_campaign', v_id::text, null,
    case when p_campaign_id is null then null else to_jsonb(v_before) end, p_campaign, null, 'outreach'
  );
  perform private.publish_event(
    p_organisation_id, 'campaign.changed', 'email_campaign', v_id,
    jsonb_build_object('change', v_change, 'status', (select c.status from public.email_campaigns c where c.id = v_id),
                       'reason', null),
    'campaign.changed:' || v_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'outreach', null, null, null, null, false
  );
  return v_id;
end;
$$;

create or replace function public.list_email_messages(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'all');
  v_campaign uuid := private.try_uuid(nullif(v_filters ->> 'campaign_id', ''));
  v_dir text := coalesce(nullif(v_filters ->> 'dir', ''), 'desc');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_ids uuid[];
  v_keys timestamptz[];
  v_rows jsonb;
  v_total int;
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  if v_status not in ('all', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'blocked', 'cancelled', 'failed')
     or v_dir not in ('asc', 'desc') then
    raise exception 'Unknown message filter.' using errcode = '22023';
  end if;
  if v_filters ? 'cursor' then
    begin
      v_cursor_at := (v_filters #>> '{cursor,created_at}')::timestamptz;
      v_cursor_id := private.try_uuid(v_filters #>> '{cursor,id}');
    exception when others then
      raise exception 'Unknown message filter.' using errcode = '22023';
    end;
  end if;

  execute format($q$
    select array_agg(x.id order by x.created_at %1$s, x.id %1$s), array_agg(x.created_at order by x.created_at %1$s, x.id %1$s)
    from (
      select m.id, m.created_at
      from public.email_messages m
      where m.organisation_id = $1
        and ($2 = 'all' or m.status = $2)
        and ($3::uuid is null or m.campaign_id = $3)
        and ($4::timestamptz is null or (m.created_at, m.id) %2$s ($4, $5::uuid))
      order by m.created_at %1$s, m.id %1$s
      limit $6
    ) x
  $q$, v_dir, case v_dir when 'asc' then '>' else '<' end)
  into v_ids, v_keys
  using p_organisation_id, v_status, v_campaign, v_cursor_at, v_cursor_id, v_limit + 1;

  select coalesce(jsonb_agg(r order by o), '[]'::jsonb) into v_rows
  from (
    select ids.o, jsonb_build_object(
      'id', m.id, 'kind', m.kind, 'status', m.status, 'campaign_id', m.campaign_id, 'campaign_name', c.name,
      'step_number', m.step_number, 'business_id', m.business_id, 'business_name', b.display_name,
      'conversation_id', m.conversation_id, 'to_address', m.to_address, 'subject', m.subject,
      'send_after', m.send_after, 'waiting_reason', m.waiting_reason, 'block_reason', m.block_reason,
      'block_detail', m.block_detail, 'sent_at', m.sent_at, 'delivered_at', m.delivered_at, 'bounce_type', m.bounce_type,
      'complained_at', m.complained_at, 'cancelled_reason', m.cancelled_reason, 'cost_micros', m.cost_micros,
      'is_synthetic', m.is_synthetic, 'created_at', m.created_at,
      'is_test', m.is_test or coalesce(cv.is_test, false), 'test_inbox_address', m.test_inbox_address,
      'open_count', m.open_count, 'first_opened_at', m.first_opened_at,
      'click_count', m.click_count, 'first_clicked_at', m.first_clicked_at
    ) as r
    from unnest(coalesce(v_ids[1:v_limit], '{}'::uuid[])) with ordinality as ids(id, o)
    join public.email_messages m on m.id = ids.id
    left join public.email_campaigns c on c.id = m.campaign_id
    left join public.businesses b on b.id = m.business_id
    left join public.conversations cv on cv.id = m.conversation_id
  ) page;

  select count(*) into v_total from (
    select 1 from public.email_messages m
    where m.organisation_id = p_organisation_id
      and (v_status = 'all' or m.status = v_status)
      and (v_campaign is null or m.campaign_id = v_campaign)
    limit 10001
  ) x;

  return jsonb_build_object(
    'rows', v_rows,
    'next_cursor', case when coalesce(cardinality(v_ids), 0) > v_limit then
                     jsonb_build_object('created_at', v_keys[v_limit], 'id', v_ids[v_limit]) end,
    'total', least(v_total, 10000),
    'total_capped', coalesce(v_total > 10000, false)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Grants
-- -----------------------------------------------------------------------------
revoke execute on function
  private.is_public_holiday(uuid, date, text),
  private.next_send_window_for(uuid, text, text, int, int, int[], timestamptz, boolean),
  private.add_business_days(uuid, text, text, timestamptz, int, boolean),
  private.test_contact_usable(uuid)
from public, anon, authenticated;

revoke execute on function
  public.set_test_inbox(uuid, text, boolean, text),
  public.set_identity_tracking(uuid, boolean, boolean, text),
  public.add_public_holiday(uuid, date, text, text),
  public.remove_public_holiday(uuid)
from public, anon;

grant execute on function
  public.set_test_inbox(uuid, text, boolean, text),
  public.set_identity_tracking(uuid, boolean, boolean, text),
  public.add_public_holiday(uuid, date, text, text),
  public.remove_public_holiday(uuid)
to authenticated;
