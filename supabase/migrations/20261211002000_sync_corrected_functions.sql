-- Restates two functions whose migrations were corrected in place after a project had applied
-- them. Found by comparing the hosted development project with a database built from this
-- repository: every other function, constraint, trigger, index, policy, column, grant, schedule
-- and reference row matched.
--
--   1. private.classification_eligibility (20261211000900): "insufficient information" is not
--      grounds for a dispute, so it maps to not_eligible. The earlier text mapped it to
--      needs_review, which sent unconfirmable reviews to human verification and disagreed with the
--      rules assessor, so the review_assessments check rejected the assessor's own output.
--   2. private.protect_marketing_consent (20261211001400): appending to the mutable-column list
--      uses array_append. The earlier `v_mutable || 'contact_id'` reads 'contact_id' as an array
--      literal and fails ("malformed array literal") whenever a merge moves a consent record.
--
-- Where the migrations were applied as they now read, this changes nothing.

-- 1. -----------------------------------------------------------------------------------------
create or replace function private.classification_eligibility(p_classification text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    -- Insufficient information (rating only, or too little text) is not grounds for a dispute:
    -- nothing in it can be confirmed. A person may still correct it later, e.g. from the business's records.
    when p_classification in ('genuine_customer_complaint', 'no_identifiable_violation', 'insufficient_information')
      then 'not_eligible'
    when p_classification = 'potential_legal_issue' then 'needs_review'
    when p_classification in (
      'potential_fake_engagement', 'potential_spam', 'potential_conflict_of_interest', 'harassment',
      'threatening_content', 'hate_speech', 'off_topic', 'inappropriate_personal_information', 'impersonation',
      'potential_extortion'
    ) then 'potentially_eligible'
  end;
$$;

-- 2. -----------------------------------------------------------------------------------------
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
