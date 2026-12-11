-- =============================================================================
-- Phase 4 (1 of 3): contacts, marketing consent, eligibility and suppression
-- (specification §10, §37; COMPLIANCE.md §2, §3; EMAIL_ENGINE.md §3, §4.5).
--
--   Contacts come from staff entry or a licensed provider fetch
--   (contacts.fetch -> get_business_contacts, intended use 'display').
--   A published contact is never consent: provider contacts start with no
--   consent and need the licence to permit 'outreach' as well.
--
--   private.marketing_eligibility(contact) is the single, fail-closed
--   decision used by the send gate (migration 3 of 3) and the UI:
--     inactive / not email / harvested          -> ineligible
--     suppressed (address or domain)            -> suppressed
--     provider contact without 'outreach' use   -> ineligible
--     no current consent or basis 'none'        -> ineligible
--     express (with evidence)                   -> eligible
--     inferred existing relationship            -> eligible once verified by a second person
--     inferred conspicuous publication          -> ineligible unless the owner enabled the
--                                                  policy (legal review) and a second person verified
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('contacts.read', 'outreach', 'View business contacts, their source, consent evidence, eligibility and suppressions.', false),
  ('contacts.manage', 'outreach', 'Add and correct contacts, fetch published contacts, record consent evidence and add suppressions.', false),
  ('compliance.manage', 'outreach', 'Verify inferred consent, remove suppressions and change the outreach consent policy.', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin') and p.key in ('contacts.read', 'contacts.manage', 'compliance.manage');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'contacts.read'), ('operations', 'contacts.manage'),
  ('sales', 'contacts.read'), ('sales', 'contacts.manage'),
  ('finance', 'contacts.read');

-- -----------------------------------------------------------------------------
-- 2. Contacts
-- -----------------------------------------------------------------------------
create function private.normalise_email(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_email is null then null
    when lower(btrim(p_email)) ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
         and char_length(btrim(p_email)) <= 254
      then lower(btrim(p_email))
  end;
$$;

create function private.email_domain(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(split_part(lower(p_email), '@', 2), '');
$$;

create table public.business_contacts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  kind text not null check (kind in ('email', 'phone')),
  -- Normalised: lower-case email address, or E.164 phone number.
  value text not null check (char_length(value) between 3 and 254),
  display_name text check (display_name is null or char_length(display_name) between 1 and 200),
  role_title text check (role_title is null or char_length(role_title) between 1 and 120),
  -- Where the address came from (APP 7: the source can be disclosed on request).
  source text not null check (source in ('provider', 'staff_entry', 'customer_supplied', 'inbound_email')),
  source_detail text check (source_detail is null or char_length(source_detail) <= 500),
  provider_key text,
  provider_config_id uuid references public.provider_configs (id) on delete set null,
  -- Licence scope of provider-sourced contacts; outreach needs 'outreach'.
  permitted_uses text[] not null default '{}'::text[],
  -- Harvested addresses are never eligible (Spam Act s 20-22).
  is_harvested boolean not null default false,
  status text not null default 'active' check (status in ('active', 'invalid', 'removed')),
  status_reason text check (status_reason is null or char_length(status_reason) <= 300),
  last_fetched_at timestamptz,
  is_synthetic boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, kind, value),
  check (kind <> 'email' or value = private.normalise_email(value)),
  check (kind <> 'phone' or value ~ '^\+61[0-9]{9}$'),
  check ((source = 'provider') = (provider_key is not null))
);

create index business_contacts_org_idx on public.business_contacts (organisation_id, created_at desc, id desc);
create index business_contacts_value_idx on public.business_contacts (organisation_id, kind, value);

create trigger business_contacts_set_updated_at
  before update on public.business_contacts
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Consent records (append-only apart from verification and withdrawal)
-- -----------------------------------------------------------------------------
create table public.marketing_consents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  contact_id uuid not null references public.business_contacts (id) on delete cascade,
  basis text not null check (basis in (
    'express', 'inferred_existing_relationship', 'inferred_conspicuous_publication', 'none'
  )),
  -- {kind, reference, url, captured_at, note, no_opt_out_statement, relevant_to_role}
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object' and pg_column_size(evidence) <= 8192),
  recorded_by uuid references public.profiles (id) on delete set null,
  recorded_at timestamptz not null default now(),
  verified_by uuid references public.profiles (id) on delete set null,
  verified_at timestamptz,
  verification_note text check (verification_note is null or char_length(verification_note) <= 500),
  withdrawn_at timestamptz,
  withdrawn_by uuid references public.profiles (id) on delete set null,
  withdrawal_reason text check (withdrawal_reason is null or char_length(withdrawal_reason) <= 500),
  is_synthetic boolean not null default false,
  check ((verified_by is null) = (verified_at is null)),
  check ((withdrawn_at is null) = (withdrawal_reason is null))
);

create index marketing_consents_contact_idx on public.marketing_consents (contact_id, recorded_at desc);

-- Consent records keep what was recorded. Only verification and withdrawal
-- change, once each; a merge may move a record to the kept record's
-- identical address.
create function private.protect_marketing_consent()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable text[] := array[
    'verified_by', 'verified_at', 'verification_note', 'withdrawn_at', 'withdrawn_by', 'withdrawal_reason'
  ];
begin
  if new.contact_id is distinct from old.contact_id and new.organisation_id = old.organisation_id
     and exists (select 1 from public.business_contacts c where c.id = new.contact_id
                 and c.organisation_id = old.organisation_id
                 and c.value = (select c2.value from public.business_contacts c2 where c2.id = old.contact_id)) then
    v_mutable := v_mutable || 'contact_id';
  end if;
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'Consent records are kept as recorded; withdraw it and record a new one instead.' using errcode = '42501';
  end if;
  if old.verified_at is not null and new.verified_at is distinct from old.verified_at then
    raise exception 'A consent record is verified only once.' using errcode = '42501';
  end if;
  if old.withdrawn_at is not null and new.withdrawn_at is distinct from old.withdrawn_at then
    raise exception 'A withdrawn consent record cannot change.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger marketing_consents_protect
  before update on public.marketing_consents
  for each row execute function private.protect_marketing_consent();

-- -----------------------------------------------------------------------------
-- 4. Suppression and the organisation's outreach policy
-- -----------------------------------------------------------------------------
create table public.suppression_entries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  kind text not null check (kind in ('address', 'domain')),
  value text not null check (char_length(value) between 3 and 254),
  reason text not null check (reason in (
    'unsubscribe', 'hard_bounce', 'complaint', 'declined', 'soft_bounce_limit', 'staff', 'legal_request'
  )),
  contact_id uuid references public.business_contacts (id) on delete set null,
  -- The outbound or inbound message that caused it (set by the email engine).
  source_message_id uuid,
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references public.profiles (id) on delete set null,
  removal_reason text check (removal_reason is null or char_length(removal_reason) <= 500),
  removal_consent_id uuid references public.marketing_consents (id) on delete set null,
  is_synthetic boolean not null default false,
  check (kind <> 'address' or value = private.normalise_email(value)),
  check (kind <> 'domain' or value ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'),
  check ((removed_at is null) = (removal_reason is null))
);

create unique index suppression_entries_active_idx on public.suppression_entries (organisation_id, kind, value)
  where removed_at is null;
create index suppression_entries_org_idx on public.suppression_entries (organisation_id, created_at desc, id desc);

-- Only removal fields change, once.
create function private.protect_suppression_entry()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable text[] := array['removed_at', 'removed_by', 'removal_reason', 'removal_consent_id', 'contact_id'];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'Suppression entries are kept as recorded.' using errcode = '42501';
  end if;
  if old.removed_at is not null and new.removed_at is distinct from old.removed_at then
    raise exception 'A removed suppression cannot change; add a new one instead.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger suppression_entries_protect
  before update on public.suppression_entries
  for each row execute function private.protect_suppression_entry();

create table public.outreach_policies (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  -- Spam Act inferred consent from conspicuous publication. Off until an
  -- organisation policy has been approved after legal review (COMPLIANCE.md §2).
  allow_conspicuous_publication boolean not null default false,
  legal_review_reference text check (legal_review_reference is null or char_length(legal_review_reference) between 5 and 300),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now(),
  check (not allow_conspicuous_publication or legal_review_reference is not null)
);

-- -----------------------------------------------------------------------------
-- 5. Eligibility (the one decision every commercial send uses)
-- -----------------------------------------------------------------------------
create function private.suppression_for(p_organisation_id uuid, p_email text)
returns public.suppression_entries
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.suppression_entries s
  where s.organisation_id = p_organisation_id and s.removed_at is null
    and ((s.kind = 'address' and s.value = private.normalise_email(p_email))
         or (s.kind = 'domain' and s.value = private.email_domain(p_email)))
  order by s.kind, s.created_at
  limit 1;
$$;

create function private.current_marketing_consent(p_contact_id uuid)
returns public.marketing_consents
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.marketing_consents m
  where m.contact_id = p_contact_id and m.withdrawn_at is null
  order by m.recorded_at desc, m.id desc
  limit 1;
$$;

create function private.marketing_eligibility(p_contact_id uuid)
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

-- -----------------------------------------------------------------------------
-- 6. Events and handler
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('contact.created', 1, 'business_contact', 'A contact was added to a business, by staff or from a provider.', true),
  ('contact.changed', 1, 'business_contact', 'A contact was corrected, or consent evidence was recorded, verified or withdrawn.', true),
  ('contact.suppressed', 1, 'suppression_entry', 'An address or domain was added to, or removed from, the suppression list.', true),
  ('contact.unsubscribed', 1, 'business_contact', 'A recipient unsubscribed (link, one-click or reply).', true),
  ('business.contacts_requested', 1, 'business', 'Staff asked to fetch a business''s published contacts from a provider.', false),
  ('business.contacts_fetched', 1, 'business', 'Published contacts were fetched from a provider (or were still fresh).', true),
  ('compliance.policy_changed', 1, 'organisation', 'The outreach consent policy changed.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('contacts.fetch',
   'Fetches a business''s published contact points from a data provider unless they are still fresh.',
   'business', 'jobs_default', 5, 15, 900, 90, '{all_automation,provider_calls}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('business.contacts_requested', 'contacts.fetch');

-- -----------------------------------------------------------------------------
-- 7. Internals
-- -----------------------------------------------------------------------------
create function private.contact_json(p_c public.business_contacts)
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
    'permitted_uses', to_jsonb(p_c.permitted_uses), 'is_harvested', p_c.is_harvested, 'status', p_c.status,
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

-- Adds a suppression (idempotent while one is active). Returns the active entry's id.
create function private.add_suppression(
  p_organisation_id uuid, p_kind text, p_value text, p_reason text, p_contact_id uuid,
  p_source_message_id uuid, p_note text, p_actor uuid, p_is_synthetic boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := case when p_kind = 'address' then private.normalise_email(p_value) else lower(btrim(p_value)) end;
  v_id uuid;
begin
  if v_value is null then
    raise exception 'Enter a valid email address or domain.' using errcode = '22023';
  end if;
  select s.id into v_id from public.suppression_entries s
  where s.organisation_id = p_organisation_id and s.kind = p_kind and s.value = v_value and s.removed_at is null;
  if v_id is not null then
    return v_id;
  end if;
  insert into public.suppression_entries (
    organisation_id, kind, value, reason, contact_id, source_message_id, note, created_by, is_synthetic
  ) values (
    p_organisation_id, p_kind, v_value, p_reason, p_contact_id, p_source_message_id, p_note, p_actor,
    coalesce(p_is_synthetic, false)
  )
  returning id into v_id;
  perform private.write_audit(
    p_organisation_id, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'contact.suppressed', 'suppression_entry', v_id::text, p_note, null,
    jsonb_build_object('kind', p_kind, 'reason', p_reason, 'contact_id', p_contact_id), null, 'compliance'
  );
  perform private.publish_event(
    p_organisation_id, 'contact.suppressed', 'suppression_entry', v_id,
    jsonb_build_object('kind', p_kind, 'reason', p_reason, 'contact_id', p_contact_id, 'action', 'added'),
    'contact.suppressed:' || v_id::text, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'compliance', null, null, null, null, coalesce(p_is_synthetic, false)
  );
  return v_id;
end;
$$;

-- Validates consent evidence for a basis; raises 22023 with a message for staff.
create function private.validate_consent_evidence(p_basis text, p_evidence jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_kind text;
  v_ref text;
  v_url text;
  v_note text;
  v_captured timestamptz;
  v_allowed text[] := array['kind', 'reference', 'url', 'captured_at', 'note', 'no_opt_out_statement', 'relevant_to_role'];
  v_keys text[];
begin
  if p_basis is null or p_basis not in ('express', 'inferred_existing_relationship', 'inferred_conspicuous_publication', 'none') then
    raise exception 'Choose a consent basis.' using errcode = '22023';
  end if;
  if p_evidence is null or jsonb_typeof(p_evidence) <> 'object' then
    raise exception 'Consent evidence is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_evidence) k;
  if not (v_keys <@ v_allowed) then
    raise exception 'Consent evidence has unknown fields.' using errcode = '22023';
  end if;
  v_kind := private.cfg_text(p_evidence, 'kind', 'Evidence kind', 40, p_basis <> 'none');
  v_ref := private.cfg_text(p_evidence, 'reference', 'Evidence reference', 300, p_basis <> 'none');
  v_url := private.cfg_text(p_evidence, 'url', 'Evidence address', 2000, p_basis = 'inferred_conspicuous_publication');
  v_note := private.cfg_text(p_evidence, 'note', 'Note', 1000, false);
  if p_evidence ? 'captured_at' then
    begin
      v_captured := (p_evidence ->> 'captured_at')::timestamptz;
    exception when others then
      raise exception 'The evidence date is not valid.' using errcode = '22023';
    end;
    if v_captured > now() + interval '5 minutes' then
      raise exception 'The evidence date cannot be in the future.' using errcode = '22023';
    end if;
  elsif p_basis <> 'none' then
    raise exception 'Record when the evidence was captured.' using errcode = '22023';
  end if;

  if p_basis = 'express' and v_kind not in ('form_submission', 'email', 'written', 'recorded_call', 'agreement') then
    raise exception 'Express consent needs evidence of a form submission, email, written statement, recorded call or agreement.'
      using errcode = '22023';
  elsif p_basis = 'inferred_existing_relationship' and v_kind <> 'existing_relationship' then
    raise exception 'Inferred consent from an existing relationship needs evidence of that relationship.' using errcode = '22023';
  elsif p_basis = 'inferred_conspicuous_publication' then
    if v_kind <> 'publication' or v_url !~ '^https?://' then
      raise exception 'Conspicuous publication needs the address where it is published.' using errcode = '22023';
    end if;
    if (p_evidence -> 'no_opt_out_statement') is distinct from 'true'::jsonb
       or (p_evidence -> 'relevant_to_role') is distinct from 'true'::jsonb then
      raise exception 'Confirm there is no statement refusing commercial messages and that the message relates to the holder''s role.'
        using errcode = '22023';
    end if;
  end if;
  return p_evidence;
end;
$$;

-- Merges move contacts (and their consent) to the kept record.
create function private.on_business_status_contacts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
  v_existing uuid;
begin
  if new.status <> 'merged' or new.merged_into_id is null then
    return null;
  end if;
  for v_c in select * from public.business_contacts c where c.business_id = new.id loop
    select c.id into v_existing from public.business_contacts c
    where c.business_id = new.merged_into_id and c.kind = v_c.kind and c.value = v_c.value;
    if v_existing is null then
      update public.business_contacts set business_id = new.merged_into_id where id = v_c.id;
    else
      update public.marketing_consents set contact_id = v_existing where contact_id = v_c.id;
      update public.suppression_entries set contact_id = v_existing where contact_id = v_c.id;
      delete from public.business_contacts where id = v_c.id;
    end if;
  end loop;
  return null;
end;
$$;

create trigger businesses_contacts_status
  after update of status on public.businesses
  for each row when (old.status is distinct from new.status)
  execute function private.on_business_status_contacts();

-- -----------------------------------------------------------------------------
-- 8. Staff RPCs
-- -----------------------------------------------------------------------------
create function public.add_business_contact(p_business_id uuid, p_contact jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_kind text;
  v_value text;
  v_source text;
  v_id uuid;
  v_keys text[];
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'contacts.manage');
  if v_b.status <> 'active' then
    raise exception 'Contacts can be added only to active businesses.' using errcode = '23514';
  end if;
  if p_contact is null or jsonb_typeof(p_contact) <> 'object' then
    raise exception 'The contact is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_contact) k;
  if not (v_keys <@ array['kind', 'value', 'display_name', 'role_title', 'source', 'source_detail']) then
    raise exception 'The contact has unknown fields.' using errcode = '22023';
  end if;
  v_kind := private.cfg_text(p_contact, 'kind', 'Kind', 10, true);
  v_source := coalesce(private.cfg_text(p_contact, 'source', 'Source', 40, false), 'staff_entry');
  if v_kind not in ('email', 'phone') then
    raise exception 'A contact is an email address or a phone number.' using errcode = '22023';
  end if;
  if v_source not in ('staff_entry', 'customer_supplied') then
    raise exception 'Staff can add contacts they entered or the customer supplied.' using errcode = '22023';
  end if;
  v_value := case v_kind when 'email' then private.normalise_email(p_contact ->> 'value')
                         else private.normalise_phone_au(p_contact ->> 'value') end;
  if v_value is null then
    raise exception 'Enter a valid %.', case v_kind when 'email' then 'email address' else 'Australian phone number' end
      using errcode = '22023';
  end if;
  begin
    insert into public.business_contacts (
      organisation_id, business_id, kind, value, display_name, role_title, source, source_detail, created_by,
      is_synthetic
    ) values (
      v_b.organisation_id, v_b.id, v_kind, v_value,
      private.cfg_text(p_contact, 'display_name', 'Name', 200, false),
      private.cfg_text(p_contact, 'role_title', 'Role', 120, false),
      v_source,
      private.cfg_text(p_contact, 'source_detail', 'Where it came from', 500, true),
      v_user, v_b.is_synthetic
    )
    returning id into v_id;
  exception when unique_violation then
    raise exception 'This business already has that contact.' using errcode = '23505';
  end;
  perform private.write_audit(
    v_b.organisation_id, 'user', v_user::text, 'contact.created', 'business_contact', v_id::text, null, null,
    jsonb_build_object('business_id', v_b.id, 'kind', v_kind, 'source', v_source), null, 'contacts'
  );
  perform private.publish_event(
    v_b.organisation_id, 'contact.created', 'business_contact', v_id,
    jsonb_build_object('business_id', v_b.id, 'kind', v_kind, 'source', v_source),
    'contact.created:' || v_id::text, 'user', v_user::text, 'contacts', null, null, null, null, v_b.is_synthetic
  );
  return v_id;
end;
$$;

create function public.update_business_contact(p_contact_id uuid, p_changes jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
  v_user uuid;
  v_keys text[];
  v_status text;
  v_reason text;
  v_harvested boolean;
begin
  select * into v_c from public.business_contacts c where c.id = p_contact_id for update;
  if not found then
    raise exception 'Contact not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'contacts.manage');
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Nothing to change.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_changes) k;
  if cardinality(v_keys) = 0 or not (v_keys <@ array['display_name', 'role_title', 'status', 'status_reason', 'is_harvested']) then
    raise exception 'Only the name, role, status and harvested flag can be changed.' using errcode = '22023';
  end if;
  v_status := coalesce(p_changes ->> 'status', v_c.status);
  if v_status not in ('active', 'invalid', 'removed') then
    raise exception 'Unknown contact status.' using errcode = '22023';
  end if;
  v_reason := nullif(btrim(p_changes ->> 'status_reason'), '');
  if v_status <> v_c.status and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'Give a reason of at least 5 characters for the status change.' using errcode = '22023';
  end if;
  v_harvested := coalesce((p_changes ->> 'is_harvested')::boolean, v_c.is_harvested);
  -- Marking an address harvested can only make it safer; clearing the flag is a compliance decision.
  if v_c.is_harvested and not v_harvested then
    perform private.require_permission(v_c.organisation_id, 'compliance.manage');
  end if;
  update public.business_contacts set
    display_name = case when p_changes ? 'display_name' then private.cfg_text(p_changes, 'display_name', 'Name', 200, false) else display_name end,
    role_title = case when p_changes ? 'role_title' then private.cfg_text(p_changes, 'role_title', 'Role', 120, false) else role_title end,
    status = v_status,
    status_reason = case when v_status <> v_c.status then v_reason else status_reason end,
    is_harvested = v_harvested
  where id = v_c.id;
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'contact.updated', 'business_contact', v_c.id::text, v_reason,
    jsonb_build_object('status', v_c.status, 'is_harvested', v_c.is_harvested, 'display_name', v_c.display_name,
                       'role_title', v_c.role_title),
    p_changes, null, 'contacts'
  );
  perform private.publish_event(
    v_c.organisation_id, 'contact.changed', 'business_contact', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'change', 'updated',
                       'eligibility', private.marketing_eligibility(v_c.id) ->> 'status'),
    'contact.changed:' || v_c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'contacts', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

create function public.record_marketing_consent(p_contact_id uuid, p_basis text, p_evidence jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.business_contacts%rowtype;
  v_user uuid;
  v_id uuid;
begin
  select * into v_c from public.business_contacts c where c.id = p_contact_id for update;
  if not found then
    raise exception 'Contact not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'contacts.manage');
  if v_c.kind <> 'email' then
    raise exception 'Marketing consent is recorded for email addresses.' using errcode = '22023';
  end if;
  perform private.validate_consent_evidence(p_basis, p_evidence);
  insert into public.marketing_consents (organisation_id, contact_id, basis, evidence, recorded_by, is_synthetic)
  values (v_c.organisation_id, v_c.id, p_basis, p_evidence, v_user, v_c.is_synthetic)
  returning id into v_id;
  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'contact.consent_recorded', 'business_contact', v_c.id::text, null, null,
    jsonb_build_object('consent_id', v_id, 'basis', p_basis, 'evidence', p_evidence), null, 'contacts'
  );
  perform private.publish_event(
    v_c.organisation_id, 'contact.changed', 'business_contact', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'change', 'consent_recorded',
                       'eligibility', private.marketing_eligibility(v_c.id) ->> 'status'),
    'contact.changed:consent:' || v_id::text, 'user', v_user::text, 'contacts', null, null, null, null, v_c.is_synthetic
  );
  return v_id;
end;
$$;

-- Inferred consent is verified by someone other than the person who recorded it.
create function public.verify_marketing_consent(p_consent_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.marketing_consents%rowtype;
  v_c public.business_contacts%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(p_note), '');
begin
  select * into v_m from public.marketing_consents m where m.id = p_consent_id for update;
  if not found then
    raise exception 'Consent record not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_m.organisation_id, 'compliance.manage');
  if v_m.basis not in ('inferred_existing_relationship', 'inferred_conspicuous_publication') then
    raise exception 'Only inferred consent needs verification.' using errcode = '23514';
  end if;
  if v_m.withdrawn_at is not null then
    raise exception 'This consent record was withdrawn.' using errcode = '23514';
  end if;
  if v_m.verified_at is not null then
    raise exception 'This consent record is already verified.' using errcode = '23514';
  end if;
  if v_m.recorded_by is not distinct from v_user then
    raise exception 'Someone other than the person who recorded the evidence must verify it.' using errcode = '23514';
  end if;
  if v_note is null or char_length(v_note) < 10 then
    raise exception 'Describe what you checked in at least 10 characters.' using errcode = '22023';
  end if;
  update public.marketing_consents set verified_by = v_user, verified_at = now(), verification_note = left(v_note, 500)
  where id = v_m.id;
  select * into v_c from public.business_contacts c where c.id = v_m.contact_id;
  perform private.write_audit(
    v_m.organisation_id, 'user', v_user::text, 'contact.consent_verified', 'business_contact', v_c.id::text, v_note,
    null, jsonb_build_object('consent_id', v_m.id, 'basis', v_m.basis), null, 'compliance'
  );
  perform private.publish_event(
    v_m.organisation_id, 'contact.changed', 'business_contact', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'change', 'consent_verified',
                       'eligibility', private.marketing_eligibility(v_c.id) ->> 'status'),
    'contact.changed:verified:' || v_m.id::text, 'user', v_user::text, 'compliance', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

create function public.withdraw_marketing_consent(p_consent_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.marketing_consents%rowtype;
  v_c public.business_contacts%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_m from public.marketing_consents m where m.id = p_consent_id for update;
  if not found then
    raise exception 'Consent record not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_m.organisation_id, 'contacts.manage');
  if v_m.withdrawn_at is not null then
    raise exception 'This consent record was already withdrawn.' using errcode = '23514';
  end if;
  if v_reason is null or char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  update public.marketing_consents set withdrawn_at = now(), withdrawn_by = v_user, withdrawal_reason = left(v_reason, 500)
  where id = v_m.id;
  select * into v_c from public.business_contacts c where c.id = v_m.contact_id;
  perform private.write_audit(
    v_m.organisation_id, 'user', v_user::text, 'contact.consent_withdrawn', 'business_contact', v_c.id::text, v_reason,
    jsonb_build_object('consent_id', v_m.id, 'basis', v_m.basis), null, null, 'contacts'
  );
  perform private.publish_event(
    v_m.organisation_id, 'contact.changed', 'business_contact', v_c.id,
    jsonb_build_object('business_id', v_c.business_id, 'change', 'consent_withdrawn',
                       'eligibility', private.marketing_eligibility(v_c.id) ->> 'status'),
    'contact.changed:withdrawn:' || v_m.id::text, 'user', v_user::text, 'contacts', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

-- Anyone who manages contacts can suppress (the safe direction).
create function public.add_suppression_entry(p_organisation_id uuid, p_kind text, p_value text, p_reason text, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'contacts.manage');
  v_note text := nullif(btrim(p_note), '');
begin
  if p_kind is null or p_kind not in ('address', 'domain') then
    raise exception 'Suppress an address or a whole domain.' using errcode = '22023';
  end if;
  if p_reason is null or p_reason not in ('declined', 'staff', 'legal_request') then
    raise exception 'Choose why the address is suppressed.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note must be 500 characters or fewer.' using errcode = '22023';
  end if;
  return private.add_suppression(p_organisation_id, p_kind, p_value, p_reason,
    (select c.id from public.business_contacts c
     where c.organisation_id = p_organisation_id and c.kind = 'email' and p_kind = 'address'
       and c.value = private.normalise_email(p_value) order by c.created_at limit 1),
    null, v_note, v_user, false);
end;
$$;

-- Removing a suppression caused by the recipient needs new express consent recorded after it.
create function public.remove_suppression_entry(p_suppression_id uuid, p_reason text, p_consent_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.suppression_entries%rowtype;
  v_m public.marketing_consents%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_s from public.suppression_entries s where s.id = p_suppression_id for update;
  if not found then
    raise exception 'Suppression not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_s.organisation_id, 'compliance.manage');
  if v_s.removed_at is not null then
    raise exception 'This suppression was already removed.' using errcode = '23514';
  end if;
  if v_reason is null or char_length(v_reason) < 10 then
    raise exception 'Explain the removal in at least 10 characters.' using errcode = '22023';
  end if;
  if v_s.reason in ('unsubscribe', 'complaint', 'declined') then
    select * into v_m from public.marketing_consents m where m.id = p_consent_id and m.organisation_id = v_s.organisation_id;
    if v_m.id is null or v_m.basis <> 'express' or v_m.withdrawn_at is not null or v_m.recorded_at <= v_s.created_at
       or not exists (select 1 from public.business_contacts c
                      where c.id = v_m.contact_id and c.kind = 'email'
                        and (c.value = v_s.value or private.email_domain(c.value) = v_s.value)) then
      raise exception 'The recipient asked not to be contacted. Record new express consent from them first, then reference it here.'
        using errcode = '23514';
    end if;
  end if;
  update public.suppression_entries set removed_at = now(), removed_by = v_user, removal_reason = left(v_reason, 500),
    removal_consent_id = v_m.id
  where id = v_s.id;
  perform private.write_audit(
    v_s.organisation_id, 'user', v_user::text, 'contact.suppression_removed', 'suppression_entry', v_s.id::text,
    v_reason, jsonb_build_object('kind', v_s.kind, 'reason', v_s.reason), jsonb_build_object('consent_id', v_m.id),
    null, 'compliance'
  );
  perform private.publish_event(
    v_s.organisation_id, 'contact.suppressed', 'suppression_entry', v_s.id,
    jsonb_build_object('kind', v_s.kind, 'reason', v_s.reason, 'contact_id', v_s.contact_id, 'action', 'removed'),
    'contact.suppressed:removed:' || v_s.id::text, 'user', v_user::text, 'compliance', null, null, null, null,
    v_s.is_synthetic
  );
end;
$$;

-- Owner only (rank >= 100), with a legal review reference to turn it on.
create function public.set_outreach_policy(
  p_organisation_id uuid, p_allow_conspicuous_publication boolean, p_legal_review_reference text, p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'compliance.manage');
  v_ref text := nullif(btrim(p_legal_review_reference), '');
  v_reason text := nullif(btrim(p_reason), '');
  v_before public.outreach_policies%rowtype;
begin
  if coalesce(private.caller_role_rank(p_organisation_id), 0) < 100 then
    raise exception 'Only an owner can change the outreach consent policy.' using errcode = '42501';
  end if;
  if p_allow_conspicuous_publication is null then
    raise exception 'Choose whether the policy is on or off.' using errcode = '22023';
  end if;
  if p_allow_conspicuous_publication and (v_ref is null or char_length(v_ref) < 5 or char_length(v_ref) > 300) then
    raise exception 'Reference the legal review that approved this policy (5 to 300 characters).' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  select * into v_before from public.outreach_policies p where p.organisation_id = p_organisation_id;
  insert into public.outreach_policies (organisation_id, allow_conspicuous_publication, legal_review_reference, changed_by, changed_at)
  values (p_organisation_id, p_allow_conspicuous_publication,
          case when p_allow_conspicuous_publication then v_ref else coalesce(v_ref, v_before.legal_review_reference) end,
          v_user, now())
  on conflict (organisation_id) do update set
    allow_conspicuous_publication = excluded.allow_conspicuous_publication,
    legal_review_reference = excluded.legal_review_reference,
    changed_by = excluded.changed_by,
    changed_at = excluded.changed_at;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'compliance.policy_changed', 'organisation', p_organisation_id::text,
    v_reason, jsonb_build_object('allow_conspicuous_publication', coalesce(v_before.allow_conspicuous_publication, false)),
    jsonb_build_object('allow_conspicuous_publication', p_allow_conspicuous_publication, 'legal_review_reference', v_ref),
    null, 'compliance'
  );
  perform private.publish_event(
    p_organisation_id, 'compliance.policy_changed', 'organisation', p_organisation_id,
    jsonb_build_object('allow_conspicuous_publication', p_allow_conspicuous_publication),
    'compliance.policy_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'compliance', null, null, null, null, false
  );
end;
$$;

create function public.request_contact_fetch(p_business_id uuid, p_provider_key text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_user uuid;
  v_key text;
  v_event uuid;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_b.organisation_id, 'contacts.manage');
  if v_b.status <> 'active' then
    raise exception 'Contacts can be fetched only for active businesses.' using errcode = '23514';
  end if;
  v_key := coalesce(nullif(btrim(p_provider_key), ''), (
    select i.namespace from public.business_identifiers i
    join public.provider_configs c on c.organisation_id = v_b.organisation_id and c.key = i.namespace
    where i.business_id = v_b.id and i.kind = 'provider_id' and c.status = 'approved'
    order by c.priority, i.created_at limit 1));
  if v_key is null or not exists (
    select 1 from public.business_identifiers i
    where i.business_id = v_b.id and i.kind = 'provider_id' and i.namespace = v_key) then
    raise exception 'No approved provider lists this business.' using errcode = '23514';
  end if;
  v_event := private.publish_event(
    v_b.organisation_id, 'business.contacts_requested', 'business', v_b.id,
    jsonb_build_object('provider_key', v_key),
    'business.contacts_requested:' || v_b.id::text || ':' || v_key || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    'user', v_user::text, 'contacts', null, null, null, null, v_b.is_synthetic
  );
  perform private.write_audit(
    v_b.organisation_id, 'user', v_user::text, 'business.contacts_requested', 'business', v_b.id::text, null, null,
    jsonb_build_object('provider_key', v_key, 'event_id', v_event), null, 'contacts'
  );
  return v_event;
end;
$$;

create function public.list_business_contacts(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
begin
  select * into v_b from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_b.organisation_id, 'contacts.read');
  return (select coalesce(jsonb_agg(private.contact_json(c) order by c.kind, c.created_at, c.id), '[]'::jsonb)
          from public.business_contacts c where c.business_id = v_b.id);
end;
$$;

create function public.list_suppression_entries(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_status text := coalesce(nullif(v_filters ->> 'status', ''), 'active');
  v_q text := nullif(lower(btrim(v_filters ->> 'q')), '');
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 500);
begin
  perform private.require_permission(p_organisation_id, 'contacts.read');
  if v_status not in ('active', 'removed', 'all') or (v_q is not null and char_length(v_q) > 254) then
    raise exception 'Unknown suppression filter.' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(s) - 'organisation_id' order by s.created_at desc, s.id desc), '[]'::jsonb)
          from (select * from public.suppression_entries s
                where s.organisation_id = p_organisation_id
                  and (v_status = 'all' or (v_status = 'active') = (s.removed_at is null))
                  and (v_q is null or strpos(s.value, v_q) > 0)
                order by s.created_at desc, s.id desc
                limit v_limit) s);
end;
$$;

create function public.get_outreach_policy(p_organisation_id uuid)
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
                       'changed_at', null));
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Service RPCs: published contacts from a provider
-- -----------------------------------------------------------------------------
create function public.contacts_fetch_begin(p_business_id uuid, p_provider_key text, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_b public.businesses%rowtype;
  v_cfg public.provider_configs%rowtype;
  v_pid text;
  v_freshness int;
  v_decision jsonb;
  v_mode text;
begin
  select * into v_b from public.businesses b
  where b.id = private.resolve_business(p_business_id) and b.organisation_id = v_job.organisation_id;
  if not found then
    return jsonb_build_object('action', 'skip', 'reason', 'not_found');
  end if;
  if v_b.status <> 'active' then
    return jsonb_build_object('action', 'skip', 'reason', 'not_active');
  end if;
  select * into v_cfg from public.provider_configs c where c.organisation_id = v_b.organisation_id and c.key = p_provider_key;
  if not found then
    return jsonb_build_object('action', 'stop', 'reason', 'provider_not_found', 'message', 'The provider no longer exists.');
  end if;
  select i.value into v_pid from public.business_identifiers i
  where i.business_id = v_b.id and i.kind = 'provider_id' and i.namespace = v_cfg.key
  order by i.created_at desc limit 1;
  if v_pid is null then
    return jsonb_build_object('action', 'stop', 'reason', 'no_listing', 'message', 'The business has no listing at this provider.');
  end if;

  select pc.freshness_seconds into v_freshness from public.provider_capabilities pc
  where pc.provider_config_id = v_cfg.id and pc.capability = 'get_business_contacts';
  if v_freshness is not null and exists (
    select 1 from public.provider_requests r
    where r.business_id = v_b.id and r.provider_config_id = v_cfg.id and r.capability = 'get_business_contacts'
      and r.status = 'ok' and r.completed_at > now() - make_interval(secs => v_freshness)
  ) then
    perform private.publish_event(
      v_b.organisation_id, 'business.contacts_fetched', 'business', v_b.id,
      jsonb_build_object('provider_key', v_cfg.key, 'outcome', 'fresh', 'added', 0),
      'business.contacts_fetched:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
      v_job.correlation_id, v_job.event_id, null, null, v_b.is_synthetic
    );
    return jsonb_build_object('action', 'skip', 'reason', 'fresh');
  end if;

  v_decision := private.provider_call_begin(
    v_b.organisation_id, v_cfg.id, 'get_business_contacts', 'display', p_job_id,
    'job:' || p_job_id::text || ':' || p_lease_token::text || ':contacts', null, v_b.id
  );
  if v_decision ->> 'decision' = 'defer' then
    return jsonb_build_object('action', 'defer', 'reason', v_decision ->> 'reason',
                              'delay_seconds', (v_decision ->> 'delay_seconds')::int, 'message', v_decision ->> 'message');
  end if;
  if v_decision ->> 'decision' not in ('allow', 'probe') then
    return jsonb_build_object('action', 'stop', 'reason', coalesce(v_decision ->> 'reason_code', 'rejected'),
                              'message', coalesce(v_decision ->> 'message', 'The provider call was not allowed.'));
  end if;
  select o.execution_mode into v_mode from public.organisations o where o.id = v_b.organisation_id;
  return jsonb_build_object(
    'action', 'fetch', 'request_id', (v_decision ->> 'request_id')::bigint, 'business_id', v_b.id,
    'provider_business_id', v_pid, 'provider', v_decision -> 'provider', 'execution_mode', v_mode
  );
end;
$$;

create function public.contacts_fetch_record(
  p_business_id uuid,
  p_job_id uuid,
  p_lease_token uuid,
  p_request_id bigint,
  p_outcome text,
  p_latency_ms int,
  p_items jsonb,
  p_is_synthetic boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_req public.provider_requests%rowtype;
  v_cap public.provider_capabilities%rowtype;
  v_b public.businesses%rowtype;
  v_finish jsonb;
  v_item jsonb;
  v_kind text;
  v_value text;
  v_id uuid;
  v_added int := 0;
  v_inserted boolean;
  v_synthetic boolean;
begin
  if p_outcome not in ('ok', 'not_found') then
    raise exception 'Use finish_provider_request for failed calls.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 50 then
    raise exception 'Contacts must be an array of at most 50 items.' using errcode = '22023';
  end if;
  select * into v_req from public.provider_requests r
  where r.id = p_request_id and r.organisation_id = v_job.organisation_id and r.job_id = p_job_id;
  if not found then
    raise exception 'Provider request % does not belong to this job.', p_request_id using errcode = 'P0002';
  end if;
  v_finish := private.provider_call_finish(
    p_request_id, p_outcome, null, p_latency_ms, jsonb_array_length(p_items), null, null, p_is_synthetic
  );
  if (v_finish ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'outcome', v_finish ->> 'status', 'added', 0);
  end if;
  select * into v_b from public.businesses b where b.id = private.resolve_business(p_business_id);
  v_synthetic := v_b.is_synthetic or coalesce(p_is_synthetic, false);
  select * into v_cap from public.provider_capabilities pc
  where pc.provider_config_id = v_req.provider_config_id and pc.capability = 'get_business_contacts';

  -- Stored only when the licence allows storage; never with consent (a listing is not consent).
  if p_outcome = 'ok' and v_b.status = 'active' and coalesce(v_cap.may_store, false) then
    for v_item in select e from jsonb_array_elements(p_items) e loop
      v_kind := v_item ->> 'kind';
      if v_kind = 'email' then
        v_value := private.normalise_email(v_item ->> 'value');
      elsif v_kind = 'phone' then
        v_value := private.normalise_phone_au(v_item ->> 'value');
      else
        continue;
      end if;
      continue when v_value is null;
      insert into public.business_contacts (
        organisation_id, business_id, kind, value, source, source_detail, provider_key, provider_config_id,
        permitted_uses, last_fetched_at, is_synthetic
      ) values (
        v_b.organisation_id, v_b.id, v_kind, v_value, 'provider',
        left('Published listing via ' || v_req.provider_key, 500), v_req.provider_key, v_req.provider_config_id,
        coalesce(v_cap.permitted_uses, '{}'::text[]), now(), v_synthetic
      )
      -- A re-fetch refreshes the licence scope of provider contacts (it can narrow as well as widen).
      on conflict (business_id, kind, value) do update set
        last_fetched_at = now(),
        permitted_uses = case when public.business_contacts.source = 'provider' then excluded.permitted_uses
                              else public.business_contacts.permitted_uses end
      returning id, (xmax = 0) into v_id, v_inserted;
      if v_inserted then
        v_added := v_added + 1;
        perform private.publish_event(
          v_b.organisation_id, 'contact.created', 'business_contact', v_id,
          jsonb_build_object('business_id', v_b.id, 'kind', v_kind, 'source', 'provider'),
          'contact.created:' || v_id::text, 'automation', v_job.locked_by, 'worker',
          v_job.correlation_id, v_job.event_id, null, null, v_synthetic
        );
      end if;
    end loop;
  end if;

  perform private.publish_event(
    v_b.organisation_id, 'business.contacts_fetched', 'business', v_b.id,
    jsonb_build_object('provider_key', v_req.provider_key,
                       'outcome', case when p_outcome = 'not_found' then 'not_found'
                                       when not coalesce(v_cap.may_store, false) then 'not_stored' else 'fetched' end,
                       'added', v_added),
    'business.contacts_fetched:' || p_job_id::text, 'automation', v_job.locked_by, 'worker',
    v_job.correlation_id, v_job.event_id, null, null, v_synthetic
  );
  return jsonb_build_object('duplicate', false, 'outcome', p_outcome, 'added', v_added);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.business_contacts enable row level security;
alter table public.marketing_consents enable row level security;
alter table public.suppression_entries enable row level security;
alter table public.outreach_policies enable row level security;

create policy business_contacts_read on public.business_contacts
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('contacts.read')));
create policy marketing_consents_read on public.marketing_consents
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('contacts.read')));
create policy suppression_entries_read on public.suppression_entries
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('contacts.read')));
create policy outreach_policies_read on public.outreach_policies
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('contacts.read')));

grant select on public.business_contacts, public.marketing_consents, public.suppression_entries,
  public.outreach_policies to authenticated;
grant all on public.business_contacts, public.marketing_consents, public.suppression_entries,
  public.outreach_policies to service_role;

revoke execute on function
  public.add_business_contact(uuid, jsonb),
  public.update_business_contact(uuid, jsonb),
  public.record_marketing_consent(uuid, text, jsonb),
  public.verify_marketing_consent(uuid, text),
  public.withdraw_marketing_consent(uuid, text),
  public.add_suppression_entry(uuid, text, text, text, text),
  public.remove_suppression_entry(uuid, text, uuid),
  public.set_outreach_policy(uuid, boolean, text, text),
  public.request_contact_fetch(uuid, text),
  public.list_business_contacts(uuid),
  public.list_suppression_entries(uuid, jsonb, int),
  public.get_outreach_policy(uuid),
  public.contacts_fetch_begin(uuid, text, uuid, uuid),
  public.contacts_fetch_record(uuid, uuid, uuid, bigint, text, int, jsonb, boolean)
from public, anon;

grant execute on function
  public.add_business_contact(uuid, jsonb),
  public.update_business_contact(uuid, jsonb),
  public.record_marketing_consent(uuid, text, jsonb),
  public.verify_marketing_consent(uuid, text),
  public.withdraw_marketing_consent(uuid, text),
  public.add_suppression_entry(uuid, text, text, text, text),
  public.remove_suppression_entry(uuid, text, uuid),
  public.set_outreach_policy(uuid, boolean, text, text),
  public.request_contact_fetch(uuid, text),
  public.list_business_contacts(uuid),
  public.list_suppression_entries(uuid, jsonb, int),
  public.get_outreach_policy(uuid)
to authenticated;

grant execute on function
  public.contacts_fetch_begin(uuid, text, uuid, uuid),
  public.contacts_fetch_record(uuid, uuid, uuid, bigint, text, int, jsonb, boolean)
to service_role;
