-- =============================================================================
-- Deal journey (owner request, 2026-12-15): one row per business in the
-- outreach funnel, from the first email to the paid invoice.
--
--   emailed -> replied -> negotiating -> agreed -> case submitted
--           -> removal verified -> invoiced -> paid
--
-- "Removal verified" is the existing success definition: a case outcome
-- recorded after the disputed review was verified as removed (official
-- decision or the agreed verification), never assumed from a missing review.
-- Read-only: nothing here changes a record.
-- =============================================================================

create function private.deal_journey_rows(p_organisation_id uuid, p_business_id uuid default null)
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
      and (p_business_id is null or m.business_id = p_business_id)
    group by m.business_id
  ),
  rp as (
    select i.business_id, min(i.received_at) as replied_at, max(i.received_at) as last_inbound_at
    from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched'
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

-- Every business in the funnel with its dates per stage (capped at 2,000,
-- most recent activity first).
create function public.get_deal_journeys(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'negotiations.read');
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.last_activity_at desc nulls last)
    from (select * from private.deal_journey_rows(p_organisation_id) j
          order by j.last_activity_at desc nulls last limit 2000) r
  ), '[]'::jsonb);
end;
$$;

-- One business's journey, for its detail page; null when it has none.
create function public.get_deal_journey(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select b.organisation_id into v_org from public.businesses b where b.id = p_business_id;
  if v_org is null then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_org, 'negotiations.read');
  return (select to_jsonb(r) from private.deal_journey_rows(v_org, p_business_id) r limit 1);
end;
$$;

revoke execute on function public.get_deal_journeys(uuid), public.get_deal_journey(uuid) from public, anon;
grant execute on function public.get_deal_journeys(uuid), public.get_deal_journey(uuid) to authenticated;
