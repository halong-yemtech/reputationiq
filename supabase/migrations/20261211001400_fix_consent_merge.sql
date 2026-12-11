-- =============================================================================
-- Fix: moving consent records when businesses merge.
--
-- private.protect_marketing_consent appended to a text[] with an untyped
-- literal (v_mutable || 'contact_id'), which Postgres reads as an array
-- literal, so merging two businesses that shared a contact address failed.
-- Replaced, not edited in place: 20261211001100 is already applied.
-- =============================================================================
create or replace function private.protect_marketing_consent()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mutable text[] := array[
    'verified_by', 'verified_at', 'verification_note', 'withdrawn_at', 'withdrawn_by', 'withdrawal_reason'
  ];
begin
  -- A merge may move a record to the kept record's identical address.
  if new.contact_id is distinct from old.contact_id and new.organisation_id = old.organisation_id
     and exists (select 1 from public.business_contacts c where c.id = new.contact_id
                 and c.organisation_id = old.organisation_id
                 and c.value = (select c2.value from public.business_contacts c2 where c2.id = old.contact_id)) then
    v_mutable := array_append(v_mutable, 'contact_id');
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
