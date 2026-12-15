-- =============================================================================
-- Website email lookups (owner decision, 2026-12-15).
--
-- Staff can ask the system to read a business's own website (the domain on
-- record: robots.txt, the home page and up to three contact or about pages on
-- the same site) for the email addresses published there. The worker does the
-- reading (website.find_emails); the database decides whether it may.
--
--   * Off by default. Only an owner can turn lookups on (Admin -> Compliance,
--     set_website_lookup_policy), with a reason; every change is audited. The
--     owner chose not to require a legal-review reference (COMPLIANCE.md §2).
--     Turning lookups on allows reading business websites and nothing else:
--     email, provider calls and payments stay in simulation.
--   * Test (synthetic) businesses never cause a request: they get a simulated
--     result on a reserved .example address, whether lookups are on or off.
--   * Addresses found are stored as contacts with source 'website' and the page
--     they were found on. They carry no consent: like any other contact they
--     cannot be emailed until consent is recorded (express, or inferred from
--     conspicuous publication under the owner's policy and verified by a
--     second person). If the site says it does not want unsolicited commercial
--     email, the contact is marked and inferred consent from publication is
--     refused for it.
--   * One row per business in public.website_email_lookups keeps the latest
--     lookup's outcome for the UI.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Policy switch
-- -----------------------------------------------------------------------------
alter table public.outreach_policies
  add column allow_website_lookups boolean not null default false,
  add column website_lookups_changed_by uuid references public.profiles (id) on delete set null,
  add column website_lookups_changed_at timestamptz;

-- -----------------------------------------------------------------------------
-- 2. Contacts found on a business's website
-- -----------------------------------------------------------------------------
alter table public.business_contacts drop constraint business_contacts_source_check;
alter table public.business_contacts add constraint business_contacts_source_check
  check (source in ('provider', 'staff_entry', 'customer_supplied', 'inbound_email', 'website'));
-- The page the address was found on says it does not want unsolicited
-- commercial email: inferred consent from publication is never available.
alter table public.business_contacts add column no_marketing_notice boolean not null default false;

create table public.website_email_lookups (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  status text not null check (status in (
    'requested', 'found', 'none_found', 'robots_blocked', 'unreachable', 'redirected_elsewhere',
    'not_own_site', 'no_website', 'lookups_off'
  )),
  domain text check (domain is null or char_length(domain) <= 253),
  pages_checked int not null default 0 check (pages_checked between 0 and 20),
  emails_found int not null default 0 check (emails_found between 0 and 10),
  emails_added int not null default 0 check (emails_added between 0 and 10),
  no_marketing_notice boolean not null default false,
  detail text check (detail is null or char_length(detail) <= 300),
  is_simulated boolean not null default false,
  requested_by uuid references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now(),
  checked_at timestamptz,
  last_job_id uuid,
  updated_at timestamptz not null default now()
);

create index website_email_lookups_org_idx on public.website_email_lookups (organisation_id, status);

create trigger website_email_lookups_set_updated_at
  before update on public.website_email_lookups
  for each row execute function private.set_updated_at();

alter table public.website_email_lookups enable row level security;
create policy website_email_lookups_read on public.website_email_lookups
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('contacts.read')));
grant select on public.website_email_lookups to authenticated;
grant all on public.website_email_lookups to service_role;

-- -----------------------------------------------------------------------------
-- 3. Events and handler
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('business.email_lookup_requested', 1, 'business', 'Staff asked to look for email addresses on a business''s own website.', false),
  ('business.email_lookup_finished', 1, 'business', 'A website email lookup finished (found, none found, blocked or unreachable).', true),
  ('compliance.website_lookups_changed', 1, 'organisation', 'An owner turned website email lookups on or off.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('website.find_emails',
   'Reads a business''s own website (robots.txt permitting) for the email addresses it publishes.',
   'business', 'jobs_bulk', 3, 30, 900, 90, '{all_automation}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('business.email_lookup_requested', 'website.find_emails');

-- -----------------------------------------------------------------------------
-- 4. Eligibility and contact JSON (unchanged except for the notice)
-- -----------------------------------------------------------------------------
create or replace function private.marketing_eligibility(p_contact_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
  v_b public.businesses%rowtype;
  v_s public.suppression_entries%rowtype;
  v_m public.marketing_consents%rowtype;
  v_allow_publication boolean;
  v_basis text;
  r jsonb;
begin
  select * into v_c from public.business_contacts c where c.id = p_contact_id;
  if not found then
    return jsonb_build_object('status', 'ineligible', 'basis', null, 'consent_id', null,
                              'reasons', jsonb_build_array('Contact not found.'));
  end if;
  select * into v_b from public.businesses b where b.id = v_c.business_id;
  if v_c.kind <> 'email' then
    r := jsonb_build_array('Only email addresses can receive email.');
  elsif v_c.status <> 'active' then
    r := jsonb_build_array(format('The address is marked %s.', v_c.status));
  elsif v_b.status is distinct from 'active' then
    r := jsonb_build_array('The business is not active.');
  elsif v_c.is_harvested then
    r := jsonb_build_array('The address came from harvested data and can never be used.');
  end if;
  if r is not null then
    return jsonb_build_object('status', 'ineligible', 'basis', null, 'consent_id', null, 'reasons', r);
  end if;

  v_s := private.suppression_for(v_c.organisation_id, v_c.value);
  if v_s.id is not null then
    return jsonb_build_object('status', 'suppressed', 'basis', null, 'consent_id', null, 'suppression_id', v_s.id,
      'reasons', jsonb_build_array(format('Suppressed (%s, %s).', replace(v_s.reason, '_', ' '), v_s.kind)));
  end if;

  if v_c.source = 'provider' and not ('outreach' = any (v_c.permitted_uses)) then
    return jsonb_build_object('status', 'ineligible', 'basis', null, 'consent_id', null, 'reasons', jsonb_build_array(
      'The data provider''s licence does not permit using this contact for outreach.'));
  end if;

  v_m := private.current_marketing_consent(v_c.id);
  v_basis := v_m.basis;
  if v_m.id is null or v_basis = 'none' then
    return jsonb_build_object('status', 'ineligible', 'basis', v_basis, 'consent_id', v_m.id, 'reasons', jsonb_build_array(
      'No consent is recorded. A published or publicly available address is not consent.'));
  end if;

  if v_basis = 'express' then
    return jsonb_build_object('status', 'eligible', 'basis', v_basis, 'consent_id', v_m.id,
                              'reasons', jsonb_build_array('Express consent is recorded with evidence.'));
  end if;

  if v_basis = 'inferred_conspicuous_publication' then
    if v_c.no_marketing_notice then
      return jsonb_build_object('status', 'ineligible', 'basis', v_basis, 'consent_id', v_m.id, 'reasons', jsonb_build_array(
        'The website this address was found on says it does not want unsolicited commercial email, so consent cannot be inferred from its publication.'));
    end if;
    select p.allow_conspicuous_publication into v_allow_publication
    from public.outreach_policies p where p.organisation_id = v_c.organisation_id;
    if not coalesce(v_allow_publication, false) then
      return jsonb_build_object('status', 'ineligible', 'basis', v_basis, 'consent_id', v_m.id, 'reasons', jsonb_build_array(
        'Inferred consent from conspicuous publication is turned off until the owner approves a policy after legal review.'));
    end if;
  end if;

  if v_m.verified_at is null then
    return jsonb_build_object('status', 'needs_review', 'basis', v_basis, 'consent_id', v_m.id, 'reasons', jsonb_build_array(
      'Inferred consent needs verification by a second person before any message.'));
  end if;
  return jsonb_build_object('status', 'eligible', 'basis', v_basis, 'consent_id', v_m.id,
                            'reasons', jsonb_build_array('Inferred consent is recorded with evidence and verified.'));
end;
$$;

create or replace function private.contact_json(p_c public.business_contacts)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_c.id, 'business_id', p_c.business_id, 'kind', p_c.kind, 'value', p_c.value,
    'display_name', p_c.display_name, 'role_title', p_c.role_title, 'source', p_c.source,
    'source_detail', p_c.source_detail, 'provider_key', p_c.provider_key,
    'permitted_uses', to_jsonb(p_c.permitted_uses), 'is_harvested', p_c.is_harvested,
    'no_marketing_notice', p_c.no_marketing_notice, 'last_fetched_at', p_c.last_fetched_at, 'status', p_c.status,
    'status_reason', p_c.status_reason, 'is_synthetic', p_c.is_synthetic, 'created_at', p_c.created_at,
    'eligibility', private.marketing_eligibility(p_c.id),
    'consents', (select coalesce(jsonb_agg(jsonb_build_object(
                   'id', m.id, 'basis', m.basis, 'evidence', m.evidence, 'recorded_by', m.recorded_by,
                   'recorded_at', m.recorded_at, 'verified_by', m.verified_by, 'verified_at', m.verified_at,
                   'verification_note', m.verification_note, 'withdrawn_at', m.withdrawn_at,
                   'withdrawal_reason', m.withdrawal_reason
                 ) order by m.recorded_at desc, m.id desc), '[]'::jsonb)
                 from public.marketing_consents m where m.contact_id = p_c.id)
  );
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
                       'website_lookups_changed_at', null));
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Internals
-- -----------------------------------------------------------------------------
create function private.website_lookups_allowed(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.allow_website_lookups from public.outreach_policies p
                   where p.organisation_id = p_organisation_id), false);
$$;

-- Marks a lookup requested and publishes the request (one per business per minute).
create function private.request_website_lookup(p_b public.businesses, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_domain text := lower(btrim(p_b.website_domain));
begin
  insert into public.website_email_lookups (
    business_id, organisation_id, status, domain, requested_by, requested_at, is_simulated
  ) values (p_b.id, p_b.organisation_id, 'requested', v_domain, p_user, now(), p_b.is_synthetic)
  on conflict (business_id) do update set
    status = 'requested', domain = excluded.domain, requested_by = excluded.requested_by,
    requested_at = excluded.requested_at, detail = null, is_simulated = excluded.is_simulated;
  return private.publish_event(
    p_b.organisation_id, 'business.email_lookup_requested', 'business', p_b.id,
    jsonb_build_object('domain', v_domain),
    'business.email_lookup_requested:' || p_b.id::text || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    'user', p_user::text, 'contacts', null, null, null, null, p_b.is_synthetic
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.set_website_lookup_policy(p_organisation_id uuid, p_enabled boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'compliance.manage');
  v_reason text := nullif(btrim(p_reason), '');
  v_before boolean := private.website_lookups_allowed(p_organisation_id);
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can turn website lookups on or off.' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'Choose whether website lookups are on or off.' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 10 or char_length(v_reason) > 1000 then
    raise exception 'Give a reason of 10 to 1,000 characters.' using errcode = '22023';
  end if;
  insert into public.outreach_policies (organisation_id, allow_website_lookups, website_lookups_changed_by, website_lookups_changed_at)
  values (p_organisation_id, p_enabled, v_user, now())
  on conflict (organisation_id) do update set
    allow_website_lookups = excluded.allow_website_lookups,
    website_lookups_changed_by = excluded.website_lookups_changed_by,
    website_lookups_changed_at = excluded.website_lookups_changed_at;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'compliance.website_lookups_changed', 'organisation', p_organisation_id::text,
    v_reason, jsonb_build_object('allow_website_lookups', v_before),
    jsonb_build_object('allow_website_lookups', p_enabled), null, 'compliance'
  );
  perform private.publish_event(
    p_organisation_id, 'compliance.website_lookups_changed', 'organisation', p_organisation_id,
    jsonb_build_object('enabled', p_enabled),
    'compliance.website_lookups_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'compliance', null, null, null, null, false
  );
end;
$$;

create function public.request_email_lookup(p_business_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_event uuid;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'contacts.manage');
  if v_b.status <> 'active' then
    raise exception 'Emails can be looked up only for active businesses.' using errcode = '23514';
  end if;
  if nullif(btrim(coalesce(v_b.website_domain, '')), '') is null then
    raise exception 'This business has no website on record.' using errcode = '23514';
  end if;
  if not v_b.is_synthetic and not private.website_lookups_allowed(v_b.organisation_id) then
    raise exception 'Website lookups are off. An owner can turn them on under Admin, Compliance.' using errcode = '23514';
  end if;
  v_event := private.request_website_lookup(v_b, v_user);
  perform private.write_audit(
    v_b.organisation_id, 'user', v_user::text, 'business.email_lookup_requested', 'business', v_b.id::text, null, null,
    jsonb_build_object('domain', lower(btrim(v_b.website_domain)), 'event_id', v_event), null, 'contacts'
  );
  return v_event;
end;
$$;

-- Requests lookups for up to p_limit active businesses with a website, no
-- active email address, and no lookup in the last 30 days.
create function public.request_email_lookups(p_organisation_id uuid, p_limit int default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'contacts.manage');
  v_limit int := coalesce(p_limit, 100);
  v_allowed boolean := private.website_lookups_allowed(p_organisation_id);
  v_b public.businesses%rowtype;
  v_count int := 0;
  v_more boolean;
begin
  if v_limit < 1 or v_limit > 200 then
    raise exception 'Look up between 1 and 200 businesses at a time.' using errcode = '22023';
  end if;
  for v_b in
    select b.* from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active'
      and nullif(btrim(coalesce(b.website_domain, '')), '') is not null
      and (v_allowed or b.is_synthetic)
      and not exists (
        select 1 from public.business_contacts c
        where c.business_id = b.id and c.kind = 'email' and c.status = 'active'
      )
      and not exists (
        select 1 from public.website_email_lookups l
        where l.business_id = b.id
          and coalesce(l.checked_at, l.requested_at) > now() - interval '30 days'
          and l.status <> 'lookups_off'
      )
    order by b.created_at, b.id
    limit v_limit
  loop
    perform private.request_website_lookup(v_b, v_user);
    v_count := v_count + 1;
  end loop;
  if v_count = 0 and not v_allowed then
    raise exception 'Website lookups are off. An owner can turn them on under Admin, Compliance.' using errcode = '23514';
  end if;
  if v_count > 0 then
    perform private.write_audit(
      p_organisation_id, 'user', v_user::text, 'business.email_lookups_requested', 'organisation', p_organisation_id::text,
      null, null, jsonb_build_object('requested', v_count, 'limit', v_limit), null, 'contacts'
    );
  end if;
  select exists (
    select 1 from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active'
      and nullif(btrim(coalesce(b.website_domain, '')), '') is not null
      and (v_allowed or b.is_synthetic)
      and not exists (select 1 from public.business_contacts c
                      where c.business_id = b.id and c.kind = 'email' and c.status = 'active')
      and not exists (select 1 from public.website_email_lookups l where l.business_id = b.id
                      and coalesce(l.checked_at, l.requested_at) > now() - interval '30 days' and l.status <> 'lookups_off')
  ) into v_more;
  return jsonb_build_object('requested', v_count, 'more', v_more);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Worker RPCs
-- -----------------------------------------------------------------------------
create function public.email_lookup_begin(p_business_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_domain text;
  v_status text;
begin
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_active');
  end if;
  v_domain := lower(nullif(btrim(coalesce(v_b.website_domain, '')), ''));
  if v_domain is null then
    v_status := 'no_website';
  elsif not v_b.is_synthetic and not private.website_lookups_allowed(v_b.organisation_id) then
    -- Turned off after the request: never read the site.
    v_status := 'lookups_off';
  end if;
  if v_status is not null then
    insert into public.website_email_lookups (business_id, organisation_id, status, domain, checked_at, last_job_id, is_simulated)
    values (v_b.id, v_b.organisation_id, v_status, v_domain, now(), p_job_id, v_b.is_synthetic)
    on conflict (business_id) do update set
      status = excluded.status, domain = excluded.domain, checked_at = excluded.checked_at,
      last_job_id = excluded.last_job_id, pages_checked = 0, emails_found = 0, emails_added = 0,
      no_marketing_notice = false, detail = null;
    return jsonb_build_object('action', 'stop', 'reason', v_status);
  end if;
  return jsonb_build_object(
    'action', case when v_b.is_synthetic then 'simulate' else 'fetch' end,
    'business_id', v_b.id, 'domain', v_domain
  );
end;
$$;

create function public.email_lookup_record(
  p_business_id uuid,
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_pages int,
  p_items jsonb,
  p_no_marketing_notice boolean,
  p_detail text,
  p_is_simulated boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_prev public.website_email_lookups%rowtype;
  v_item jsonb;
  v_value text;
  v_url text;
  v_id uuid;
  v_inserted boolean;
  v_found int := 0;
  v_added int := 0;
  v_notice boolean := coalesce(p_no_marketing_notice, false);
  v_synthetic boolean;
begin
  if p_outcome not in ('found', 'none_found', 'robots_blocked', 'unreachable', 'redirected_elsewhere', 'not_own_site') then
    raise exception 'Unknown lookup outcome.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 10 then
    raise exception 'Addresses must be an array of at most 10 items.' using errcode = '22023';
  end if;
  if p_pages is null or p_pages < 0 or p_pages > 20 then
    raise exception 'Pages checked must be between 0 and 20.' using errcode = '22023';
  end if;
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  select * into v_prev from public.website_email_lookups l where l.business_id = v_b.id;
  if v_prev.last_job_id = p_job_id and v_prev.status <> 'requested' then
    return jsonb_build_object('duplicate', true, 'outcome', v_prev.status, 'added', v_prev.emails_added);
  end if;
  v_synthetic := v_b.is_synthetic or coalesce(p_is_simulated, false);

  if v_b.status = 'active' and p_outcome = 'found' then
    for v_item in select e from jsonb_array_elements(p_items) e loop
      continue when jsonb_typeof(v_item) <> 'object';
      v_value := private.normalise_email(v_item ->> 'email');
      continue when v_value is null;
      -- Simulated results use reserved example domains only.
      continue when v_synthetic and private.email_domain(v_value) !~ '(^|\.)(example|test|invalid)$'
                                and private.email_domain(v_value) !~ '^example\.(com|net|org)$';
      v_url := left(nullif(btrim(coalesce(v_item ->> 'url', '')), ''), 500);
      v_found := v_found + 1;
      insert into public.business_contacts (
        organisation_id, business_id, kind, value, source, source_detail, no_marketing_notice, last_fetched_at, is_synthetic
      ) values (
        v_b.organisation_id, v_b.id, 'email', v_value, 'website',
        coalesce(v_url, 'Published on ' || coalesce(v_b.website_domain, 'the business''s website')),
        v_notice, now(), v_synthetic
      )
      -- Already on record: keep its source and consent, refresh when it was last seen.
      on conflict (business_id, kind, value) do update set
        last_fetched_at = now(),
        no_marketing_notice = case when public.business_contacts.source = 'website'
                                   then public.business_contacts.no_marketing_notice or excluded.no_marketing_notice
                                   else public.business_contacts.no_marketing_notice end
      returning id, (xmax = 0) into v_id, v_inserted;
      if v_inserted then
        v_added := v_added + 1;
        perform private.publish_event(
          v_b.organisation_id, 'contact.created', 'business_contact', v_id,
          jsonb_build_object('business_id', v_b.id, 'kind', 'email', 'source', 'website'),
          'contact.created:' || v_id::text, 'automation', v_job.locked_by, 'worker',
          v_job.correlation_id, v_job.event_id, null, null, v_synthetic
        );
      end if;
    end loop;
  end if;

  insert into public.website_email_lookups (
    business_id, organisation_id, status, domain, pages_checked, emails_found, emails_added, no_marketing_notice,
    detail, is_simulated, checked_at, last_job_id
  ) values (
    v_b.id, v_b.organisation_id, case when p_outcome = 'found' and v_found = 0 then 'none_found' else p_outcome end,
    lower(v_b.website_domain), p_pages, v_found, v_added, v_notice, left(nullif(btrim(p_detail), ''), 300),
    v_synthetic, now(), p_job_id
  )
  on conflict (business_id) do update set
    status = excluded.status, domain = excluded.domain, pages_checked = excluded.pages_checked,
    emails_found = excluded.emails_found, emails_added = excluded.emails_added,
    no_marketing_notice = excluded.no_marketing_notice, detail = excluded.detail,
    is_simulated = excluded.is_simulated, checked_at = excluded.checked_at, last_job_id = excluded.last_job_id;

  perform private.publish_event(
    v_b.organisation_id, 'business.email_lookup_finished', 'business', v_b.id,
    jsonb_build_object('outcome', case when p_outcome = 'found' and v_found = 0 then 'none_found' else p_outcome end,
                       'pages', p_pages, 'found', v_found, 'added', v_added, 'simulated', v_synthetic),
    'business.email_lookup_finished:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
    v_job.correlation_id, v_job.event_id, null, null, v_synthetic
  );
  return jsonb_build_object('duplicate', false, 'outcome', p_outcome, 'found', v_found, 'added', v_added);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Grants
-- -----------------------------------------------------------------------------
revoke execute on function
  private.website_lookups_allowed(uuid),
  private.request_website_lookup(public.businesses, uuid)
from public, anon, authenticated;

revoke execute on function
  public.set_website_lookup_policy(uuid, boolean, text),
  public.request_email_lookup(uuid),
  public.request_email_lookups(uuid, int),
  public.email_lookup_begin(uuid, uuid, uuid),
  public.email_lookup_record(uuid, uuid, uuid, text, int, jsonb, boolean, text, boolean)
from public, anon;

grant execute on function
  public.set_website_lookup_policy(uuid, boolean, text),
  public.request_email_lookup(uuid),
  public.request_email_lookups(uuid, int)
to authenticated;

grant execute on function
  public.email_lookup_begin(uuid, uuid, uuid),
  public.email_lookup_record(uuid, uuid, uuid, text, int, jsonb, boolean, text, boolean)
to service_role;
