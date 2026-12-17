-- =============================================================================
-- Outreach programme (owner decisions of 2026-12-17; docs/OUTREACH_PROGRAMME.md)
--
-- A programme is an email campaign of kind 'programme' that emails every
-- business on the list once per cycle, cycle after cycle, at a daily volume
-- that rises only while delivery stays healthy. Built for testing only: every
-- programme is a test programme (its email reaches only the test inbox), and
-- a table constraint plus the RPCs refuse anything else until the go-live
-- gates (OUTREACH_PROGRAMME.md §10) are met by a later migration.
--
--   Cycle queue   outreach_queue: one row per business per cycle, in a random
--                 order fixed when the row is added. Filled set-based at the
--                 start of a cycle (440,000 businesses in one INSERT ... SELECT)
--                 with the coarse checks (no email, suppressed, excluded,
--                 replied, ordered); businesses added later are appended daily.
--   Taking        each scheduler run takes the next pending rows whose state's
--                 sending window is open, re-checks each fully and enrols it or
--                 skips it with the reason. One email per business per cycle.
--   Cycle end     no pending row and no active enrolment of the cycle: event
--                 email_campaign.cycle_completed; the next cycle starts on the
--                 next business day. Businesses that replied or ordered are
--                 never queued again.
--   Ramp          50 · 75 · ... · 2,000 a day, evaluated once per business day
--                 on the programme's own email of the last 7 days
--                 (outreach_ramp_log). The day's cap is the lowest of the ramp
--                 level, the ceiling (daily_send_limit) and the identity's cap.
--   Batches       an hourly batch of ceil(cap / window hours), enrolled a few per minute;
--                 programme email goes out on business-day mornings only (window ends by 12:00).
--   Pacing        for programme email the gap between sends is
--                 least(identity gap, 8 h / cap) with jitter up to a third of
--                 it; the receiving-domain limit is at least a quarter of the
--                 hourly batch.
--   Budget        per cycle (cycle_spent_micros).
--   Templates     the step names a template and follows its newest approved
--                 version; each email records the version it used.
--   Exclusions    outreach_exclusion_rules (industry, name keyword, domain,
--                 domain suffix, chain), seeded for every organisation.
--   Test inbox    with "send real email to the test inbox" on, at most 20
--                 programme emails a day are really sent; the rest are
--                 simulated.
--
-- Fixes to the engine in the same change:
--   * Sequence enrolment stalled when the first 200 candidates had no usable
--     contact (or a conflicting conversation): candidates are now filtered
--     before the limit.
--   * Simulated email (provider 'simulated') and test email never count toward
--     a real identity's reputation, warm-up start or daily cap, and are not
--     limited by them. Email that really leaves a real identity is paced and
--     domain-limited as before (test email to the test inbox included).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Columns and tables
-- -----------------------------------------------------------------------------
alter table public.email_campaigns
  add column kind text not null default 'sequence' check (kind in ('sequence', 'programme')),
  -- 0 until the programme's first cycle starts.
  add column current_cycle int not null default 0 check (current_cycle >= 0),
  add column cycle_started_at timestamptz,
  add column cycle_completed_at timestamptz,
  -- When the cycle is complete: the business day (organisation's time zone) the next one starts.
  add column next_cycle_on date,
  -- Position in private.outreach_ramp_levels() (1 = 50 a day).
  add column ramp_level int not null default 1 check (ramp_level between 1 and 15),
  add column ramp_level_since date,
  -- A programme's budget applies per cycle: what the current cycle's email cost so far.
  add column cycle_spent_micros bigint not null default 0 check (cycle_spent_micros >= 0),
  -- The last day new businesses were appended to the current cycle's queue.
  add column queue_appended_on date,
  -- Programmes are test-only until the go-live gates are met (OUTREACH_PROGRAMME.md §10, gate 4).
  add constraint email_campaigns_programme_test_only check (kind <> 'programme' or test_mode);
-- Programme email goes out only on business-day mornings in the business's own time zone:
-- Monday to Friday, never on a public holiday in its state, and the window ends by 12:00
-- (owner decision 2026-12-17).
alter table public.email_campaigns
  add constraint email_campaigns_programme_morning check (
    kind <> 'programme'
    or (send_window_end <= 12 and send_window_start < send_window_end
        and send_days <@ array[1, 2, 3, 4, 5] and skip_public_holidays)
  );

comment on column public.email_campaigns.kind is 'sequence: qualified leads, up to 5 steps. programme: every business on the list, one email per cycle (OUTREACH_PROGRAMME.md).';

-- A programme's step names a template and follows its newest approved version.
alter table public.email_sequence_steps
  add column template_id uuid references public.email_templates (id) on delete restrict,
  add column follow_latest boolean not null default false,
  add constraint email_sequence_steps_follow_latest_check check (not follow_latest or template_id is not null);
update public.email_sequence_steps s set template_id = v.template_id
from public.email_template_versions v where v.id = s.template_version_id and s.template_id is null;

-- One enrolment per business per programme cycle (sequences stay in cycle 1).
alter table public.campaign_enrolments
  add column cycle int not null default 1 check (cycle >= 1);
alter table public.campaign_enrolments drop constraint campaign_enrolments_campaign_id_business_id_key;
alter table public.campaign_enrolments
  add constraint campaign_enrolments_campaign_business_cycle_key unique (campaign_id, business_id, cycle);
create index campaign_enrolments_enrolled_idx on public.campaign_enrolments (campaign_id, enrolled_at);

-- What the pre-send gate decided: really sent ('live') or simulated.
alter table public.email_messages
  add column send_mode text check (send_mode is null or send_mode in ('live', 'simulation'));
update public.email_messages set send_mode = case when provider_key = 'simulated' then 'simulation' else 'live' end
where provider_key is not null and send_mode is null;
create index email_messages_campaign_sent_idx on public.email_messages (campaign_id, sent_at)
  where campaign_id is not null and sent_at is not null;
create index email_messages_campaign_business_idx on public.email_messages (campaign_id, business_id) where campaign_id is not null;
create index email_messages_sending_idx on public.email_messages (campaign_id) where status = 'sending';
create index inbound_emails_business_idx on public.inbound_emails (business_id) where business_id is not null;

-- Rules that keep businesses out of every programme of the organisation.
create table public.outreach_exclusion_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- industry: businesses.industry_key; name_keyword: a whole word or phrase of the normalised name;
  -- domain: the website or contact email domain, exactly or as a parent; domain_suffix: any domain
  -- ending in it; chain: a website domain shared by at least N businesses.
  kind text not null check (kind in ('industry', 'name_keyword', 'domain', 'domain_suffix', 'chain')),
  value text not null check (char_length(value) between 1 and 120),
  reason_key text not null check (reason_key ~ '^[a-z][a-z_]{1,39}$'),
  label text not null check (char_length(label) between 2 and 120),
  active boolean not null default true,
  -- Active businesses the rule matches; refreshed by the scheduler (null: not counted yet).
  match_count int check (match_count is null or match_count >= 0),
  counted_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, kind, value),
  check (kind <> 'name_keyword' or value ~ '^[a-z0-9]+( [a-z0-9]+)*$'),
  check (kind not in ('domain', 'domain_suffix')
         or value ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'),
  check (kind <> 'chain' or case when value ~ '^[0-9]{1,4}$' then value::int between 2 and 1000 else false end)
);
create trigger outreach_exclusion_rules_set_updated_at
  before update on public.outreach_exclusion_rules
  for each row execute function private.set_updated_at();

-- One row per business per programme cycle.
create table public.outreach_queue (
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  cycle int not null check (cycle >= 1),
  business_id uuid not null references public.businesses (id) on delete cascade,
  organisation_id uuid not null,
  -- The business's state when queued ('' = unknown: the organisation's time zone applies).
  state text not null default '' check (state = '' or state ~ '^[A-Z]{2,3}$'),
  -- Random order, fixed when the row is added, so every cycle reaches all states and industries evenly.
  position double precision not null default random(),
  status text not null default 'pending' check (status in ('pending', 'enrolled', 'skipped')),
  skip_reason text check (skip_reason is null or skip_reason in (
    'no_email', 'suppressed', 'ineligible', 'replied', 'ordered', 'active_elsewhere', 'inactive', 'out_of_audience',
    'conversation_conflict'
  ) or skip_reason ~ '^excluded:[a-z][a-z_]{1,39}$'),
  added_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (campaign_id, cycle, business_id),
  check ((status = 'skipped') = (skip_reason is not null)),
  check ((status = 'pending') = (decided_at is null))
);
create index outreach_queue_take_idx on public.outreach_queue (campaign_id, cycle, status, state, position);

-- Each cycle's start, end and counts (kept when the cycle completes).
create table public.outreach_cycles (
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  cycle int not null check (cycle >= 1),
  organisation_id uuid not null,
  started_at timestamptz not null,
  completed_at timestamptz,
  queued int,
  enrolled int,
  skipped int,
  sent int,
  skipped_by_reason jsonb,
  primary key (campaign_id, cycle)
);

-- One ramp decision per programme per business day.
create table public.outreach_ramp_log (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  day date not null,
  previous_level int not null,
  level int not null,
  level_cap int not null,
  day_cap int not null,
  limited_by text not null,
  sent int not null,
  delivered int not null,
  hard_bounced int not null,
  complained int not null,
  bounce_bp int not null,
  complaint_bp int not null,
  decision text not null check (decision in ('start', 'up', 'down', 'hold')),
  reason text not null,
  evaluated_at timestamptz not null,
  unique (campaign_id, day)
);

-- Simulated opens and clicks for campaign email (src/lib/email/simulation.ts).
update public.setting_definitions set
  description = 'Simulated email outcomes (rates 0–1): hard_bounce, soft_bounce, complaint, reply, open and click (campaign email).',
  default_value = default_value || '{"open_rate": 0.35, "click_rate": 0.06}'::jsonb
where key = 'email.simulation';

-- -----------------------------------------------------------------------------
-- 2. Reference functions (mirrored in src/lib/email/ramp.ts, parity-tested)
-- -----------------------------------------------------------------------------
create function private.outreach_ramp_levels()
returns int[]
language sql
immutable
set search_path = ''
as $$
  select array[50, 75, 100, 150, 200, 300, 400, 500, 650, 800, 1000, 1250, 1500, 1750, 2000];
$$;

-- At most this many programme emails a day are really sent to the test inbox.
create function private.outreach_test_inbox_live_cap()
returns int
language sql
immutable
set search_path = ''
as $$
  select 20;
$$;

-- The once-a-day ramp decision on the programme's own email of the last 7 days.
-- p_at_ceiling: the current level's cap already reaches the programme's ceiling.
create function private.outreach_ramp_decision(
  p_level int, p_days_at_level int, p_sent int, p_hard_bounced int, p_complained int, p_at_ceiling boolean
)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_max int := cardinality(private.outreach_ramp_levels());
  v_level int := least(greatest(coalesce(p_level, 1), 1), v_max);
  v_sent bigint := greatest(coalesce(p_sent, 0), 0);
  v_bounced bigint := greatest(coalesce(p_hard_bounced, 0), 0);
  v_complained bigint := greatest(coalesce(p_complained, 0), 0);
begin
  if v_sent < 50 then
    return jsonb_build_object('decision', 'hold', 'level', v_level, 'reason', 'fewer_than_50_sent');
  end if;
  -- Hard bounces >= 3 % or complaints >= 0.2 %: down one level (not below the first).
  if v_bounced * 10000 >= 300 * v_sent or v_complained * 10000 >= 20 * v_sent then
    if v_level > 1 then
      return jsonb_build_object('decision', 'down', 'level', v_level - 1, 'reason', 'unhealthy');
    end if;
    return jsonb_build_object('decision', 'hold', 'level', v_level, 'reason', 'unhealthy_at_first_level');
  end if;
  -- Hard bounces < 2 % and complaints < 0.1 %, and 3 business days at this level: up one level.
  if v_bounced * 10000 < 200 * v_sent and v_complained * 10000 < 10 * v_sent then
    if coalesce(p_at_ceiling, false) or v_level >= v_max then
      return jsonb_build_object('decision', 'hold', 'level', v_level, 'reason', 'at_ceiling');
    end if;
    if coalesce(p_days_at_level, 0) < 3 then
      return jsonb_build_object('decision', 'hold', 'level', v_level, 'reason', 'too_soon');
    end if;
    return jsonb_build_object('decision', 'up', 'level', v_level + 1, 'reason', 'healthy');
  end if;
  return jsonb_build_object('decision', 'hold', 'level', v_level, 'reason', 'between_thresholds');
end;
$$;

-- Business days to send p_remaining emails from a ramp position, assuming healthy delivery
-- (each level lasts 3 business days until the ceiling).
create function private.outreach_project_days(
  p_remaining int, p_level int, p_days_at_level int, p_ceiling int, p_identity_cap int
)
returns int
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_levels int[] := private.outreach_ramp_levels();
  v_level int := least(greatest(coalesce(p_level, 1), 1), cardinality(private.outreach_ramp_levels()));
  v_days_at int := greatest(coalesce(p_days_at_level, 0), 0);
  v_ceiling int := greatest(coalesce(p_ceiling, 1), 1);
  v_left bigint := greatest(coalesce(p_remaining, 0), 0);
  v_days int := 0;
  v_cap int;
begin
  while v_left > 0 and v_days < 10000 loop
    if v_days_at >= 3 and v_level < cardinality(v_levels) and v_levels[v_level] < v_ceiling then
      v_level := v_level + 1;
      v_days_at := 0;
    end if;
    v_cap := greatest(least(v_levels[v_level], v_ceiling, coalesce(p_identity_cap, 2147483647)), 1);
    v_left := v_left - v_cap;
    v_days := v_days + 1;
    v_days_at := v_days_at + 1;
  end loop;
  return v_days;
end;
$$;

-- A programme's business day: one of its sending days and, when it skips them, not a national holiday.
create function private.outreach_is_business_day(p_organisation_id uuid, p_day date, p_send_days int[], p_skip_holidays boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select extract(isodow from p_day)::int = any (p_send_days)
     and not (coalesce(p_skip_holidays, true) and private.is_public_holiday(p_organisation_id, p_day, null));
$$;

create function private.outreach_next_business_day(p_organisation_id uuid, p_day date, p_send_days int[], p_skip_holidays boolean)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_day date := p_day;
begin
  for i in 1..60 loop
    v_day := v_day + 1;
    if private.outreach_is_business_day(p_organisation_id, v_day, p_send_days, p_skip_holidays) then
      return v_day;
    end if;
  end loop;
  return p_day + 1;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Exclusions
-- -----------------------------------------------------------------------------
-- The default rules (owner decisions of 2026-12-17). Keywords are stored normalised like
-- businesses.normalised_name; ambiguous names (place names, common words) are matched by
-- domain or by a longer phrase only. Consumer mailbox domains of large companies
-- (bigpond.com, optusnet.com.au, tpg.com.au, ...) are deliberately not listed: small
-- businesses use them.
create function private.seed_outreach_exclusions(p_organisation_id uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into public.outreach_exclusion_rules (organisation_id, kind, value, reason_key, label)
  select p_organisation_id, r.kind,
         case when r.kind = 'name_keyword' then private.normalise_business_name(r.value) else r.value end,
         r.reason_key, r.label
  from (values
    ('industry', 'legal', 'law_firm', 'Legal industry (law firms, conveyancers, migration agents)'),
    ('name_keyword', 'lawyer', 'law_firm', 'Lawyer'),
    ('name_keyword', 'lawyers', 'law_firm', 'Lawyers'),
    ('name_keyword', 'legal', 'law_firm', 'Legal'),
    ('name_keyword', 'solicitor', 'law_firm', 'Solicitor'),
    ('name_keyword', 'solicitors', 'law_firm', 'Solicitors'),
    ('name_keyword', 'barrister', 'law_firm', 'Barrister'),
    ('name_keyword', 'barristers', 'law_firm', 'Barristers'),
    ('name_keyword', 'law firm', 'law_firm', 'Law firm'),
    ('name_keyword', 'attorney', 'law_firm', 'Attorney'),
    ('name_keyword', 'attorneys', 'law_firm', 'Attorneys'),
    ('domain_suffix', 'gov.au', 'government', 'Government (.gov.au)'),
    ('domain_suffix', 'edu.au', 'education', 'Education (.edu.au)'),
    ('chain', '5', 'chain', 'Chains and franchises: a website shared by 5 or more businesses'),
    -- Major enterprises operating in Australia: by name and by domain.
    ('name_keyword', 'Microsoft', 'enterprise', 'Microsoft'), ('domain', 'microsoft.com', 'enterprise', 'Microsoft'),
    ('name_keyword', 'Google', 'enterprise', 'Google'), ('domain', 'google.com', 'enterprise', 'Google'),
    ('domain', 'google.com.au', 'enterprise', 'Google'),
    ('name_keyword', 'Apple Store', 'enterprise', 'Apple'), ('domain', 'apple.com', 'enterprise', 'Apple'),
    ('name_keyword', 'Amazon Australia', 'enterprise', 'Amazon'), ('name_keyword', 'Amazon Web Services', 'enterprise', 'Amazon'),
    ('domain', 'amazon.com', 'enterprise', 'Amazon'), ('domain', 'amazon.com.au', 'enterprise', 'Amazon'),
    ('name_keyword', 'Facebook', 'enterprise', 'Meta'), ('name_keyword', 'Meta Platforms', 'enterprise', 'Meta'),
    ('domain', 'meta.com', 'enterprise', 'Meta'), ('domain', 'fb.com', 'enterprise', 'Meta'),
    ('name_keyword', 'IBM', 'enterprise', 'IBM'), ('domain', 'ibm.com', 'enterprise', 'IBM'),
    ('name_keyword', 'Oracle Corporation', 'enterprise', 'Oracle'), ('domain', 'oracle.com', 'enterprise', 'Oracle'),
    ('name_keyword', 'Salesforce', 'enterprise', 'Salesforce'), ('domain', 'salesforce.com', 'enterprise', 'Salesforce'),
    ('name_keyword', 'Telstra', 'enterprise', 'Telstra'), ('domain', 'telstra.com.au', 'enterprise', 'Telstra'),
    ('domain', 'telstra.com', 'enterprise', 'Telstra'),
    ('name_keyword', 'Optus', 'enterprise', 'Optus'), ('domain', 'optus.com.au', 'enterprise', 'Optus'),
    ('name_keyword', 'Vodafone', 'enterprise', 'Vodafone'), ('domain', 'vodafone.com.au', 'enterprise', 'Vodafone'),
    ('name_keyword', 'TPG Telecom', 'enterprise', 'TPG Telecom'), ('domain', 'tpgtelecom.com.au', 'enterprise', 'TPG Telecom'),
    ('name_keyword', 'Woolworths', 'enterprise', 'Woolworths'), ('domain', 'woolworths.com.au', 'enterprise', 'Woolworths'),
    ('domain', 'woolworthsgroup.com.au', 'enterprise', 'Woolworths'),
    ('name_keyword', 'Coles', 'enterprise', 'Coles'), ('domain', 'coles.com.au', 'enterprise', 'Coles'),
    ('domain', 'colesgroup.com.au', 'enterprise', 'Coles'),
    ('name_keyword', 'Aldi', 'enterprise', 'Aldi'), ('domain', 'aldi.com.au', 'enterprise', 'Aldi'),
    ('name_keyword', 'Wesfarmers', 'enterprise', 'Wesfarmers'), ('domain', 'wesfarmers.com.au', 'enterprise', 'Wesfarmers'),
    ('name_keyword', 'Bunnings', 'enterprise', 'Bunnings'), ('domain', 'bunnings.com.au', 'enterprise', 'Bunnings'),
    ('name_keyword', 'Kmart', 'enterprise', 'Kmart'), ('domain', 'kmart.com.au', 'enterprise', 'Kmart'),
    ('name_keyword', 'Target Australia', 'enterprise', 'Target'), ('domain', 'target.com.au', 'enterprise', 'Target'),
    ('name_keyword', 'Officeworks', 'enterprise', 'Officeworks'), ('domain', 'officeworks.com.au', 'enterprise', 'Officeworks'),
    ('name_keyword', 'JB Hi-Fi', 'enterprise', 'JB Hi-Fi'), ('domain', 'jbhifi.com.au', 'enterprise', 'JB Hi-Fi'),
    ('name_keyword', 'Harvey Norman', 'enterprise', 'Harvey Norman'), ('domain', 'harveynorman.com.au', 'enterprise', 'Harvey Norman'),
    ('name_keyword', 'Myer', 'enterprise', 'Myer'), ('domain', 'myer.com.au', 'enterprise', 'Myer'),
    ('name_keyword', 'David Jones', 'enterprise', 'David Jones'), ('domain', 'davidjones.com', 'enterprise', 'David Jones'),
    ('name_keyword', 'Big W', 'enterprise', 'Big W'), ('domain', 'bigw.com.au', 'enterprise', 'Big W'),
    ('name_keyword', 'Chemist Warehouse', 'enterprise', 'Chemist Warehouse'),
    ('domain', 'chemistwarehouse.com.au', 'enterprise', 'Chemist Warehouse'),
    ('name_keyword', 'Dan Murphy''s', 'enterprise', 'Dan Murphy''s'), ('domain', 'danmurphys.com.au', 'enterprise', 'Dan Murphy''s'),
    ('name_keyword', 'Commonwealth Bank', 'enterprise', 'Commonwealth Bank'), ('name_keyword', 'CommBank', 'enterprise', 'Commonwealth Bank'),
    ('domain', 'commbank.com.au', 'enterprise', 'Commonwealth Bank'), ('domain', 'cba.com.au', 'enterprise', 'Commonwealth Bank'),
    ('name_keyword', 'Westpac', 'enterprise', 'Westpac'), ('domain', 'westpac.com.au', 'enterprise', 'Westpac'),
    ('name_keyword', 'ANZ', 'enterprise', 'ANZ'), ('domain', 'anz.com', 'enterprise', 'ANZ'), ('domain', 'anz.com.au', 'enterprise', 'ANZ'),
    ('name_keyword', 'NAB', 'enterprise', 'NAB'), ('name_keyword', 'National Australia Bank', 'enterprise', 'NAB'),
    ('domain', 'nab.com.au', 'enterprise', 'NAB'),
    ('name_keyword', 'Macquarie Bank', 'enterprise', 'Macquarie'), ('name_keyword', 'Macquarie Group', 'enterprise', 'Macquarie'),
    ('domain', 'macquarie.com', 'enterprise', 'Macquarie'), ('domain', 'macquarie.com.au', 'enterprise', 'Macquarie'),
    ('name_keyword', 'Bendigo Bank', 'enterprise', 'Bendigo Bank'), ('domain', 'bendigobank.com.au', 'enterprise', 'Bendigo Bank'),
    ('name_keyword', 'Suncorp', 'enterprise', 'Suncorp'), ('domain', 'suncorp.com.au', 'enterprise', 'Suncorp'),
    ('name_keyword', 'AAMI', 'enterprise', 'AAMI'), ('domain', 'aami.com.au', 'enterprise', 'AAMI'),
    ('name_keyword', 'Allianz', 'enterprise', 'Allianz'), ('domain', 'allianz.com.au', 'enterprise', 'Allianz'),
    ('name_keyword', 'QBE', 'enterprise', 'QBE'), ('domain', 'qbe.com', 'enterprise', 'QBE'),
    ('name_keyword', 'Medibank', 'enterprise', 'Medibank'), ('domain', 'medibank.com.au', 'enterprise', 'Medibank'),
    ('name_keyword', 'Bupa', 'enterprise', 'Bupa'), ('domain', 'bupa.com.au', 'enterprise', 'Bupa'),
    ('name_keyword', 'Qantas', 'enterprise', 'Qantas'), ('domain', 'qantas.com', 'enterprise', 'Qantas'),
    ('domain', 'qantas.com.au', 'enterprise', 'Qantas'),
    ('name_keyword', 'Virgin Australia', 'enterprise', 'Virgin Australia'), ('domain', 'virginaustralia.com', 'enterprise', 'Virgin Australia'),
    ('name_keyword', 'BHP', 'enterprise', 'BHP'), ('domain', 'bhp.com', 'enterprise', 'BHP'),
    ('name_keyword', 'Rio Tinto', 'enterprise', 'Rio Tinto'), ('domain', 'riotinto.com', 'enterprise', 'Rio Tinto'),
    ('name_keyword', 'Fortescue Metals', 'enterprise', 'Fortescue'), ('domain', 'fortescue.com', 'enterprise', 'Fortescue'),
    ('domain', 'fmgl.com.au', 'enterprise', 'Fortescue'),
    ('name_keyword', 'Woodside Energy', 'enterprise', 'Woodside'), ('domain', 'woodside.com', 'enterprise', 'Woodside'),
    ('domain', 'woodside.com.au', 'enterprise', 'Woodside'),
    ('domain', 'santos.com', 'enterprise', 'Santos'),
    ('name_keyword', 'Ampol', 'enterprise', 'Ampol'), ('name_keyword', 'Caltex', 'enterprise', 'Ampol'),
    ('domain', 'ampol.com.au', 'enterprise', 'Ampol'), ('domain', 'caltex.com.au', 'enterprise', 'Ampol'),
    ('name_keyword', 'BP', 'enterprise', 'BP'), ('domain', 'bp.com', 'enterprise', 'BP'),
    ('name_keyword', 'Shell Coles Express', 'enterprise', 'Shell'), ('name_keyword', 'Shell Reddy Express', 'enterprise', 'Shell'),
    ('domain', 'shell.com', 'enterprise', 'Shell'), ('domain', 'shell.com.au', 'enterprise', 'Shell'),
    ('name_keyword', 'AGL', 'enterprise', 'AGL'), ('domain', 'agl.com.au', 'enterprise', 'AGL'),
    ('name_keyword', 'Origin Energy', 'enterprise', 'Origin Energy'), ('domain', 'originenergy.com.au', 'enterprise', 'Origin Energy'),
    ('name_keyword', '7-Eleven', 'enterprise', '7-Eleven'), ('domain', '7eleven.com.au', 'enterprise', '7-Eleven'),
    ('name_keyword', 'McDonald''s', 'enterprise', 'McDonald''s'), ('domain', 'mcdonalds.com.au', 'enterprise', 'McDonald''s'),
    ('domain', 'mcdonalds.com', 'enterprise', 'McDonald''s'),
    ('name_keyword', 'KFC', 'enterprise', 'KFC'), ('domain', 'kfc.com.au', 'enterprise', 'KFC'),
    ('name_keyword', 'Hungry Jack''s', 'enterprise', 'Hungry Jack''s'), ('domain', 'hungryjacks.com.au', 'enterprise', 'Hungry Jack''s'),
    ('name_keyword', 'Domino''s', 'enterprise', 'Domino''s'), ('domain', 'dominos.com.au', 'enterprise', 'Domino''s'),
    ('name_keyword', 'Subway', 'enterprise', 'Subway'), ('domain', 'subway.com', 'enterprise', 'Subway'),
    ('name_keyword', 'Starbucks', 'enterprise', 'Starbucks'), ('domain', 'starbucks.com.au', 'enterprise', 'Starbucks'),
    ('name_keyword', 'Australia Post', 'enterprise', 'Australia Post'), ('domain', 'auspost.com.au', 'enterprise', 'Australia Post'),
    ('name_keyword', 'Deloitte', 'enterprise', 'Deloitte'), ('domain', 'deloitte.com', 'enterprise', 'Deloitte'),
    ('domain', 'deloitte.com.au', 'enterprise', 'Deloitte'),
    ('name_keyword', 'PwC', 'enterprise', 'PwC'), ('name_keyword', 'PricewaterhouseCoopers', 'enterprise', 'PwC'),
    ('domain', 'pwc.com', 'enterprise', 'PwC'), ('domain', 'pwc.com.au', 'enterprise', 'PwC'),
    ('name_keyword', 'KPMG', 'enterprise', 'KPMG'), ('domain', 'kpmg.com', 'enterprise', 'KPMG'), ('domain', 'kpmg.com.au', 'enterprise', 'KPMG'),
    ('name_keyword', 'EY', 'enterprise', 'EY'), ('name_keyword', 'Ernst & Young', 'enterprise', 'EY'), ('domain', 'ey.com', 'enterprise', 'EY'),
    ('name_keyword', 'Accenture', 'enterprise', 'Accenture'), ('domain', 'accenture.com', 'enterprise', 'Accenture')
  ) as r(kind, value, reason_key, label)
  on conflict (organisation_id, kind, value) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

select private.seed_outreach_exclusions(o.id) from public.organisations o;

-- Every active rule of an organisation, compiled: industries to reasons, and one regular
-- expression per reason (and one for any reason) for names and for domains. Name keywords
-- contain only [a-z0-9 ]; domains only [a-z0-9.-] (dots escaped). Groups are ordered by
-- reason priority, so the first match decides the reason.
create function private.outreach_rule_set(p_organisation_id uuid)
returns table (
  industries jsonb, names jsonb, name_rx text, domains jsonb, domain_rx text, chain_min int, chain_reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  with r as (
    select x.kind, x.value, x.reason_key,
           coalesce(array_position(array['law_firm', 'government', 'education', 'enterprise', 'chain'], x.reason_key), 99) as rank
    from public.outreach_exclusion_rules x
    where x.organisation_id = p_organisation_id and x.active
  ),
  n as (
    select r.reason_key, min(r.rank) as rank, '( )(' || string_agg(r.value, '|' order by r.value) || ')( )' as rx
    from r where r.kind = 'name_keyword' group by r.reason_key
  ),
  d as (
    select r.reason_key, min(r.rank) as rank,
           '(^|\.)(' || string_agg(replace(r.value, '.', '\.'), '|' order by r.value) || ')$' as rx
    from r where r.kind in ('domain', 'domain_suffix') group by r.reason_key
  )
  select
    coalesce((select jsonb_object_agg(r.value, r.reason_key) from r where r.kind = 'industry'), '{}'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('reason', n.reason_key, 'rx', n.rx) order by n.rank, n.reason_key) from n),
             '[]'::jsonb),
    (select '( )(' || string_agg(r.value, '|' order by r.value) || ')( )' from r where r.kind = 'name_keyword'),
    coalesce((select jsonb_agg(jsonb_build_object('reason', d.reason_key, 'rx', d.rx) order by d.rank, d.reason_key) from d),
             '[]'::jsonb),
    (select '(^|\.)(' || string_agg(replace(r.value, '.', '\.'), '|' order by r.value) || ')$'
     from r where r.kind in ('domain', 'domain_suffix')),
    (select min(r.value::int) from r where r.kind = 'chain'),
    (select r.reason_key from r where r.kind = 'chain' order by r.value::int limit 1);
$$;

-- The exclusion reason for one business (null: not excluded), with the address it would
-- be emailed at. The set-based queue fill (private.outreach_classify) applies the same
-- rules in the same order; tests/db/outreach-programme.test.ts checks they agree.
create function private.outreach_exclusion_reason(p_organisation_id uuid, p_business_id uuid, p_email text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_rs record;
  v_name text;
  v_email_domain text := private.email_domain(p_email);
begin
  select * into v_b from public.businesses b where b.id = p_business_id and b.organisation_id = p_organisation_id;
  if not found then
    return null;
  end if;
  select * into v_rs from private.outreach_rule_set(p_organisation_id);
  if v_b.industry_key is not null and v_rs.industries ? v_b.industry_key then
    return v_rs.industries ->> v_b.industry_key;
  end if;
  v_name := ' ' || coalesce(v_b.normalised_name, '') || ' ';
  if v_rs.name_rx is not null and v_name ~ v_rs.name_rx then
    return (select g.e ->> 'reason' from jsonb_array_elements(v_rs.names) with ordinality g(e, o)
            where v_name ~ (g.e ->> 'rx') order by g.o limit 1);
  end if;
  if v_rs.domain_rx is not null and v_b.website_domain ~ v_rs.domain_rx then
    return (select g.e ->> 'reason' from jsonb_array_elements(v_rs.domains) with ordinality g(e, o)
            where v_b.website_domain ~ (g.e ->> 'rx') order by g.o limit 1);
  end if;
  if v_rs.domain_rx is not null and v_email_domain ~ v_rs.domain_rx then
    return (select g.e ->> 'reason' from jsonb_array_elements(v_rs.domains) with ordinality g(e, o)
            where v_email_domain ~ (g.e ->> 'rx') order by g.o limit 1);
  end if;
  if v_rs.chain_min is not null and v_b.website_domain is not null
     and (select count(*) from public.businesses b2
          where b2.organisation_id = p_organisation_id and b2.status = 'active' and b2.website_domain = v_b.website_domain)
         >= v_rs.chain_min then
    return v_rs.chain_reason;
  end if;
  return null;
end;
$$;

-- Counts the active businesses each active rule matches (three regular-expression passes
-- over the organisation's businesses and contacts). Run by the scheduler once a day and
-- after a rule changes.
create function private.outreach_refresh_rule_counts(p_organisation_id uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rs record;
  v_count int;
begin
  select * into v_rs from private.outreach_rule_set(p_organisation_id);
  with
  b as (
    select b.id, b.industry_key, ' ' || b.normalised_name || ' ' as nm, b.website_domain
    from public.businesses b where b.organisation_id = p_organisation_id and b.status = 'active'
  ),
  em as (
    select distinct c.business_id, private.email_domain(c.value) as d
    from public.business_contacts c
    where c.organisation_id = p_organisation_id and c.kind = 'email' and c.status = 'active' and not c.is_harvested
  ),
  ch as (
    select b2.website_domain from public.businesses b2
    where v_rs.chain_min is not null and b2.organisation_id = p_organisation_id and b2.status = 'active'
      and b2.website_domain is not null
    group by b2.website_domain having count(*) >= v_rs.chain_min
  ),
  hits as (
    select 'industry'::text as kind, b.industry_key as value, b.id from b where v_rs.industries ? coalesce(b.industry_key, '')
    union all
    select 'name_keyword', (regexp_match(b.nm, v_rs.name_rx))[2], b.id from b
    where v_rs.name_rx is not null and b.nm ~ v_rs.name_rx
    union all
    select 'domain', (regexp_match(b.website_domain, v_rs.domain_rx))[2], b.id from b
    where v_rs.domain_rx is not null and b.website_domain ~ v_rs.domain_rx
    union all
    select 'domain', (regexp_match(em.d, v_rs.domain_rx))[2], em.business_id from em join b on b.id = em.business_id
    where v_rs.domain_rx is not null and em.d ~ v_rs.domain_rx
    union all
    select 'chain', null, b.id from b join ch on ch.website_domain = b.website_domain
  ),
  counts as (select h.kind, h.value, count(distinct h.id)::int as n from hits h group by h.kind, h.value)
  update public.outreach_exclusion_rules r set
    match_count = case when not r.active then null
                       when r.kind = 'chain' then coalesce((select sum(c.n) from counts c where c.kind = 'chain'), 0)
                       else coalesce((select c.n from counts c
                                      where c.kind = case when r.kind = 'domain_suffix' then 'domain' else r.kind end
                                        and c.value = r.value), 0) end,
    counted_at = now()
  where r.organisation_id = p_organisation_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Who is emailed (OUTREACH_PROGRAMME.md §4)
-- -----------------------------------------------------------------------------
-- A real reply: any non-test inbound email matched to the business that is not an automatic
-- reply or out-of-office notice and not a duplicate (unclassified mail counts unless the
-- sender marked it automatic).
create function private.outreach_business_replied(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inbound_emails i
    where i.business_id = p_business_id and i.match_status = 'matched' and not i.is_test and i.duplicate_of is null
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office')
      and not (i.category is null and i.auto_submitted));
$$;

-- An order is the strongest reply.
create function private.outreach_business_ordered(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.review_orders o where o.business_id = p_business_id and not o.is_test);
$$;

-- Coarse checks for every active business in an audience, in one set-based query (used to
-- fill and append to a cycle's queue and by the planner). skip_reason null = queue it.
-- Order: no usable address, suppressed, excluded, replied, ordered.
create function private.outreach_classify(p_organisation_id uuid, p_audience jsonb)
returns table (business_id uuid, state text, skip_reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_states text[] := array(select jsonb_array_elements_text(coalesce(p_audience -> 'states', '[]'::jsonb)));
  v_industries text[] := array(select jsonb_array_elements_text(coalesce(p_audience -> 'industry_keys', '[]'::jsonb)));
  v_rs record;
begin
  select * into v_rs from private.outreach_rule_set(p_organisation_id);
  return query
  with
  b as (
    select b.id, b.state, b.industry_key, ' ' || b.normalised_name || ' ' as nm, b.website_domain
    from public.businesses b
    where b.organisation_id = p_organisation_id and b.status = 'active'
      and (cardinality(v_states) = 0 or b.state = any (v_states))
      and (cardinality(v_industries) = 0 or b.industry_key = any (v_industries))
  ),
  ct as (
    select c.business_id, c.value, c.created_at, c.id, (sa.id is not null or sd.id is not null) as suppressed
    from public.business_contacts c
    left join public.suppression_entries sa on sa.organisation_id = c.organisation_id and sa.removed_at is null
      and sa.kind = 'address' and sa.value = c.value
    left join public.suppression_entries sd on sd.organisation_id = c.organisation_id and sd.removed_at is null
      and sd.kind = 'domain' and sd.value = private.email_domain(c.value)
    where c.organisation_id = p_organisation_id and c.kind = 'email' and c.status = 'active' and not c.is_harvested
  ),
  cta as (
    select ct.business_id,
           (array_agg(ct.value order by ct.created_at, ct.id) filter (where not ct.suppressed))[1] as usable_value
    from ct group by ct.business_id
  ),
  rp as (
    select distinct i.business_id from public.inbound_emails i
    where i.organisation_id = p_organisation_id and i.business_id is not null and i.match_status = 'matched'
      and not i.is_test and i.duplicate_of is null
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office')
      and not (i.category is null and i.auto_submitted)
  ),
  od as (
    select distinct o.business_id from public.review_orders o where o.organisation_id = p_organisation_id and not o.is_test
  ),
  ch as (
    select b2.website_domain from public.businesses b2
    where v_rs.chain_min is not null and b2.organisation_id = p_organisation_id and b2.status = 'active'
      and b2.website_domain is not null
    group by b2.website_domain having count(*) >= v_rs.chain_min
  )
  select b.id, coalesce(b.state, ''),
    case
      when cta.business_id is null then 'no_email'
      when cta.usable_value is null then 'suppressed'
      when b.industry_key is not null and v_rs.industries ? b.industry_key then 'excluded:' || (v_rs.industries ->> b.industry_key)
      when v_rs.name_rx is not null and b.nm ~ v_rs.name_rx then 'excluded:' || (
        select g.e ->> 'reason' from jsonb_array_elements(v_rs.names) with ordinality g(e, o)
        where b.nm ~ (g.e ->> 'rx') order by g.o limit 1)
      when v_rs.domain_rx is not null and b.website_domain ~ v_rs.domain_rx then 'excluded:' || (
        select g.e ->> 'reason' from jsonb_array_elements(v_rs.domains) with ordinality g(e, o)
        where b.website_domain ~ (g.e ->> 'rx') order by g.o limit 1)
      when v_rs.domain_rx is not null and private.email_domain(cta.usable_value) ~ v_rs.domain_rx then 'excluded:' || (
        select g.e ->> 'reason' from jsonb_array_elements(v_rs.domains) with ordinality g(e, o)
        where private.email_domain(cta.usable_value) ~ (g.e ->> 'rx') order by g.o limit 1)
      when ch.website_domain is not null then 'excluded:' || v_rs.chain_reason
      when rp.business_id is not null then 'replied'
      when od.business_id is not null then 'ordered'
    end
  from b
  left join cta on cta.business_id = b.id
  left join ch on ch.website_domain = b.website_domain
  left join rp on rp.business_id = b.id
  left join od on od.business_id = b.id;
end;
$$;

-- The full check when a business is taken from the queue (§4), in the same order as the
-- fill: inactive, out of audience, no usable address, suppressed (or no consent for real
-- sending), excluded, replied, ordered, already in an active sequence or programme.
create function private.outreach_check_business(p_campaign_id uuid, p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_b public.businesses%rowtype;
  v_contact public.business_contacts%rowtype;
  v_reason text;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  select * into v_b from public.businesses b where b.id = p_business_id and b.organisation_id = v_c.organisation_id;
  if not found or v_b.status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'inactive');
  end if;
  if (jsonb_array_length(coalesce(v_c.audience -> 'states', '[]'::jsonb)) > 0
      and not coalesce(v_b.state in (select jsonb_array_elements_text(v_c.audience -> 'states')), false))
     or (jsonb_array_length(coalesce(v_c.audience -> 'industry_keys', '[]'::jsonb)) > 0
      and not coalesce(v_b.industry_key in (select jsonb_array_elements_text(v_c.audience -> 'industry_keys')), false)) then
    return jsonb_build_object('ok', false, 'reason', 'out_of_audience');
  end if;
  -- The address used is the earliest-added usable one, as for campaigns. In test mode consent
  -- is not checked (nothing reaches the business); real sending needs marketing eligibility.
  select c.* into v_contact from public.business_contacts c
  where c.business_id = v_b.id and c.kind = 'email'
    and case when v_c.test_mode then private.test_contact_usable(c.id)
             else private.marketing_eligibility(c.id) ->> 'status' = 'eligible' end
  order by c.created_at, c.id limit 1;
  if v_contact.id is null then
    if not exists (select 1 from public.business_contacts c
                   where c.business_id = v_b.id and c.kind = 'email' and c.status = 'active' and not c.is_harvested) then
      return jsonb_build_object('ok', false, 'reason', 'no_email');
    end if;
    if v_c.test_mode or not exists (
      select 1 from public.business_contacts c
      where c.business_id = v_b.id and c.kind = 'email' and c.status = 'active' and not c.is_harvested
        and (private.suppression_for(c.organisation_id, c.value)).id is null) then
      return jsonb_build_object('ok', false, 'reason', 'suppressed');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'ineligible');
  end if;
  v_reason := private.outreach_exclusion_reason(v_b.organisation_id, v_b.id, v_contact.value);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', 'excluded:' || v_reason);
  end if;
  if private.outreach_business_replied(v_b.id) then
    return jsonb_build_object('ok', false, 'reason', 'replied');
  end if;
  if private.outreach_business_ordered(v_b.id) then
    return jsonb_build_object('ok', false, 'reason', 'ordered');
  end if;
  if exists (select 1 from public.campaign_enrolments e where e.business_id = v_b.id and e.status = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'active_elsewhere');
  end if;
  return jsonb_build_object('ok', true, 'reason', null, 'contact_id', v_contact.id);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. The programme engine (all take p_now so tests control time)
-- -----------------------------------------------------------------------------
-- Today's cap: the lowest of the ramp level, the ceiling and the sending identity's cap.
-- The identity's warm-up and daily limit apply to email that really reaches prospects; a
-- simulated identity's own daily limit always applies (it limits all of its email).
create function private.outreach_day_cap(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_si public.sending_identities%rowtype;
  v_levels int[] := private.outreach_ramp_levels();
  v_mode text;
  v_tz text;
  v_level_cap int;
  v_identity int;
  v_cap int;
  v_limited text;
  v_hours int;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  -- The day is spread over the sending window (e.g. 9:00 to 12:00 is 3 hours).
  v_hours := greatest(v_c.send_window_end - v_c.send_window_start, 1);
  select o.execution_mode, coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_mode, v_tz
  from public.organisations o where o.id = v_c.organisation_id;
  select * into v_si from public.sending_identities s where s.id = v_c.sending_identity_id;
  v_level_cap := v_levels[least(greatest(v_c.ramp_level, 1), cardinality(v_levels))];
  if v_si.id is null then
    v_identity := 0;
  elsif v_si.is_synthetic then
    v_identity := v_si.daily_limit;
  elsif v_mode = 'live' and not v_c.test_mode then
    v_identity := private.identity_daily_cap(v_si, (p_now at time zone v_tz)::date);
  end if;
  v_cap := least(v_level_cap, v_c.daily_send_limit, coalesce(v_identity, 2147483647));
  v_limited := case
    when v_identity is not null and v_identity < least(v_level_cap, v_c.daily_send_limit) then
      case when v_si.id is not null and not v_si.is_synthetic and v_identity < v_si.daily_limit then 'identity_warmup'
           else 'identity_daily_limit' end
    when v_c.daily_send_limit <= v_level_cap then 'ceiling'
    else 'ramp' end;
  return jsonb_build_object(
    'level', v_c.ramp_level, 'level_cap', v_level_cap, 'ceiling', v_c.daily_send_limit, 'identity_cap', v_identity,
    'cap', v_cap, 'limited_by', v_limited, 'window_hours', v_hours, 'hourly_batch', ceil(v_cap::numeric / v_hours)::int);
end;
$$;

-- How many businesses to take now: the hourly batch is ceil(cap / window hours), spread over the
-- minutes left in the hour, and never more than today's cap.
create function private.outreach_plan(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_day jsonb := private.outreach_day_cap(p_campaign_id, p_now);
  v_tz text;
  v_today date;
  v_day_start timestamptz;
  v_hour_start timestamptz;
  v_business boolean;
  v_cap int := (v_day ->> 'cap')::int;
  v_batch int := (v_day ->> 'hourly_batch')::int;
  v_today_n int;
  v_hour_n int;
  v_sent int;
  v_minutes_left int;
  v_room int;
  v_take int := 0;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (p_now at time zone v_tz)::date;
  v_day_start := v_today::timestamp at time zone v_tz;
  v_hour_start := date_trunc('hour', p_now at time zone v_tz) at time zone v_tz;
  v_business := private.outreach_is_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays);
  select count(*) into v_today_n from public.campaign_enrolments e
  where e.campaign_id = v_c.id and e.enrolled_at >= v_day_start and e.enrolled_at < (v_today + 1)::timestamp at time zone v_tz;
  select count(*) into v_hour_n from public.campaign_enrolments e
  where e.campaign_id = v_c.id and e.enrolled_at >= v_hour_start and e.enrolled_at < v_hour_start + interval '1 hour';
  select count(*) into v_sent from public.email_messages m
  where m.campaign_id = v_c.id and m.sent_at >= v_day_start and m.sent_at < (v_today + 1)::timestamp at time zone v_tz;
  v_minutes_left := 60 - extract(minute from (p_now at time zone v_tz))::int;
  v_room := least(v_batch - v_hour_n, v_cap - v_today_n);
  if v_business and v_room > 0 then
    v_take := least(v_room, ceil(v_room::numeric / greatest(v_minutes_left, 1))::int);
  end if;
  return v_day || jsonb_build_object(
    'today', v_today, 'is_business_day', v_business, 'enrolled_today', v_today_n, 'enrolled_this_hour', v_hour_n,
    'sent_today', v_sent, 'take_now', v_take);
end;
$$;

-- Once per business day, before the first send: up, down or hold on the programme's own
-- email of the last 7 days. One outreach_ramp_log row per day.
create function private.outreach_evaluate_ramp(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_levels int[] := private.outreach_ramp_levels();
  v_tz text;
  v_today date;
  v_sent int;
  v_delivered int;
  v_bounced int;
  v_complained int;
  v_days_at int;
  v_first boolean;
  v_decision jsonb;
  v_level int;
  v_day jsonb;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' then
    return null;
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (p_now at time zone v_tz)::date;
  if not private.outreach_is_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays)
     or exists (select 1 from public.outreach_ramp_log l where l.campaign_id = v_c.id and l.day = v_today) then
    return null;
  end if;
  select count(*), count(*) filter (where m.delivered_at is not null),
         count(*) filter (where m.status = 'bounced' and m.bounce_type = 'hard'),
         count(*) filter (where m.complained_at is not null)
  into v_sent, v_delivered, v_bounced, v_complained
  from public.email_messages m
  where m.campaign_id = v_c.id and m.sent_at > p_now - interval '7 days' and m.sent_at <= p_now;
  v_first := not exists (select 1 from public.outreach_ramp_log l where l.campaign_id = v_c.id);
  select count(*) into v_days_at from public.outreach_ramp_log l
  where l.campaign_id = v_c.id and l.day >= coalesce(v_c.ramp_level_since, v_today) and l.day < v_today;
  if v_first then
    v_decision := jsonb_build_object('decision', 'start', 'level', v_c.ramp_level, 'reason', 'started');
  else
    v_decision := private.outreach_ramp_decision(
      v_c.ramp_level, v_days_at, v_sent, v_bounced, v_complained,
      v_levels[least(greatest(v_c.ramp_level, 1), cardinality(v_levels))] >= v_c.daily_send_limit);
  end if;
  v_level := (v_decision ->> 'level')::int;
  update public.email_campaigns set
    ramp_level = v_level,
    ramp_level_since = case when v_level <> v_c.ramp_level or ramp_level_since is null then v_today else ramp_level_since end
  where id = v_c.id;
  v_day := private.outreach_day_cap(v_c.id, p_now);
  insert into public.outreach_ramp_log (
    organisation_id, campaign_id, day, previous_level, level, level_cap, day_cap, limited_by, sent, delivered,
    hard_bounced, complained, bounce_bp, complaint_bp, decision, reason, evaluated_at
  ) values (
    v_c.organisation_id, v_c.id, v_today, v_c.ramp_level, v_level, (v_day ->> 'level_cap')::int, (v_day ->> 'cap')::int,
    v_day ->> 'limited_by', v_sent, v_delivered, v_bounced, v_complained,
    case when v_sent > 0 then floor(v_bounced * 10000.0 / v_sent)::int else 0 end,
    case when v_sent > 0 then floor(v_complained * 10000.0 / v_sent)::int else 0 end,
    v_decision ->> 'decision', v_decision ->> 'reason', p_now
  );
  if v_decision ->> 'decision' = 'down' then
    perform private.raise_exception_record(
      v_c.organisation_id, 'outreach.ramp', 'warning', left('Programme volume lowered: ' || v_c.name, 300),
      format('%s hard bounces and %s complaints from %s emails in the last 7 days. Today''s cap is %s. Check the list and the template.',
             v_bounced, v_complained, v_sent, v_day ->> 'cap'),
      jsonb_build_object('campaign_id', v_c.id, 'level', v_level, 'sent', v_sent, 'hard_bounced', v_bounced,
                         'complained', v_complained),
      'email_campaign', v_c.id, 'outreach_ramp_down:' || v_c.id::text || ':' || v_today::text, null
    );
  end if;
  return v_decision || jsonb_build_object('day', v_today, 'cap', (v_day ->> 'cap')::int);
end;
$$;

-- Starts the next cycle: fills its queue with every business in the audience, in one
-- INSERT ... SELECT (the coarse checks mark some skipped straight away).
create function private.outreach_start_cycle(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_tz text;
  v_today date;
  v_cycle int;
  v_queued int;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' then
    return null;
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (p_now at time zone v_tz)::date;
  v_cycle := v_c.current_cycle + 1;
  insert into public.outreach_cycles (campaign_id, cycle, organisation_id, started_at)
  values (v_c.id, v_cycle, v_c.organisation_id, p_now)
  on conflict (campaign_id, cycle) do nothing;
  insert into public.outreach_queue (campaign_id, cycle, business_id, organisation_id, state, position, status, skip_reason,
                                     added_at, decided_at)
  select v_c.id, v_cycle, x.business_id, v_c.organisation_id, x.state, random(),
         case when x.skip_reason is null then 'pending' else 'skipped' end, x.skip_reason, p_now,
         case when x.skip_reason is null then null else p_now end
  from private.outreach_classify(v_c.organisation_id, v_c.audience) x
  on conflict do nothing;
  get diagnostics v_queued = row_count;
  update public.email_campaigns set
    current_cycle = v_cycle, cycle_started_at = p_now, cycle_completed_at = null, next_cycle_on = null,
    cycle_spent_micros = 0, queue_appended_on = v_today, ramp_level_since = coalesce(ramp_level_since, v_today)
  where id = v_c.id;
  perform private.write_audit(
    v_c.organisation_id, 'system', null, 'email_campaign.cycle_started', 'email_campaign', v_c.id::text, null, null,
    jsonb_build_object('cycle', v_cycle, 'queued', v_queued), null, 'outreach'
  );
  return jsonb_build_object('cycle', v_cycle, 'queued', v_queued);
end;
$$;

-- Once a day during a cycle: appends businesses added to the CRM (or to the audience) since
-- the cycle started, and re-opens businesses skipped for having no address that have one now.
create function private.outreach_append(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_tz text;
  v_added int;
  v_reopened int;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' or v_c.current_cycle = 0 then
    return null;
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  with x as (
    select * from private.outreach_classify(v_c.organisation_id, v_c.audience)
  ),
  ins as (
    insert into public.outreach_queue (campaign_id, cycle, business_id, organisation_id, state, position, status, skip_reason,
                                       added_at, decided_at)
    select v_c.id, v_c.current_cycle, x.business_id, v_c.organisation_id, x.state, random(),
           case when x.skip_reason is null then 'pending' else 'skipped' end, x.skip_reason, p_now,
           case when x.skip_reason is null then null else p_now end
    from x
    on conflict do nothing
    returning 1
  ),
  upd as (
    update public.outreach_queue q set status = 'pending', skip_reason = null, decided_at = null
    from x
    where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle and q.business_id = x.business_id
      and q.status = 'skipped' and q.skip_reason = 'no_email' and x.skip_reason is null
    returning 1
  )
  select (select count(*) from ins), (select count(*) from upd) into v_added, v_reopened;
  update public.email_campaigns set queue_appended_on = (p_now at time zone v_tz)::date where id = v_c.id;
  return jsonb_build_object('added', v_added, 'reopened', v_reopened);
end;
$$;

-- Ends the cycle when no business is pending and none of its enrolments is still active.
create function private.outreach_finish_cycle_if_done(p_campaign_id uuid, p_now timestamptz default now())
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_tz text;
  v_today date;
  v_queued int;
  v_enrolled int;
  v_skipped int;
  v_sent int;
  v_by jsonb;
  v_next date;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' or v_c.current_cycle = 0 or v_c.cycle_completed_at is not null then
    return false;
  end if;
  if exists (select 1 from public.outreach_queue q
             where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle and q.status = 'pending')
     or exists (select 1 from public.campaign_enrolments e
                where e.campaign_id = v_c.id and e.status = 'active' and e.cycle = v_c.current_cycle) then
    return false;
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (p_now at time zone v_tz)::date;
  select count(*), count(*) filter (where q.status = 'enrolled'), count(*) filter (where q.status = 'skipped')
  into v_queued, v_enrolled, v_skipped
  from public.outreach_queue q where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle;
  select coalesce(jsonb_object_agg(x.skip_reason, x.n), '{}'::jsonb) into v_by
  from (select q.skip_reason, count(*) as n from public.outreach_queue q
        where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle and q.status = 'skipped' group by q.skip_reason) x;
  select count(*) into v_sent from public.email_messages m join public.campaign_enrolments e on e.id = m.enrolment_id
  where m.campaign_id = v_c.id and e.cycle = v_c.current_cycle and m.sent_at is not null;
  v_next := private.outreach_next_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays);
  update public.outreach_cycles set completed_at = p_now, queued = v_queued, enrolled = v_enrolled, skipped = v_skipped,
    sent = v_sent, skipped_by_reason = v_by
  where campaign_id = v_c.id and cycle = v_c.current_cycle;
  update public.email_campaigns set cycle_completed_at = p_now, next_cycle_on = v_next where id = v_c.id;
  perform private.write_audit(
    v_c.organisation_id, 'system', null, 'email_campaign.cycle_completed', 'email_campaign', v_c.id::text, null, null,
    jsonb_build_object('cycle', v_c.current_cycle, 'queued', v_queued, 'enrolled', v_enrolled, 'skipped', v_skipped,
                       'sent', v_sent, 'skipped_by_reason', v_by, 'next_cycle_on', v_next), null, 'outreach'
  );
  perform private.publish_event(
    v_c.organisation_id, 'email_campaign.cycle_completed', 'email_campaign', v_c.id,
    jsonb_build_object('cycle', v_c.current_cycle, 'queued', v_queued, 'enrolled', v_enrolled, 'skipped', v_skipped,
                       'sent', v_sent, 'next_cycle_on', v_next),
    'email_campaign.cycle_completed:' || v_c.id::text || ':' || v_c.current_cycle::text,
    'system', null, 'outreach', null, null, null, null, v_c.is_synthetic
  );
  return true;
end;
$$;

-- Takes the next pending businesses whose state's sending window is open now, re-checks
-- each and enrols it (one email, the template's newest approved version) or skips it.
create function private.outreach_take(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_step public.email_sequence_steps%rowtype;
  v_version public.email_template_versions%rowtype;
  v_plan jsonb;
  v_take int;
  v_org_tz text;
  v_open text[];
  v_q record;
  v_check jsonb;
  v_contact public.business_contacts%rowtype;
  v_syn boolean;
  v_conv uuid;
  v_conflict boolean;
  v_enr uuid;
  v_enrolled int := 0;
  v_skipped int := 0;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' or v_c.status <> 'active' or v_c.current_cycle = 0
     or v_c.cycle_completed_at is not null then
    return jsonb_build_object('enrolled', 0, 'skipped', 0);
  end if;
  v_plan := private.outreach_plan(v_c.id, p_now);
  v_take := (v_plan ->> 'take_now')::int;
  if v_take <= 0 then
    return jsonb_build_object('enrolled', 0, 'skipped', 0);
  end if;
  select * into v_step from public.email_sequence_steps s where s.campaign_id = v_c.id and s.step_number = 1;
  select v.* into v_version from public.email_template_versions v
  where v.template_id = coalesce(v_step.template_id, (select x.template_id from public.email_template_versions x
                                                       where x.id = v_step.template_version_id))
    and v.status = 'approved'
  order by v.version desc limit 1;
  if v_version.id is null then
    perform private.raise_exception_record(
      v_c.organisation_id, 'outreach.template', 'warning', left('Programme has no approved template: ' || v_c.name, 300),
      'Nothing is sent until a version of the programme''s template is approved.',
      jsonb_build_object('campaign_id', v_c.id), 'email_campaign', v_c.id,
      'outreach_no_template:' || v_c.id::text, null
    );
    return jsonb_build_object('enrolled', 0, 'skipped', 0, 'reason', 'template_unavailable');
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_org_tz from public.organisations o where o.id = v_c.organisation_id;
  -- States whose sending window is open now (holidays skipped as the campaign says).
  select coalesce(array_agg(x.code), '{}') into v_open
  from unnest(array['NSW', 'VIC', 'QLD', 'WA', 'SA', 'TAS', 'ACT', 'NT', '']) x(code)
  where private.next_send_window_for(v_c.organisation_id, nullif(x.code, ''), private.state_timezone(nullif(x.code, ''), v_org_tz),
                                     v_c.send_window_start, v_c.send_window_end, v_c.send_days, p_now, v_c.skip_public_holidays)
        <= p_now + interval '1 second';
  if cardinality(v_open) = 0 then
    return jsonb_build_object('enrolled', 0, 'skipped', 0, 'reason', 'windows_closed');
  end if;

  for v_q in
    select t.business_id from unnest(v_open) s(code)
    cross join lateral (
      select q.business_id, q.position from public.outreach_queue q
      where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle and q.status = 'pending' and q.state = s.code
      order by q.position limit v_take * 4 + 20
    ) t
    order by t.position
    limit v_take * 4 + 20
  loop
    exit when v_enrolled >= v_take;
    v_check := private.outreach_check_business(v_c.id, v_q.business_id);
    if not (v_check ->> 'ok')::boolean then
      update public.outreach_queue set status = 'skipped', skip_reason = v_check ->> 'reason', decided_at = p_now
      where campaign_id = v_c.id and cycle = v_c.current_cycle and business_id = v_q.business_id;
      v_skipped := v_skipped + 1;
      continue;
    end if;
    select * into v_contact from public.business_contacts c where c.id = (v_check ->> 'contact_id')::uuid;
    select b.is_synthetic into v_syn from public.businesses b where b.id = v_q.business_id;
    -- A test programme never reuses a conversation that carries real mail; a real one never uses a test conversation.
    v_conflict := null;
    select case when v_c.test_mode then exists (select 1 from public.email_messages m where m.conversation_id = cv.id and not m.is_test)
                else cv.is_test end
    into v_conflict
    from public.conversations cv
    where cv.organisation_id = v_c.organisation_id and cv.business_id = v_q.business_id and cv.contact_address = v_contact.value;
    if coalesce(v_conflict, false) then
      update public.outreach_queue set status = 'skipped', skip_reason = 'conversation_conflict', decided_at = p_now
      where campaign_id = v_c.id and cycle = v_c.current_cycle and business_id = v_q.business_id;
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_conv := private.ensure_conversation(v_c.organisation_id, v_q.business_id, v_contact.id, v_contact.value, null, v_syn);
    if v_c.test_mode then
      update public.conversations set is_test = true where id = v_conv and not is_test;
    end if;
    v_enr := null;
    insert into public.campaign_enrolments (organisation_id, campaign_id, business_id, opportunity_id, contact_id,
                                            conversation_id, is_synthetic, is_test, cycle, enrolled_at)
    values (v_c.organisation_id, v_c.id, v_q.business_id, null, v_contact.id, v_conv, v_syn, v_c.test_mode,
            v_c.current_cycle, p_now)
    on conflict do nothing
    returning id into v_enr;
    if v_enr is null then
      -- Already enrolled in this cycle, or another sequence started in between.
      if exists (select 1 from public.campaign_enrolments e
                 where e.campaign_id = v_c.id and e.business_id = v_q.business_id and e.cycle = v_c.current_cycle) then
        update public.outreach_queue set status = 'enrolled', decided_at = p_now
        where campaign_id = v_c.id and cycle = v_c.current_cycle and business_id = v_q.business_id;
      else
        update public.outreach_queue set status = 'skipped', skip_reason = 'active_elsewhere', decided_at = p_now
        where campaign_id = v_c.id and cycle = v_c.current_cycle and business_id = v_q.business_id;
        v_skipped := v_skipped + 1;
      end if;
      continue;
    end if;
    insert into public.email_messages (
      organisation_id, kind, campaign_id, enrolment_id, step_number, conversation_id, business_id, contact_id,
      sending_identity_id, template_version_id, to_address, to_name, send_after, idempotency_key, is_synthetic, is_test
    ) values (
      v_c.organisation_id, 'campaign', v_c.id, v_enr, 1, v_conv, v_q.business_id, v_contact.id,
      v_c.sending_identity_id, v_version.id, v_contact.value, v_contact.display_name, p_now,
      'campaign:' || v_c.id::text || ':' || v_q.business_id::text || ':' || v_contact.id::text || ':1:cycle'
        || v_c.current_cycle::text,
      v_syn, v_c.test_mode
    )
    on conflict do nothing;
    update public.outreach_queue set status = 'enrolled', decided_at = p_now
    where campaign_id = v_c.id and cycle = v_c.current_cycle and business_id = v_q.business_id;
    v_enrolled := v_enrolled + 1;
  end loop;
  return jsonb_build_object('enrolled', v_enrolled, 'skipped', v_skipped);
end;
$$;

-- One scheduler pass for an active programme: start or continue the cycle, evaluate the
-- ramp once a day, take this minute's businesses, and end the cycle when it is done.
create function private.schedule_programme(p_campaign_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_tz text;
  v_today date;
  v_started jsonb;
  v_take jsonb;
  v_done boolean := false;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.kind <> 'programme' or v_c.status <> 'active' then
    return jsonb_build_object('enrolled', 0);
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (p_now at time zone v_tz)::date;
  if v_c.current_cycle = 0 then
    v_started := private.outreach_start_cycle(v_c.id, p_now);
  elsif v_c.cycle_completed_at is not null then
    if v_c.next_cycle_on is not null and v_today >= v_c.next_cycle_on
       and private.outreach_is_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays) then
      v_started := private.outreach_start_cycle(v_c.id, p_now);
    end if;
  elsif coalesce(v_c.queue_appended_on, '-infinity'::date) < v_today then
    perform private.outreach_append(v_c.id, p_now);
  end if;
  perform private.outreach_evaluate_ramp(v_c.id, p_now);
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  if v_c.cycle_completed_at is null then
    v_take := private.outreach_take(v_c.id, p_now);
    v_done := private.outreach_finish_cycle_if_done(v_c.id, p_now);
  end if;
  return jsonb_build_object('enrolled', coalesce((v_take ->> 'enrolled')::int, 0),
                            'skipped', coalesce((v_take ->> 'skipped')::int, 0),
                            'cycle_started', v_started is not null, 'cycle_completed', v_done);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Replaced functions (copied from their latest definitions; changes marked)
-- -----------------------------------------------------------------------------

-- 20261216000700's scheduler, now taking p_now (default now()) and running programmes.
-- Sequences: unchanged except that candidates without a usable contact, or whose
-- conversation the campaign may not use, are filtered out before the 200-row limit
-- (they used to take the limit forever and stall enrolment).
drop function private.schedule_email_work();
create function private.schedule_email_work(p_now timestamptz default now())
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
  v_r jsonb;
  v_org uuid;
begin
  for v_c in
    select * from public.email_campaigns c where c.status = 'active'
      and cardinality(private.blocking_controls(c.organisation_id, array['all_automation', 'outbound_email'])) = 0
    order by c.activated_at
    for update skip locked
  loop
    -- Outreach programme (20261217000100).
    if v_c.kind = 'programme' then
      v_r := private.schedule_programme(v_c.id, p_now);
      v_enrolled := v_enrolled + coalesce((v_r ->> 'enrolled')::int, 0);
      continue;
    end if;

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
      select o.id as opportunity_id, b.id as business_id, b.is_synthetic, ct.id as contact_id
      from public.opportunities o
      join public.businesses b on b.id = o.business_id
      -- Changed (20261217000100): only candidates with a usable contact whose conversation
      -- this campaign may use, so the limit below never fills with unusable ones.
      cross join lateral (
        select c.id, c.value from public.business_contacts c
        where c.business_id = b.id and c.kind = 'email'
          and case when v_c.test_mode then private.test_contact_usable(c.id)
                   else private.marketing_eligibility(c.id) ->> 'status' = 'eligible' end
        order by c.created_at, c.id limit 1
      ) ct
      where o.organisation_id = v_c.organisation_id and o.status = 'qualified' and o.compliance_status = 'eligible'
        and b.status = 'active'
        and (jsonb_array_length(coalesce(v_c.audience -> 'states', '[]'::jsonb)) = 0
             or b.state in (select jsonb_array_elements_text(v_c.audience -> 'states')))
        and (jsonb_array_length(coalesce(v_c.audience -> 'industry_keys', '[]'::jsonb)) = 0
             or b.industry_key in (select jsonb_array_elements_text(v_c.audience -> 'industry_keys')))
        and (v_c.audience ->> 'min_score' is null or o.score >= (v_c.audience ->> 'min_score')::numeric)
        and not exists (select 1 from public.campaign_enrolments e where e.campaign_id = v_c.id and e.business_id = b.id)
        and not exists (select 1 from public.campaign_enrolments e where e.business_id = b.id and e.status = 'active')
        and not exists (
          select 1 from public.conversations cv
          where cv.organisation_id = v_c.organisation_id and cv.business_id = b.id and cv.contact_address = ct.value
            and case when v_c.test_mode then exists (select 1 from public.email_messages m
                                                      where m.conversation_id = cv.id and not m.is_test)
                     else cv.is_test end)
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

  -- Exclusion rule match counts, one stale organisation per run (programme organisations only).
  select r.organisation_id into v_org from public.outreach_exclusion_rules r
  where r.active and (r.counted_at is null or r.counted_at < now() - interval '1 day')
    and exists (select 1 from public.email_campaigns c where c.organisation_id = r.organisation_id and c.kind = 'programme')
  limit 1;
  if v_org is not null then
    perform private.outreach_refresh_rule_counts(v_org);
  end if;

  -- Queue send jobs for due messages that have none (a lost job is picked up again).
  for v_m in
    select m.id from public.email_messages m
    join public.conversations cv on cv.id = m.conversation_id
    where m.status = 'queued' and m.send_after <= p_now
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
    where m.status = 'queued' and m.kind = 'test' and m.send_after <= p_now and m.current_job_id is null
    limit 50
    for update skip locked
  loop
    perform private.enqueue_email_send(v_m.id, 'test');
    v_queued := v_queued + 1;
  end loop;
  return jsonb_build_object('enrolled', v_enrolled, 'queued', v_queued);
end;
$$;

-- 20261216000700's gate. Changes (20261217000100), marked below:
--   * programmes: no opportunity check; exclusions re-checked; a retired template version is
--     replaced by the template's newest approved one; the day's cap is the ramp's; pacing gap
--     least(identity gap, 8 h / cap) with jitter up to a third; domain limit at least a quarter
--     of the hourly batch; budget per cycle; at most 20 really sent to the test inbox a day;
--     never sent unless a test.
--   * a real identity's warm-up, daily cap, pacing and domain limit apply to, and count, only
--     email that really leaves through it (send mode 'live'); the warm-up starts and the daily
--     cap counts only with email to prospects (not test email). Simulated identities keep
--     their own limits as before.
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
  -- Outreach programme (20261217000100).
  v_programme boolean := false;
  v_day jsonb;
  v_day_cap int;
  v_today_start timestamptz;
  v_real boolean;
  v_prospect boolean;
  v_gap int;
  v_jitter int;
  v_domain_limit int;
  v_excluded text;
  v_latest public.email_template_versions%rowtype;
  v_programmes uuid[];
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
  v_today_start := date_trunc('day', now() at time zone v_org_tz) at time zone v_org_tz;
  select * into v_si from public.sending_identities s where s.id = v_m.sending_identity_id;
  select * into v_b from public.businesses b where b.id = v_m.business_id;
  if v_m.conversation_id is not null then
    select * into v_cv from public.conversations c where c.id = v_m.conversation_id;
  end if;

  -- Campaign and sequence state.
  if v_m.kind = 'campaign' then
    select * into v_c from public.email_campaigns c where c.id = v_m.campaign_id;
    select * into v_e from public.campaign_enrolments e where e.id = v_m.enrolment_id;
    v_programme := v_c.kind = 'programme';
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
  -- Changed (20261217000100): a programme sends only test email until the go-live gates are met.
  if v_programme and not v_test then
    return private.hold_email_message(v_m.id, 'Programmes send only to the test inbox until the go-live gates are met.', 1440);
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
    if v_programme then
      -- Changed (20261217000100): a programme has no opportunity; the business must still
      -- be active and not excluded now.
      if v_b.status is distinct from 'active' then
        perform private.stop_enrolment(v_e.id, 'ineligible', 'automation', v_job.locked_by);
        return jsonb_build_object('action', 'skip', 'reason', 'ineligible');
      end if;
      v_excluded := private.outreach_exclusion_reason(v_m.organisation_id, v_m.business_id, v_m.to_address);
      if v_excluded is not null then
        perform private.stop_enrolment(v_e.id, 'ineligible', 'automation', v_job.locked_by);
        return jsonb_build_object('action', 'skip', 'reason', 'excluded', 'detail', v_excluded);
      end if;
    else
      select * into v_o from public.opportunities o where o.id = v_e.opportunity_id;
      if v_o.id is null or v_o.status <> 'qualified' or v_o.compliance_status <> 'eligible' or v_b.status <> 'active' then
        perform private.stop_enrolment(v_e.id, 'opportunity_closed', 'automation', v_job.locked_by);
        return jsonb_build_object('action', 'skip', 'reason', 'opportunity_closed');
      end if;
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
      -- Changed (20261217000100): a programme follows its template's newest approved version.
      if v_programme then
        select v.* into v_latest from public.email_template_versions v
        where v.template_id = v_v.template_id and v.status = 'approved' order by v.version desc limit 1;
      end if;
      if v_latest.id is not null then
        update public.email_messages set template_version_id = v_latest.id where id = v_m.id;
        v_v := v_latest;
      else
        perform private.stop_enrolment(v_e.id, 'template_unavailable', 'automation', v_job.locked_by);
        return private.block_email_message(v_m.id, 'template_unavailable', 'The template version is no longer approved.', v_job.locked_by);
      end if;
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
    -- Changed (20261217000100): a programme's daily cap is today's ramp cap.
    if v_programme then
      v_day := private.outreach_day_cap(v_c.id, now());
      v_day_cap := (v_day ->> 'cap')::int;
    else
      v_day_cap := v_c.daily_send_limit;
    end if;
    -- Changed (20261217000100): email being sent right now counts too, so concurrent workers
    -- cannot pass the limit together.
    select (select count(*) from public.email_messages m where m.campaign_id = v_c.id and m.sent_at >= v_today_start)
         + (select count(*) from public.email_messages m where m.campaign_id = v_c.id and m.status = 'sending')
    into v_count;
    if v_count >= v_day_cap then
      return jsonb_build_object('action', 'defer', 'reason', 'campaign_daily_limit', 'delay_seconds', 3600,
                                'message', case when v_programme then 'Today''s cap for the programme was reached.'
                                                else 'The campaign''s daily limit was reached.' end);
    end if;
  end if;

  -- Real email while the organisation is in simulation: only a test message,
  -- only to the test inbox, only with the owner's switch on and a real identity.
  -- (Decided before the identity's limits since 20261217000100: those apply to real email only.)
  v_send_mode := case
    when v_mode = 'live' then 'live'
    when v_test and coalesce(v_policy.test_inbox_live, false) and not v_si.is_synthetic and not v_m.is_synthetic
         and v_to = v_policy.test_inbox_address then 'live'
    else 'simulation' end;
  -- Changed (20261217000100): at most 20 programme emails a day really reach the test inbox;
  -- the rest are simulated, so the owner's mailbox is not flooded.
  if v_programme and v_test and v_send_mode = 'live' then
    perform 1 from public.outreach_policies p where p.organisation_id = v_m.organisation_id for update;
    v_programmes := array(select c.id from public.email_campaigns c
                          where c.organisation_id = v_m.organisation_id and c.kind = 'programme');
    select (select count(*) from public.email_messages m
            where m.campaign_id = any (v_programmes) and m.sent_at >= v_today_start and m.is_test and m.send_mode = 'live')
         + (select count(*) from public.email_messages m
            where m.campaign_id = any (v_programmes) and m.status = 'sending' and m.is_test and m.send_mode = 'live')
    into v_count;
    if v_count >= private.outreach_test_inbox_live_cap() then
      v_send_mode := 'simulation';
    end if;
  end if;

  -- Serialise the identity's sends so the limits and the pacing below hold
  -- under concurrent workers.
  select * into v_si from public.sending_identities s where s.id = v_si.id for update;
  v_real := not v_si.is_synthetic and v_send_mode = 'live';
  v_prospect := v_real and not v_test;
  if v_si.is_synthetic then
    -- Simulated identities keep only their own limits, counting all of their email.
    select count(*) into v_count from public.email_messages m
    where m.sending_identity_id = v_si.id and m.sent_at >= v_today_start;
    if v_count >= v_si.daily_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'identity_daily_limit', 'delay_seconds', 3600,
                                'message', 'The sending identity''s daily limit was reached.');
    end if;
    select count(*) into v_count from public.email_messages m
    where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 minute';
    if v_count >= v_si.per_minute_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'identity_rate_limit', 'delay_seconds', 60,
                                'message', 'The sending identity''s per-minute limit was reached.');
    end if;
  elsif v_real then
    -- Changed (20261217000100): a real identity's limits count only email that really left it.
    -- Warm-up and the daily limit protect the domain's reputation with prospects.
    if v_prospect then
      v_cap := private.identity_daily_cap(v_si, (now() at time zone v_org_tz)::date);
      select count(*) into v_count from public.email_messages m
      where m.sending_identity_id = v_si.id and m.sent_at >= v_today_start and not m.is_test
        and m.provider_key is distinct from 'simulated';
      if v_count >= v_cap then
        if v_cap < v_si.daily_limit then
          return jsonb_build_object('action', 'defer', 'reason', 'identity_warmup_limit', 'delay_seconds', 3600,
                                    'message', format('The sending identity is warming up: today''s limit is %s.', v_cap));
        end if;
        return jsonb_build_object('action', 'defer', 'reason', 'identity_daily_limit', 'delay_seconds', 3600,
                                  'message', 'The sending identity''s daily limit was reached.');
      end if;
    end if;
    select count(*) into v_count from public.email_messages m
    where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 minute' and m.provider_key is distinct from 'simulated';
    if v_count >= v_si.per_minute_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'identity_rate_limit', 'delay_seconds', 60,
                                'message', 'The sending identity''s per-minute limit was reached.');
    end if;
    -- Pacing: a minimum gap between emails from the identity, plus jitter, so the
    -- day's mail goes out evenly rather than in bursts. A programme's gap fits its
    -- day's cap into its sending window, with jitter up to a third of the gap.
    v_gap := v_si.min_gap_seconds;
    if v_programme then
      v_gap := least(v_gap, floor(3600.0 * (v_day ->> 'window_hours')::int / greatest(v_day_cap, 1))::int);
      v_jitter := floor(random() * (greatest(v_gap, 3) / 3.0))::int;
    else
      v_jitter := floor(random() * 30)::int;
    end if;
    v_last := greatest(v_si.last_send_started_at,
                       (select max(m.sent_at) from public.email_messages m
                        where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 hour'
                          and m.provider_key is distinct from 'simulated'));
    if v_gap > 0 and v_last is not null and v_last > now() - make_interval(secs => v_gap) then
      return jsonb_build_object('action', 'defer', 'reason', 'identity_pacing',
        'delay_seconds', greatest(5, ceil(v_gap - extract(epoch from (now() - v_last)))::int + v_jitter),
        'message', 'Spacing emails from this identity.');
    end if;
    -- At most per_domain_hourly_limit emails an hour to one receiving domain (for a
    -- programme, at least a quarter of its hourly batch: many businesses share Gmail).
    v_domain_limit := v_si.per_domain_hourly_limit;
    if v_programme then
      v_domain_limit := greatest(v_domain_limit, ceil((v_day ->> 'hourly_batch')::int / 4.0)::int);
    end if;
    select count(*) into v_count from public.email_messages m
    where m.sending_identity_id = v_si.id and m.sent_at > now() - interval '1 hour'
      and m.provider_key is distinct from 'simulated'
      and private.email_domain(coalesce(m.test_inbox_address, m.to_address)) = private.email_domain(v_to);
    if v_count >= v_domain_limit then
      return jsonb_build_object('action', 'defer', 'reason', 'recipient_domain_limit', 'delay_seconds', 900 + floor(random() * 300)::int,
                                'message', 'The hourly limit for this receiving domain was reached.');
    end if;
  end if;
  -- A simulated message through a real identity never reaches a mailbox provider: none of
  -- the identity's limits apply to it, and it does not count toward them.

  -- Campaign budget: never raised automatically. A programme's budget is per cycle.
  -- Changed (20261217000100): email being sent right now is counted at its cost, so
  -- concurrent workers cannot overspend together.
  if v_m.kind = 'campaign' then
    if v_programme then
      select c.cycle_spent_micros into v_spent from public.email_campaigns c where c.id = v_c.id;
    else
      select coalesce(sum(m.cost_micros), 0) into v_spent from public.email_messages m where m.campaign_id = v_c.id;
    end if;
    v_spent := v_spent + v_si.cost_micros_per_email
      * (select count(*) from public.email_messages m where m.campaign_id = v_c.id and m.status = 'sending');
    if v_spent + v_si.cost_micros_per_email > v_c.budget_micros then
      perform private.pause_campaign(v_c.id, 'budget_exhausted',
        case when v_programme then 'The programme spent its budget for this cycle. Raising it needs approval.'
             else 'The campaign spent its budget. Raising it needs approval.' end);
      return private.hold_email_message(v_m.id, 'Campaign budget exhausted.', 60);
    end if;
  end if;

  update public.email_messages set status = 'sending', current_job_id = p_job_id, waiting_reason = null,
    test_inbox_address = case when v_test then v_to end, send_mode = v_send_mode
  where id = v_m.id;
  update public.sending_identities set
    last_send_started_at = case when is_synthetic or v_real then now() else last_send_started_at end,
    warmup_started_on = case when v_prospect then coalesce(warmup_started_on, (now() at time zone v_org_tz)::date)
                             else warmup_started_on end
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

-- 20261216000700's record, plus a programme's per-cycle spend.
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
    -- Changed (20261217000100): a programme's budget counts the current cycle's email.
    if v_cost > 0 then
      update public.email_campaigns c set cycle_spent_micros = c.cycle_spent_micros + v_cost
      where c.id = v_m.campaign_id and c.kind = 'programme' and c.current_cycle = v_e.cycle;
    end if;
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

-- 20261216000200's reputation counts. Changed (20261217000100): for a real identity only
-- email that really left to a prospect counts (not simulated, not test); a simulated
-- identity counts all of its email as before.
create or replace function private.identity_reputation(p_identity_id uuid, p_days int)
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
  join public.sending_identities s on s.id = m.sending_identity_id
  where m.sending_identity_id = p_identity_id and m.sent_at > now() - make_interval(days => p_days)
    and (s.is_synthetic or (m.provider_key is distinct from 'simulated' and not m.is_test));
$$;

-- Changed (20261217000100): simulated and test email never trigger the guard.
create or replace function private.email_reputation_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.sending_identity_id is not null and not new.is_synthetic and not new.is_test
     and new.provider_key is distinct from 'simulated'
     and new.status in ('bounced', 'complained') and old.status is distinct from new.status then
    perform private.check_identity_reputation(new.sending_identity_id);
  end if;
  return null;
end;
$$;

-- A real identity's warm-up clock started by simulated or test email (before this fix) starts
-- again with its first real email to a prospect.
update public.sending_identities s set warmup_started_on = null
where not s.is_synthetic and s.warmup_started_on is not null
  and not exists (select 1 from public.email_messages m
                  where m.sending_identity_id = s.id and m.sent_at is not null and not m.is_test
                    and m.provider_key is distinct from 'simulated');

-- 20261216000200's deliverability page. Changed (20261217000100): a real identity's
-- "sent today" counts only email that really left to prospects, like its cap.
create or replace function public.get_deliverability(p_organisation_id uuid)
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
                       where m.sending_identity_id = s.id and m.sent_at >= v_today::timestamp at time zone v_tz
                         and (s.is_synthetic or (not m.is_test and m.provider_key is distinct from 'simulated'))),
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

-- 20261216000700's material hash. Changed (20261217000100): a programme adds its kind and
-- the ramp, and its step is its template (it follows the newest approved version), so a new
-- version of the same template needs no new approval. Sequences hash as before.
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
    'steps', (select coalesce(jsonb_agg(
                       case when c.kind = 'programme' and s.follow_latest
                            then jsonb_build_array(s.step_number, s.template_id, s.delay_days, 'latest')
                            else jsonb_build_array(s.step_number, s.template_version_id, s.delay_days) end
                       order by s.step_number), '[]'::jsonb)
              from public.email_sequence_steps s where s.campaign_id = c.id)
  -- Added only when not the default, so campaigns approved before keep their hash.
  ) || case when c.test_mode then '{}'::jsonb else jsonb_build_object('test_mode', false) end
    || case when c.skip_public_holidays then '{}'::jsonb else jsonb_build_object('skip_public_holidays', false) end
    || case when c.kind = 'programme' then jsonb_build_object('kind', 'programme', 'ramp', to_jsonb(private.outreach_ramp_levels()))
            else '{}'::jsonb end
  )::text, 'UTF8')), 'hex')
  from public.email_campaigns c where c.id = p_campaign_id;
$$;

-- 20261216000700's upsert. Changed (20261217000100): 'kind' (sequence or programme, fixed
-- once created). A programme has exactly one step naming a template (initial outreach, with
-- an approved version) that follows its newest approved version; no minimum score; a default
-- ceiling of 2,000 a day; and test mode only.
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
  -- 20261217000100
  v_kind text;
  v_template uuid;
begin
  if p_campaign is null or jsonb_typeof(p_campaign) <> 'object' then
    raise exception 'The campaign is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_campaign) k;
  if not (v_keys <@ array['name', 'description', 'sending_identity_id', 'audience', 'daily_send_limit', 'max_recipients',
                          'budget_micros', 'send_window_start', 'send_window_end', 'send_days', 'steps',
                          'test_mode', 'skip_public_holidays', 'kind']) then
    raise exception 'The campaign has unknown fields.' using errcode = '22023';
  end if;
  if (p_campaign ? 'test_mode' and jsonb_typeof(p_campaign -> 'test_mode') <> 'boolean')
     or (p_campaign ? 'skip_public_holidays' and jsonb_typeof(p_campaign -> 'skip_public_holidays') <> 'boolean') then
    raise exception 'Test mode and public holidays are yes or no.' using errcode = '22023';
  end if;
  if p_campaign ? 'kind' and (jsonb_typeof(p_campaign -> 'kind') <> 'string'
                              or p_campaign ->> 'kind' not in ('sequence', 'programme')) then
    raise exception 'A campaign is a sequence or a programme.' using errcode = '22023';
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
    v_kind := v_before.kind;
    if p_campaign ? 'kind' and p_campaign ->> 'kind' <> v_kind then
      raise exception 'A campaign''s kind cannot change. Create a new campaign instead.' using errcode = '23514';
    end if;
    v_hash_before := private.campaign_material_hash(p_campaign_id);
  else
    v_kind := coalesce(p_campaign ->> 'kind', 'sequence');
  end if;

  -- Programmes (20261217000100).
  if v_kind = 'programme' then
    if p_campaign ? 'test_mode' and not (p_campaign ->> 'test_mode')::boolean then
      raise exception 'Programmes send only to the test inbox until the go-live gates are met (legal basis decided, sending domain warmed, tracking decided and a migration that allows real programmes; docs/OUTREACH_PROGRAMME.md §10).'
        using errcode = '23514';
    end if;
    -- Business-day mornings only (also a table constraint).
    if coalesce((p_campaign ->> 'send_window_end')::int, 12) > 12
       or coalesce((p_campaign ->> 'send_window_start')::int, 9) >= coalesce((p_campaign ->> 'send_window_end')::int, 12) then
      raise exception 'Programme email goes out in the morning: the sending window must end by 12:00 and start before it ends.'
        using errcode = '22023';
    end if;
    if p_campaign ? 'send_days' and exists (
         select 1 from jsonb_array_elements_text(p_campaign -> 'send_days') d(x) where d.x::int not between 1 and 5) then
      raise exception 'Programme email goes out on working days only: Monday to Friday.' using errcode = '22023';
    end if;
    if p_campaign ? 'skip_public_holidays' and not (p_campaign ->> 'skip_public_holidays')::boolean then
      raise exception 'Programme email never goes out on a public holiday in the business''s state.' using errcode = '22023';
    end if;
    if v_audience ? 'min_score' and v_audience -> 'min_score' <> 'null'::jsonb then
      raise exception 'A programme has no minimum score: it reaches every active business in its audience.' using errcode = '22023';
    end if;
    if p_campaign ? 'steps' and jsonb_array_length(p_campaign -> 'steps') <> 1 then
      raise exception 'A programme sends one email: choose its template.' using errcode = '22023';
    end if;
  end if;

  begin
    if p_campaign_id is null then
      insert into public.email_campaigns (
        organisation_id, name, description, sending_identity_id, audience, daily_send_limit, max_recipients,
        budget_micros, send_window_start, send_window_end, send_days, is_synthetic, created_by,
        test_mode, skip_public_holidays, kind
      ) values (
        p_organisation_id, private.cfg_text(p_campaign, 'name', 'Name', 120, true),
        private.cfg_text(p_campaign, 'description', 'Description', 1000, false), v_identity, v_audience,
        coalesce((p_campaign ->> 'daily_send_limit')::int, case when v_kind = 'programme' then 2000 else 50 end),
        -- A programme is not limited by a number of businesses.
        case when v_kind = 'programme' then 100000 else coalesce((p_campaign ->> 'max_recipients')::int, 100) end,
        coalesce((p_campaign ->> 'budget_micros')::bigint, 1000000),
        coalesce((p_campaign ->> 'send_window_start')::int, 9),
        -- Programme email goes out in the morning (owner decision 2026-12-17).
        coalesce((p_campaign ->> 'send_window_end')::int, case when v_kind = 'programme' then 12 else 17 end),
        coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p_campaign -> 'send_days') x),
                 array[1, 2, 3, 4, 5]),
        coalesce((select s.is_synthetic from public.sending_identities s where s.id = v_identity), false), v_user,
        coalesce((p_campaign ->> 'test_mode')::boolean, true),
        coalesce((p_campaign ->> 'skip_public_holidays')::boolean, true),
        v_kind
      )
      returning id into v_id;
    else
      update public.email_campaigns set
        name = private.cfg_text(p_campaign, 'name', 'Name', 120, true),
        description = private.cfg_text(p_campaign, 'description', 'Description', 1000, false),
        sending_identity_id = v_identity, audience = v_audience,
        daily_send_limit = coalesce((p_campaign ->> 'daily_send_limit')::int, daily_send_limit),
        max_recipients = case when v_kind = 'programme' then max_recipients
                              else coalesce((p_campaign ->> 'max_recipients')::int, max_recipients) end,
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
      if v_kind = 'programme' then
        -- The step names a template; each email uses its newest approved version.
        v_template := coalesce(private.try_uuid(v_step ->> 'template_id'),
                               (select v.template_id from public.email_template_versions v
                                where v.id = private.try_uuid(v_step ->> 'template_version_id')
                                  and v.organisation_id = p_organisation_id));
        select v.id into v_vid from public.email_template_versions v
        join public.email_templates t on t.id = v.template_id
        where v.template_id = v_template and t.organisation_id = p_organisation_id and t.category = 'initial_outreach'
          and v.status = 'approved'
        order by v.version desc limit 1;
        if v_vid is null then
          raise exception 'Choose an initial-outreach template with an approved version.' using errcode = '22023';
        end if;
        insert into public.email_sequence_steps (organisation_id, campaign_id, step_number, template_version_id, delay_days,
                                                 template_id, follow_latest)
        values (p_organisation_id, v_id, 1, v_vid, 0, v_template, true);
        continue;
      end if;
      v_vid := private.try_uuid(v_step ->> 'template_version_id');
      if v_vid is null or not exists (
        select 1 from public.email_template_versions v join public.email_templates t on t.id = v.template_id
        where v.id = v_vid and v.organisation_id = p_organisation_id and v.status = 'approved'
          and t.category = case when v_n = 1 then 'initial_outreach' else 'follow_up' end) then
        raise exception 'Step %: choose an approved % template version.', v_n,
          case when v_n = 1 then 'initial outreach' else 'follow-up' end using errcode = '22023';
      end if;
      begin
        insert into public.email_sequence_steps (organisation_id, campaign_id, step_number, template_version_id, delay_days,
                                                 template_id)
        values (p_organisation_id, v_id, v_n, v_vid, case when v_n = 1 then 0 else (v_step ->> 'delay_days')::int end,
                (select v.template_id from public.email_template_versions v where v.id = v_vid));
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

-- 20261211001200's status RPC. Changed (20261217000100): a programme's step needs an
-- approved version of its template (not of the version it was saved with), and a programme
-- is never submitted, approved or activated unless it is a test programme.
create or replace function public.set_email_campaign_status(p_campaign_id uuid, p_action text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_next text;
  v_hash text;
  v_e uuid;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  if p_action in ('approve', 'reject') then
    v_user := private.require_permission(v_c.organisation_id, 'campaigns.approve');
  elsif p_action in ('submit', 'activate', 'pause', 'resume', 'cancel') then
    v_user := private.require_permission(v_c.organisation_id, 'campaigns.manage');
  else
    raise exception 'Unknown campaign action.' using errcode = '22023';
  end if;
  if p_action in ('reject', 'pause', 'cancel') and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  v_hash := private.campaign_material_hash(v_c.id);

  if p_action in ('submit', 'approve', 'activate', 'resume') then
    if v_c.sending_identity_id is null
       or (select s.status from public.sending_identities s where s.id = v_c.sending_identity_id) <> 'approved' then
      raise exception 'The campaign needs an approved sending identity.' using errcode = '23514';
    end if;
    if not exists (select 1 from public.email_sequence_steps s where s.campaign_id = v_c.id) then
      raise exception 'Add at least one step to the sequence.' using errcode = '23514';
    end if;
    if exists (select 1 from public.email_sequence_steps s join public.email_template_versions v on v.id = s.template_version_id
               where s.campaign_id = v_c.id and not s.follow_latest and v.status <> 'approved') then
      raise exception 'Every step must use an approved template version.' using errcode = '23514';
    end if;
    if exists (select 1 from public.email_sequence_steps s
               where s.campaign_id = v_c.id and s.follow_latest
                 and not exists (select 1 from public.email_template_versions v
                                 where v.template_id = s.template_id and v.status = 'approved')) then
      raise exception 'The programme''s template has no approved version.' using errcode = '23514';
    end if;
    if v_c.kind = 'programme' and not v_c.test_mode then
      raise exception 'Programmes send only to the test inbox until the go-live gates are met.' using errcode = '23514';
    end if;
  end if;

  v_next := case p_action
    when 'submit' then 'pending_approval' when 'approve' then 'approved' when 'reject' then 'draft'
    when 'activate' then 'active' when 'pause' then 'paused' when 'resume' then 'active' else 'cancelled' end;
  if p_action = 'approve' and v_c.created_by is not distinct from v_user and v_c.submitted_by is not distinct from v_user
     and exists (select 1 from public.memberships m where m.organisation_id = v_c.organisation_id
                 and m.status = 'active' and m.profile_id <> v_user
                 and exists (select 1 from public.role_permissions rp where rp.role_key = m.role_key
                             and rp.permission_key = 'campaigns.approve')) then
    raise exception 'Another approver must approve a campaign you created and submitted.' using errcode = '23514';
  end if;
  if p_action = 'resume' and v_c.approval_hash is distinct from v_hash then
    raise exception 'The campaign changed since it was approved; submit it for approval again.' using errcode = '23514';
  end if;

  update public.email_campaigns set
    status = v_next,
    submitted_by = case when p_action = 'submit' then v_user else submitted_by end,
    submitted_at = case when p_action = 'submit' then now() else submitted_at end,
    approved_by = case when p_action = 'approve' then v_user when p_action = 'reject' then null else approved_by end,
    approved_at = case when p_action = 'approve' then now() when p_action = 'reject' then null else approved_at end,
    approval_hash = case when p_action = 'approve' then v_hash when p_action = 'reject' then null else approval_hash end,
    activated_at = case when p_action = 'activate' then coalesce(activated_at, now()) else activated_at end,
    pause_reason = case when p_action = 'pause' then 'staff' when p_action = 'resume' then null else pause_reason end,
    status_note = coalesce(v_reason, case when p_action in ('approve', 'activate', 'resume') then null else status_note end)
  where id = v_c.id;

  if p_action = 'cancel' then
    for v_e in select e.id from public.campaign_enrolments e where e.campaign_id = v_c.id and e.status = 'active' loop
      perform private.stop_enrolment(v_e, 'campaign_cancelled', 'user', v_user::text);
    end loop;
  end if;

  perform private.write_audit(
    v_c.organisation_id, 'user', v_user::text, 'campaign.' || p_action, 'email_campaign', v_c.id::text, v_reason,
    jsonb_build_object('status', v_c.status), jsonb_build_object('status', v_next, 'approval_hash', v_hash), null, 'outreach'
  );
  perform private.publish_event(
    v_c.organisation_id, 'campaign.changed', 'email_campaign', v_c.id,
    jsonb_build_object('change', case p_action when 'submit' then 'submitted' when 'approve' then 'approved'
                                               when 'reject' then 'sent_back' when 'activate' then 'activated'
                                               when 'pause' then 'paused' when 'resume' then 'resumed' else 'cancelled' end,
                       'status', v_next, 'reason', case when p_action = 'pause' then 'staff' end),
    'campaign.changed:' || v_c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'outreach', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

-- 20261211001500's organisation defaults, plus the outreach exclusion rules.
create or replace function private.seed_organisation_defaults()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.automation_controls (organisation_id, control_key, is_paused, reason)
  select new.id, t.key, t.default_paused,
         case when t.default_paused then 'Paused by default until an administrator activates it.' end
  from public.automation_control_types t
  on conflict do nothing;
  perform private.seed_mock_provider(new.id);
  perform private.seed_scoring_model(new.id);
  perform private.seed_pricing(new.id);
  perform private.seed_outreach_exclusions(new.id);
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Staff RPCs
-- -----------------------------------------------------------------------------
-- Everything the programme page shows.
create function public.get_outreach_programme(p_campaign_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_tz text;
  v_today date;
  v_plan jsonb;
  v_levels int[] := private.outreach_ramp_levels();
  v_step public.email_sequence_steps%rowtype;
  v_template public.email_templates%rowtype;
  v_latest public.email_template_versions%rowtype;
  v_queue jsonb;
  v_pending int := 0;
  v_health jsonb;
  v_log jsonb;
  v_by_cycle jsonb;
  v_by_version jsonb;
  v_days_at int;
  v_evaluated boolean;
  v_next_eval date;
  v_live_today int := 0;
  v_policy public.outreach_policies%rowtype;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  if not found then
    raise exception 'Programme not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_c.organisation_id, 'campaigns.read');
  if v_c.kind <> 'programme' then
    raise exception 'This campaign is not a programme.' using errcode = '22023';
  end if;
  select coalesce(nullif(o.timezone, ''), 'Australia/Sydney') into v_tz from public.organisations o where o.id = v_c.organisation_id;
  v_today := (now() at time zone v_tz)::date;
  v_plan := private.outreach_plan(v_c.id, now());

  select * into v_step from public.email_sequence_steps s where s.campaign_id = v_c.id and s.step_number = 1;
  select * into v_template from public.email_templates t where t.id = v_step.template_id;
  select v.* into v_latest from public.email_template_versions v
  where v.template_id = v_step.template_id and v.status = 'approved' order by v.version desc limit 1;

  -- The current cycle's queue.
  select jsonb_build_object(
           'total', count(*), 'pending', count(*) filter (where q.status = 'pending'),
           'enrolled', count(*) filter (where q.status = 'enrolled'), 'skipped', count(*) filter (where q.status = 'skipped')),
         count(*) filter (where q.status = 'pending')
  into v_queue, v_pending
  from public.outreach_queue q where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle;
  v_queue := v_queue || jsonb_build_object('by_reason', coalesce((
    select jsonb_agg(jsonb_build_object('reason', x.skip_reason, 'count', x.n) order by x.n desc, x.skip_reason)
    from (select q.skip_reason, count(*) as n from public.outreach_queue q
          where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle and q.status = 'skipped' group by q.skip_reason) x
  ), '[]'::jsonb));

  -- Health of the programme's own email over 7 days.
  select jsonb_build_object(
    'sent', count(*), 'delivered', count(*) filter (where m.delivered_at is not null),
    'hard_bounced', count(*) filter (where m.status = 'bounced' and m.bounce_type = 'hard'),
    'complained', count(*) filter (where m.complained_at is not null),
    'bounce_bp', case when count(*) > 0
                      then floor(count(*) filter (where m.status = 'bounced' and m.bounce_type = 'hard') * 10000.0 / count(*))::int
                      else 0 end,
    'complaint_bp', case when count(*) > 0
                         then floor(count(*) filter (where m.complained_at is not null) * 10000.0 / count(*))::int else 0 end)
  into v_health
  from public.email_messages m where m.campaign_id = v_c.id and m.sent_at > now() - interval '7 days';

  select coalesce(jsonb_agg(jsonb_build_object(
           'day', l.day, 'previous_level', l.previous_level, 'level', l.level, 'level_cap', l.level_cap, 'day_cap', l.day_cap,
           'limited_by', l.limited_by, 'sent', l.sent, 'delivered', l.delivered, 'hard_bounced', l.hard_bounced,
           'complained', l.complained, 'bounce_bp', l.bounce_bp, 'complaint_bp', l.complaint_bp,
           'decision', l.decision, 'reason', l.reason) order by l.day desc), '[]'::jsonb)
  into v_log
  from (select * from public.outreach_ramp_log l where l.campaign_id = v_c.id order by l.day desc limit 30) l;
  v_evaluated := exists (select 1 from public.outreach_ramp_log l where l.campaign_id = v_c.id and l.day = v_today);
  v_next_eval := case
    when not v_evaluated and private.outreach_is_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays)
      then v_today
    else private.outreach_next_business_day(v_c.organisation_id, v_today, v_c.send_days, v_c.skip_public_holidays) end;
  select count(*) into v_days_at from public.outreach_ramp_log l
  where l.campaign_id = v_c.id and l.day >= coalesce(v_c.ramp_level_since, v_today) and l.day < v_today;

  -- Funnel per cycle and per template version. Visits and orders within 30 days of the
  -- business's programme email are credited to it; a test email counts test visits and orders.
  with msgs as (
    select m.id, m.business_id, m.conversation_id, m.template_version_id, m.status, m.sent_at, m.delivered_at,
           m.bounce_type, m.complained_at, m.first_opened_at, m.first_clicked_at, m.is_test, e.cycle
    from public.email_messages m join public.campaign_enrolments e on e.id = m.enrolment_id
    where m.campaign_id = v_c.id and m.kind = 'campaign'
  ),
  vis as (
    select distinct m.id from msgs m join public.order_page_visits v on v.business_id = m.business_id
    where m.sent_at is not null and v.source = 'email' and v.first_seen_at >= m.sent_at
      and v.first_seen_at < m.sent_at + interval '30 days' and (m.is_test or not v.is_test)
  ),
  rep as (
    select distinct m.id from msgs m join public.inbound_emails i on i.conversation_id = m.conversation_id
    where m.sent_at is not null and i.received_at >= m.sent_at and i.match_status = 'matched' and i.duplicate_of is null
      and coalesce(i.category, '') not in ('automatic_reply', 'out_of_office') and not (i.category is null and i.auto_submitted)
  ),
  ord as (
    select distinct m.id from msgs m join public.review_orders o on o.business_id = m.business_id
    where m.sent_at is not null and o.created_at >= m.sent_at and o.created_at < m.sent_at + interval '30 days'
      and (m.is_test or not o.is_test)
  ),
  f as (
    select m.*, vis.id is not null as visited, rep.id is not null as replied, ord.id is not null as ordered
    from msgs m left join vis on vis.id = m.id left join rep on rep.id = m.id left join ord on ord.id = m.id
  ),
  qc as (
    select oc.cycle, oc.queued, oc.skipped from public.outreach_cycles oc
    where oc.campaign_id = v_c.id and oc.cycle <> v_c.current_cycle and oc.completed_at is not null
    union all
    select q.cycle, count(*)::int, (count(*) filter (where q.status = 'skipped'))::int from public.outreach_queue q
    where q.campaign_id = v_c.id and q.cycle = v_c.current_cycle group by q.cycle
  ),
  agg as (
    select f.cycle, f.template_version_id,
           count(*) as enrolled, count(*) filter (where f.sent_at is not null) as sent,
           count(*) filter (where f.delivered_at is not null) as delivered,
           count(*) filter (where f.bounce_type = 'hard') as bounced,
           count(*) filter (where f.complained_at is not null) as complained,
           count(*) filter (where f.first_opened_at is not null) as opened,
           count(*) filter (where f.first_clicked_at is not null) as clicked,
           count(*) filter (where f.visited) as visited, count(*) filter (where f.replied) as replied,
           count(*) filter (where f.ordered) as ordered
    from f group by f.cycle, f.template_version_id
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object(
              'cycle', c.cycle, 'queued', coalesce(qc.queued, 0), 'skipped', coalesce(qc.skipped, 0),
              'enrolled', coalesce(a.enrolled, 0), 'sent', coalesce(a.sent, 0), 'delivered', coalesce(a.delivered, 0),
              'bounced', coalesce(a.bounced, 0), 'complained', coalesce(a.complained, 0), 'opened', coalesce(a.opened, 0),
              'clicked', coalesce(a.clicked, 0), 'visited', coalesce(a.visited, 0), 'replied', coalesce(a.replied, 0),
              'ordered', coalesce(a.ordered, 0)) order by c.cycle desc), '[]'::jsonb)
     from (select qc.cycle from qc union select agg.cycle from agg) c
     left join qc on qc.cycle = c.cycle
     left join (select agg.cycle, sum(agg.enrolled)::int as enrolled, sum(agg.sent)::int as sent, sum(agg.delivered)::int as delivered,
                       sum(agg.bounced)::int as bounced, sum(agg.complained)::int as complained, sum(agg.opened)::int as opened,
                       sum(agg.clicked)::int as clicked, sum(agg.visited)::int as visited, sum(agg.replied)::int as replied,
                       sum(agg.ordered)::int as ordered
                from agg group by agg.cycle) a on a.cycle = c.cycle),
    (select coalesce(jsonb_agg(jsonb_build_object(
              'template_version_id', a.template_version_id, 'version', v.version, 'status', v.status,
              'enrolled', a.enrolled, 'sent', a.sent, 'delivered', a.delivered, 'bounced', a.bounced, 'complained', a.complained,
              'opened', a.opened, 'clicked', a.clicked, 'visited', a.visited, 'replied', a.replied, 'ordered', a.ordered)
              order by v.version desc), '[]'::jsonb)
     from (select agg.template_version_id, sum(agg.enrolled)::int as enrolled, sum(agg.sent)::int as sent,
                  sum(agg.delivered)::int as delivered, sum(agg.bounced)::int as bounced, sum(agg.complained)::int as complained,
                  sum(agg.opened)::int as opened, sum(agg.clicked)::int as clicked, sum(agg.visited)::int as visited,
                  sum(agg.replied)::int as replied, sum(agg.ordered)::int as ordered
           from agg group by agg.template_version_id) a
     join public.email_template_versions v on v.id = a.template_version_id)
  into v_by_cycle, v_by_version;

  if v_c.test_mode then
    select * into v_policy from public.outreach_policies p where p.organisation_id = v_c.organisation_id;
    select count(*) into v_live_today from public.email_messages m
    join public.email_campaigns c on c.id = m.campaign_id
    where c.organisation_id = v_c.organisation_id and c.kind = 'programme' and m.is_test and m.send_mode = 'live'
      and m.sent_at >= v_today::timestamp at time zone v_tz;
  end if;

  return jsonb_build_object(
    'campaign_id', v_c.id, 'status', v_c.status, 'test_mode', v_c.test_mode,
    'cycle', jsonb_build_object('current', v_c.current_cycle, 'started_at', v_c.cycle_started_at,
                                'completed_at', v_c.cycle_completed_at, 'next_cycle_on', v_c.next_cycle_on),
    'template', jsonb_build_object('template_id', v_step.template_id, 'name', v_template.name,
                                   'latest_version_id', v_latest.id, 'latest_version', v_latest.version),
    'queue', v_queue,
    'today', jsonb_build_object(
      'date', v_today, 'is_business_day', (v_plan ->> 'is_business_day')::boolean,
      'level', (v_plan ->> 'level')::int, 'level_cap', (v_plan ->> 'level_cap')::int, 'ceiling', (v_plan ->> 'ceiling')::int,
      'identity_cap', (v_plan ->> 'identity_cap')::int, 'cap', (v_plan ->> 'cap')::int, 'limited_by', v_plan ->> 'limited_by',
      'hourly_batch', (v_plan ->> 'hourly_batch')::int, 'enrolled', (v_plan ->> 'enrolled_today')::int,
      'enrolled_this_hour', (v_plan ->> 'enrolled_this_hour')::int, 'sent', (v_plan ->> 'sent_today')::int),
    'ramp', jsonb_build_object('level', v_c.ramp_level, 'levels', to_jsonb(v_levels), 'level_since', v_c.ramp_level_since,
                               'evaluated_today', v_evaluated, 'next_evaluation_on', v_next_eval, 'log', v_log),
    'health', v_health,
    'budget', jsonb_build_object('budget_micros', v_c.budget_micros, 'cycle_spent_micros', v_c.cycle_spent_micros),
    'test_inbox', jsonb_build_object('live', coalesce(v_policy.test_inbox_live, false), 'live_today', v_live_today,
                                     'live_cap', private.outreach_test_inbox_live_cap()),
    'funnel', jsonb_build_object('by_cycle', v_by_cycle, 'by_version', v_by_version),
    'projection', jsonb_build_object(
      'remaining', v_pending,
      'business_days', private.outreach_project_days(v_pending, v_c.ramp_level, v_days_at, v_c.daily_send_limit,
                                                     (v_plan ->> 'identity_cap')::int))
  );
end;
$$;

-- The planner, before a programme is created: audience size, the businesses skipped by
-- reason, and the projected length of a cycle at the ramp.
create function public.preview_outreach_programme(
  p_organisation_id uuid, p_audience jsonb, p_daily_send_limit int, p_sending_identity_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_audience jsonb := coalesce(p_audience, '{}'::jsonb);
  v_si public.sending_identities%rowtype;
  v_identity_cap int;
  v_total int;
  v_eligible int;
  v_skipped jsonb;
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  if jsonb_typeof(v_audience) <> 'object'
     or exists (select 1 from jsonb_object_keys(v_audience) k where k not in ('states', 'industry_keys'))
     or jsonb_typeof(coalesce(v_audience -> 'states', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(v_audience -> 'industry_keys', '[]'::jsonb)) <> 'array'
     or exists (select 1 from jsonb_array_elements_text(coalesce(v_audience -> 'states', '[]'::jsonb)) x
                where not exists (select 1 from public.au_states s where s.code = x))
     or exists (select 1 from jsonb_array_elements_text(coalesce(v_audience -> 'industry_keys', '[]'::jsonb)) x
                where not exists (select 1 from public.industries i where i.key = x)) then
    raise exception 'The audience is not valid (known states and industries).' using errcode = '22023';
  end if;
  if p_daily_send_limit is null or p_daily_send_limit not between 1 and 5000 then
    raise exception 'The ceiling is 1 to 5,000 emails a day.' using errcode = '22023';
  end if;
  if p_sending_identity_id is not null then
    select * into v_si from public.sending_identities s
    where s.id = p_sending_identity_id and s.organisation_id = p_organisation_id;
    if v_si.is_synthetic then
      v_identity_cap := v_si.daily_limit;
    end if;
  end if;
  select coalesce(sum(x.n), 0)::int, coalesce(sum(x.n) filter (where x.skip_reason is null), 0)::int,
         coalesce(jsonb_agg(jsonb_build_object('reason', x.skip_reason, 'count', x.n) order by x.n desc, x.skip_reason)
                  filter (where x.skip_reason is not null), '[]'::jsonb)
  into v_total, v_eligible, v_skipped
  from (select c.skip_reason, count(*)::int as n from private.outreach_classify(p_organisation_id, v_audience) c
        group by c.skip_reason) x;
  return jsonb_build_object(
    'audience', v_total, 'eligible', v_eligible, 'skipped', v_skipped,
    'ceiling', p_daily_send_limit, 'identity_cap', v_identity_cap,
    'first_day_cap', least((private.outreach_ramp_levels())[1], p_daily_send_limit, coalesce(v_identity_cap, 2147483647)),
    'projected_business_days', private.outreach_project_days(v_eligible, 1, 0, p_daily_send_limit, v_identity_cap)
  );
end;
$$;

create function public.list_outreach_exclusion_rules(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'kind', r.kind, 'value', r.value, 'reason_key', r.reason_key, 'label', r.label, 'active', r.active,
      'match_count', r.match_count, 'counted_at', r.counted_at, 'created_at', r.created_at, 'updated_at', r.updated_at)
      order by r.active desc, coalesce(array_position(array['law_firm', 'government', 'education', 'enterprise', 'chain'], r.reason_key), 99),
               r.label, r.kind, r.value)
    from public.outreach_exclusion_rules r where r.organisation_id = p_organisation_id
  ), '[]'::jsonb);
end;
$$;

create function public.add_outreach_exclusion_rule(p_organisation_id uuid, p_rule jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'campaigns.manage');
  v_kind text := p_rule ->> 'kind';
  v_raw text := btrim(coalesce(p_rule ->> 'value', ''));
  v_value text;
  v_reason text := lower(btrim(coalesce(p_rule ->> 'reason_key', '')));
  v_label text := nullif(btrim(coalesce(p_rule ->> 'label', '')), '');
  v_existing public.outreach_exclusion_rules%rowtype;
  v_id uuid;
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_rule) k where k not in ('kind', 'value', 'reason_key', 'label')) then
    raise exception 'The rule has unknown fields.' using errcode = '22023';
  end if;
  if v_kind is null or v_kind not in ('industry', 'name_keyword', 'domain', 'domain_suffix', 'chain') then
    raise exception 'Choose what the rule matches: industry, name, domain, domain ending or chain.' using errcode = '22023';
  end if;
  if v_reason !~ '^[a-z][a-z_]{1,39}$' then
    raise exception 'Give the reason as a short key such as law_firm or enterprise.' using errcode = '22023';
  end if;
  v_value := case v_kind
    when 'industry' then lower(v_raw)
    when 'name_keyword' then private.normalise_business_name(v_raw)
    when 'domain' then regexp_replace(regexp_replace(lower(v_raw), '^.*@', ''), '^(https?://)?(www\.)?', '')
    when 'domain_suffix' then regexp_replace(lower(v_raw), '^[.@]+', '')
    else v_raw end;
  if v_kind = 'industry' and not exists (select 1 from public.industries i where i.key = v_value) then
    raise exception 'Unknown industry.' using errcode = '22023';
  elsif v_kind = 'name_keyword' and (v_value !~ '^[a-z0-9]+( [a-z0-9]+)*$' or char_length(v_value) not between 2 and 80) then
    raise exception 'Enter a word or phrase of 2 to 80 letters or digits.' using errcode = '22023';
  elsif v_kind in ('domain', 'domain_suffix')
        and v_value !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' then
    raise exception 'Enter a domain such as example.com.au (a domain ending needs a dot, such as gov.au).' using errcode = '22023';
  elsif v_kind = 'chain' and not (case when v_value ~ '^[0-9]{1,4}$' then v_value::int between 2 and 1000 else false end) then
    raise exception 'A chain is a website shared by 2 to 1,000 businesses.' using errcode = '22023';
  end if;
  v_label := coalesce(v_label, v_raw);
  if char_length(v_label) not between 2 and 120 then
    raise exception 'Give the rule a label of 2 to 120 characters.' using errcode = '22023';
  end if;
  select * into v_existing from public.outreach_exclusion_rules r
  where r.organisation_id = p_organisation_id and r.kind = v_kind and r.value = v_value;
  if found then
    raise exception '%', case when v_existing.active then 'That rule already exists.'
                              else 'That rule exists but is off; turn it on instead.' end using errcode = '23505';
  end if;
  insert into public.outreach_exclusion_rules (organisation_id, kind, value, reason_key, label, created_by)
  values (p_organisation_id, v_kind, v_value, v_reason, v_label, v_user)
  returning id into v_id;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'outreach.exclusion_rule_added', 'outreach_exclusion_rule', v_id::text, null, null,
    jsonb_build_object('kind', v_kind, 'value', v_value, 'reason_key', v_reason, 'label', v_label), null, 'outreach'
  );
  perform private.publish_event(
    p_organisation_id, 'outreach.exclusion_rule_changed', 'outreach_exclusion_rule', v_id,
    jsonb_build_object('change', 'added', 'kind', v_kind, 'reason_key', v_reason, 'active', true),
    'outreach.exclusion_rule_changed:' || v_id::text || ':added', 'user', v_user::text, 'outreach', null, null, null, null, false
  );
  return v_id;
end;
$$;

create function public.set_outreach_exclusion_rule_active(p_rule_id uuid, p_active boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_r public.outreach_exclusion_rules%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into v_r from public.outreach_exclusion_rules r where r.id = p_rule_id for update;
  if not found then
    raise exception 'Exclusion rule not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_r.organisation_id, 'campaigns.manage');
  if p_active is null then
    raise exception 'Choose whether the rule is on.' using errcode = '22023';
  end if;
  -- Turning a rule off lets those businesses be emailed: say why.
  if not p_active and (v_reason is null or char_length(v_reason) not between 5 and 500) then
    raise exception 'Give a reason of 5 to 500 characters for turning the rule off.' using errcode = '22023';
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    raise exception 'Keep the reason under 500 characters.' using errcode = '22023';
  end if;
  if v_r.active = p_active then
    return;
  end if;
  update public.outreach_exclusion_rules set active = p_active, match_count = null, counted_at = null where id = v_r.id;
  perform private.write_audit(
    v_r.organisation_id, 'user', v_user::text,
    case when p_active then 'outreach.exclusion_rule_activated' else 'outreach.exclusion_rule_deactivated' end,
    'outreach_exclusion_rule', v_r.id::text, v_reason, jsonb_build_object('active', v_r.active),
    jsonb_build_object('active', p_active), null, 'outreach'
  );
  perform private.publish_event(
    v_r.organisation_id, 'outreach.exclusion_rule_changed', 'outreach_exclusion_rule', v_r.id,
    jsonb_build_object('change', case when p_active then 'activated' else 'deactivated' end, 'kind', v_r.kind,
                       'reason_key', v_r.reason_key, 'active', p_active),
    'outreach.exclusion_rule_changed:' || v_r.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'outreach', null, null, null, null, false
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Events
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('email_campaign.cycle_completed', 1, 'email_campaign',
   'A programme finished a cycle: every business in its queue was emailed or skipped. The next cycle starts on the next business day.', true),
  ('outreach.exclusion_rule_changed', 1, 'outreach_exclusion_rule',
   'An outreach exclusion rule was added, turned on or turned off.', true);

-- -----------------------------------------------------------------------------
-- 9. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.outreach_exclusion_rules enable row level security;
alter table public.outreach_queue enable row level security;
alter table public.outreach_cycles enable row level security;
alter table public.outreach_ramp_log enable row level security;

create policy outreach_exclusion_rules_read on public.outreach_exclusion_rules
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy outreach_queue_read on public.outreach_queue
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy outreach_cycles_read on public.outreach_cycles
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy outreach_ramp_log_read on public.outreach_ramp_log
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));

grant select on public.outreach_exclusion_rules, public.outreach_queue, public.outreach_cycles, public.outreach_ramp_log
  to authenticated;
grant all on public.outreach_exclusion_rules, public.outreach_queue, public.outreach_cycles, public.outreach_ramp_log
  to service_role;

revoke execute on function
  private.outreach_ramp_levels(),
  private.outreach_test_inbox_live_cap(),
  private.outreach_ramp_decision(int, int, int, int, int, boolean),
  private.outreach_project_days(int, int, int, int, int),
  private.outreach_is_business_day(uuid, date, int[], boolean),
  private.outreach_next_business_day(uuid, date, int[], boolean),
  private.seed_outreach_exclusions(uuid),
  private.outreach_rule_set(uuid),
  private.outreach_exclusion_reason(uuid, uuid, text),
  private.outreach_refresh_rule_counts(uuid),
  private.outreach_business_replied(uuid),
  private.outreach_business_ordered(uuid),
  private.outreach_classify(uuid, jsonb),
  private.outreach_check_business(uuid, uuid),
  private.outreach_day_cap(uuid, timestamptz),
  private.outreach_plan(uuid, timestamptz),
  private.outreach_evaluate_ramp(uuid, timestamptz),
  private.outreach_start_cycle(uuid, timestamptz),
  private.outreach_append(uuid, timestamptz),
  private.outreach_finish_cycle_if_done(uuid, timestamptz),
  private.outreach_take(uuid, timestamptz),
  private.schedule_programme(uuid, timestamptz),
  private.schedule_email_work(timestamptz)
from public, anon, authenticated;

revoke execute on function
  public.get_outreach_programme(uuid),
  public.preview_outreach_programme(uuid, jsonb, int, uuid),
  public.list_outreach_exclusion_rules(uuid),
  public.add_outreach_exclusion_rule(uuid, jsonb),
  public.set_outreach_exclusion_rule_active(uuid, boolean, text)
from public, anon;

grant execute on function
  public.get_outreach_programme(uuid),
  public.preview_outreach_programme(uuid, jsonb, int, uuid),
  public.list_outreach_exclusion_rules(uuid),
  public.add_outreach_exclusion_rule(uuid, jsonb),
  public.set_outreach_exclusion_rule_active(uuid, boolean, text)
to authenticated;
