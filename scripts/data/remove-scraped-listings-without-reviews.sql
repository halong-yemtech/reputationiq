-- =============================================================================
-- One-off data change at the owner's request (2026-12-15): keep only the
-- scraped Google Maps businesses that came with review text.
--
-- NOT a migration. Run it once, by hand, in the Supabase SQL editor (it runs
-- as postgres there). It must never run automatically: later imports may hold
-- businesses whose reviews are still to come.
--
-- Preview first (expected on the hosted project: remove 1030 of 1130):
--   select count(*) filter (where not exists (select 1 from public.review_cache x where x.business_id = b.id)) as remove,
--          count(*) as total
--   from public.businesses b;
-- Check afterwards (expected: 100 businesses, 0 without reviews, 1 audit entry):
--   select (select count(*) from public.businesses) as businesses,
--          (select count(*) from public.businesses b where not exists
--             (select 1 from public.review_cache x where x.business_id = b.id)) as without_reviews,
--          (select count(*) from public.audit_logs where action = 'business.removed_without_reviews') as audit_entries;
--
-- The scrape ran on free credits. It returned 1,130 businesses but reviews for
-- only 100 of them. The other 1,030 are removed: 731 whose Google reviews were
-- not collected and 299 that have no Google reviews. Removing them leaves
-- businesses that can be assessed.
--
-- Scope, failing closed. A business is removed only if all of these hold:
--   * it is real (not synthetic) and came from the gmaps_scrape file source;
--   * it has no cached review;
--   * it carries no CRM work: no opportunity, client, enrolment, experiment,
--     conversation, email, contact, negotiation, quotation, agreement, invoice,
--     case, outcome or assessment;
--   * it has no merge history and no business is merged into it.
-- Any other business is kept. On a database without that import this does
-- nothing, and running it twice changes nothing the second time.
--
-- Cascades remove each business's identifiers, locations, snapshots, review
-- retrievals, website checks and match candidates. Known places, inbound email
-- and provider requests keep their rows, with the business cleared. The import
-- record keeps its counts as history. One audit entry per organisation lists
-- the removed place IDs, so a later import of the same export can be checked
-- against it.
-- =============================================================================

do $$
declare
  r record;
  v_places jsonb;
begin
  for r in
    select b.organisation_id, array_agg(b.id) as ids
    from public.businesses b
    where not b.is_synthetic
      and exists (
        select 1 from public.business_identifiers i
        where i.business_id = b.id and i.kind = 'provider_id' and i.namespace = 'gmaps_scrape'
      )
      and not exists (select 1 from public.review_cache x where x.business_id = b.id)
      and not exists (select 1 from public.review_assessments x where x.business_id = b.id)
      and not exists (select 1 from public.opportunities x where x.business_id = b.id)
      and not exists (select 1 from public.clients x where x.business_id = b.id)
      and not exists (select 1 from public.campaign_enrolments x where x.business_id = b.id)
      and not exists (select 1 from public.experiment_assignments x where x.business_id = b.id)
      and not exists (select 1 from public.conversations x where x.business_id = b.id)
      and not exists (select 1 from public.email_messages x where x.business_id = b.id)
      and not exists (select 1 from public.inbound_emails x where x.business_id = b.id)
      and not exists (select 1 from public.business_contacts x where x.business_id = b.id)
      and not exists (select 1 from public.negotiations x where x.business_id = b.id)
      and not exists (select 1 from public.quotations x where x.business_id = b.id)
      and not exists (select 1 from public.agreements x where x.business_id = b.id)
      and not exists (select 1 from public.invoices x where x.business_id = b.id)
      and not exists (select 1 from public.review_cases x where x.business_id = b.id)
      and not exists (select 1 from public.case_outcomes x where x.business_id = b.id)
      and not exists (
        select 1 from public.business_merge_history x
        where x.kept_business_id = b.id or x.merged_business_id = b.id
      )
      and not exists (select 1 from public.businesses x where x.merged_into_id = b.id)
    group by b.organisation_id
  loop
    select coalesce(jsonb_agg(distinct i.value), '[]'::jsonb) into v_places
    from public.business_identifiers i
    where i.business_id = any(r.ids) and i.kind = 'place_id';

    delete from public.businesses b where b.id = any(r.ids);

    perform private.write_audit(
      r.organisation_id, 'system', null, 'business.removed_without_reviews', 'business', null,
      'Owner request: remove the scraped Google Maps businesses whose reviews were not collected (free-credit scrape).',
      jsonb_build_object('businesses', cardinality(r.ids), 'place_ids', v_places),
      jsonb_build_object('businesses', 0),
      gen_random_uuid(),
      'migration'
    );
  end loop;
end;
$$;
