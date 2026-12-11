-- =============================================================================
-- Phase 4 (2 of 3): templates, sending identities, campaigns, sequences and
-- the outbound send queue (specification §9, §10; EMAIL_ENGINE.md §2, §4).
--
--   riq-email-scheduler (every minute)
--     -> enrol qualified, compliance-eligible businesses with an eligible
--        contact into active campaigns (one active sequence per business)
--     -> queue email.send jobs for due messages
--   email.send (one message per job)
--     -> email_send_begin: the pre-send gate, in this order: message and
--        campaign state, sending identity, conversation takeover, marketing
--        eligibility (re-checked now), opportunity still qualified and
--        eligible, sending window, rate limits, campaign budget
--     -> render (TypeScript; a missing required variable blocks the send)
--     -> provider (simulated; no live adapter exists)
--     -> email_send_record: content, Message-ID, cost, next step, email.sent
--
--   The first activation of a campaign needs campaigns.approve. A material
--   change (identity, audience, steps, limits, budget, window) after approval
--   returns it to pending_approval. Templates are versioned; only approved
--   versions are sent, and approved versions never change.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and settings
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('templates.read', 'outreach', 'View email templates and their versions.', false),
  ('templates.manage', 'outreach', 'Write email template drafts, submit them for review and send test emails.', false),
  ('templates.approve', 'outreach', 'Approve or retire email template versions (approved content can be sent).', true),
  ('campaigns.read', 'outreach', 'View campaigns, sequences, recipients, the email queue and delivery figures.', false),
  ('campaigns.manage', 'outreach', 'Create and edit campaigns, submit them for approval, and activate, pause or cancel them.', false),
  ('campaigns.approve', 'outreach', 'Approve campaigns for sending (required before first activation and after material changes).', true),
  ('email.settings', 'outreach', 'Manage sending identities.', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin')
  and p.key in ('templates.read', 'templates.manage', 'templates.approve', 'campaigns.read', 'campaigns.manage',
                'campaigns.approve', 'email.settings');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'templates.read'), ('operations', 'templates.manage'),
  ('operations', 'campaigns.read'), ('operations', 'campaigns.manage'),
  ('sales', 'templates.read'), ('sales', 'templates.manage'),
  ('sales', 'campaigns.read'), ('sales', 'campaigns.manage'),
  ('finance', 'campaigns.read'),
  ('analyst', 'templates.read'), ('analyst', 'campaigns.read');

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('email.auto_reply_pause_days', 'Days a sequence waits after an automatic reply or out-of-office (1–30).', 'number', '7'),
  ('email.simulation', 'Simulated email outcomes (rates 0–1): delivery, hard_bounce, soft_bounce, complaint, reply.', 'object',
   '{"hard_bounce_rate": 0.03, "soft_bounce_rate": 0.02, "complaint_rate": 0.01, "reply_rate": 0.25}');

-- -----------------------------------------------------------------------------
-- 2. Reference functions
-- -----------------------------------------------------------------------------
create function private.email_template_categories()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['initial_outreach', 'follow_up', 'positive_reply_response', 'information_request', 'price_quotation',
               'negotiation', 'agreement_confirmation', 'authorisation_request', 'evidence_request', 'case_submitted',
               'case_progress_update', 'successful_outcome', 'unsuccessful_outcome', 'payment_request',
               'payment_reminder', 'payment_confirmation', 'thank_you'];
$$;

-- Mirror of TEMPLATE_VARIABLES in src/lib/email/variables.ts (parity-tested).
create function private.email_template_variables()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['business_name', 'contact_name', 'business_location', 'business_category', 'verified_review_reference',
               'review_assessment', 'eligible_review_count', 'quoted_price', 'agreed_price', 'successful_review_count',
               'invoice_number', 'invoice_amount', 'payment_due_date', 'bank_name', 'account_name', 'bsb',
               'account_number', 'payment_reference', 'company_name', 'sender_name', 'unsubscribe_url'];
$$;

create function private.state_timezone(p_state text, p_fallback text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_state
    when 'NSW' then 'Australia/Sydney' when 'ACT' then 'Australia/Sydney' when 'VIC' then 'Australia/Melbourne'
    when 'TAS' then 'Australia/Hobart' when 'QLD' then 'Australia/Brisbane' when 'SA' then 'Australia/Adelaide'
    when 'NT' then 'Australia/Darwin' when 'WA' then 'Australia/Perth'
    else coalesce(nullif(p_fallback, ''), 'Australia/Sydney') end;
$$;

-- The first moment at or after p_from inside the window (local hours [start, end) on the given ISO weekdays).
create function private.next_send_window(p_tz text, p_start int, p_end int, p_days int[], p_from timestamptz)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_local timestamp := p_from at time zone p_tz;
  v_day date;
  v_candidate timestamp;
begin
  for i in 0..8 loop
    v_day := (v_local::date) + i;
    continue when not (extract(isodow from v_day)::int = any (p_days));
    v_candidate := greatest(v_local, v_day + make_interval(hours => p_start));
    if v_candidate < v_day + make_interval(hours => p_end) then
      return v_candidate at time zone p_tz;
    end if;
  end loop;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Sending identities
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'sending_identity',
  'Approved sender addresses. Traffic is never moved to another identity or domain to get around deliverability problems.',
  array['pending_verification'],
  array['retired'],
  array[
    ['pending_verification', 'approved'], ['pending_verification', 'retired'],
    ['approved', 'suspended'], ['approved', 'retired'],
    ['suspended', 'approved'], ['suspended', 'retired']
  ]
);

create table public.sending_identities (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  label text not null check (char_length(label) between 2 and 120),
  from_name text not null check (char_length(from_name) between 1 and 120),
  from_address text not null check (from_address = private.normalise_email(from_address)),
  reply_domain text not null check (reply_domain ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'),
  provider_key text not null check (provider_key in ('simulated', 'resend')),
  -- Sender identification (Spam Act): who is sending and how to contact them.
  company_name text not null check (char_length(company_name) between 2 and 200),
  company_abn text check (company_abn is null or private.is_valid_abn(company_abn)),
  postal_address text not null check (char_length(postal_address) between 10 and 300),
  daily_limit int not null default 200 check (daily_limit between 1 and 10000),
  per_minute_limit int not null default 10 check (per_minute_limit between 1 and 120),
  cost_micros_per_email bigint not null default 1000 check (cost_micros_per_email between 0 and 1000000),
  -- Set by provider domain verification (none is connected yet); required for real providers.
  spf_verified boolean not null default false,
  dkim_verified boolean not null default false,
  dmarc_verified boolean not null default false,
  status text not null default 'pending_verification',
  status_reason text check (status_reason is null or char_length(status_reason) <= 500),
  is_synthetic boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, from_address),
  -- The simulated provider may only use reserved example domains, so nothing it produces can pass for real mail.
  check (provider_key <> 'simulated' or (
    private.email_domain(from_address) ~ '(^|\.)(example\.(com|net|org)|example|test|invalid)$'
    and reply_domain ~ '(^|\.)(example\.(com|net|org)|example|test|invalid)$')),
  check ((provider_key = 'simulated') = is_synthetic)
);

create trigger sending_identities_state_machine
  before insert or update of status on public.sending_identities
  for each row execute function private.enforce_state_machine('sending_identity');
create trigger sending_identities_set_updated_at
  before update on public.sending_identities
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Templates and immutable approved versions
-- -----------------------------------------------------------------------------
create table public.email_templates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  category text not null check (category = any (private.email_template_categories())),
  name text not null check (char_length(name) between 3 and 120),
  description text check (description is null or char_length(description) <= 500),
  -- Commercial messages carry the sender identification and unsubscribe footer and need consent.
  is_commercial boolean not null default true,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name)
);

create trigger email_templates_set_updated_at
  before update on public.email_templates
  for each row execute function private.set_updated_at();

select private.define_state_machine(
  'email_template_version',
  'Template versions: drafts are edited, reviewed and approved. Approved versions never change; a change is a new version.',
  array['draft'],
  array['retired'],
  array[
    ['draft', 'in_review'], ['draft', 'retired'],
    ['in_review', 'draft'], ['in_review', 'approved'], ['in_review', 'retired'],
    ['approved', 'retired']
  ]
);

create table public.email_template_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  template_id uuid not null references public.email_templates (id) on delete cascade,
  version int not null check (version >= 1),
  status text not null default 'draft',
  subject text not null check (char_length(subject) between 1 and 300),
  text_body text not null check (char_length(text_body) between 1 and 50000),
  html_body text check (html_body is null or char_length(html_body) <= 200000),
  -- [{name, required}] declared by the author; every referenced variable is known.
  variables jsonb not null default '[]'::jsonb check (jsonb_typeof(variables) = 'array'),
  -- Approved commercial statements AI may not reword (EMAIL_ENGINE.md §2.4).
  locked_claims jsonb not null default '[]'::jsonb check (jsonb_typeof(locked_claims) = 'array'),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  review_note text check (review_note is null or char_length(review_note) <= 1000),
  created_by uuid references public.profiles (id) on delete set null,
  submitted_by uuid references public.profiles (id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  retired_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (template_id, version)
);

create trigger email_template_versions_state_machine
  before insert or update of status on public.email_template_versions
  for each row execute function private.enforce_state_machine('email_template_version');
create trigger email_template_versions_set_updated_at
  before update on public.email_template_versions
  for each row execute function private.set_updated_at();

create function private.protect_template_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' and (new.subject is distinct from old.subject or new.text_body is distinct from old.text_body
     or new.html_body is distinct from old.html_body or new.variables is distinct from old.variables
     or new.locked_claims is distinct from old.locked_claims) then
    raise exception 'Only drafts can be edited. Create a new version instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger email_template_versions_protect
  before update on public.email_template_versions
  for each row execute function private.protect_template_version();

-- -----------------------------------------------------------------------------
-- 5. Conversations (threads; inbound processing arrives in migration 3 of 3)
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'conversation',
  'An email conversation with one contact at one business. needs_attention means a person must look at it.',
  array['open'],
  array[]::text[],
  array[
    ['open', 'needs_attention'], ['open', 'closed'],
    ['needs_attention', 'open'], ['needs_attention', 'closed'],
    ['closed', 'open'], ['closed', 'needs_attention']
  ]
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  contact_id uuid references public.business_contacts (id) on delete set null,
  opportunity_id uuid references public.opportunities (id) on delete set null,
  contact_address text not null,
  subject text check (subject is null or char_length(subject) <= 300),
  status text not null default 'open',
  -- Reply-To alias token: reply+<token>@<reply_domain>.
  reply_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  -- Manual takeover: automated replies and follow-ups stop until explicitly resumed.
  automation_paused boolean not null default false,
  paused_by uuid references public.profiles (id) on delete set null,
  paused_at timestamptz,
  pause_reason text check (pause_reason is null or char_length(pause_reason) <= 300),
  awaiting text check (awaiting is null or awaiting in ('customer', 'us')),
  unread_count int not null default 0 check (unread_count >= 0),
  last_category text,
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index conversations_contact_idx on public.conversations (organisation_id, business_id, contact_address);
create index conversations_org_idx on public.conversations (organisation_id, last_message_at desc nulls last, id desc);

create trigger conversations_state_machine
  before insert or update of status on public.conversations
  for each row execute function private.enforce_state_machine('conversation');
create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. Campaigns, sequence steps and enrolments
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'email_campaign',
  'Outreach campaigns. Approval is required before the first activation and after any material change.',
  array['draft'],
  array['completed', 'cancelled'],
  array[
    ['draft', 'pending_approval'], ['draft', 'cancelled'],
    ['pending_approval', 'draft'], ['pending_approval', 'approved'], ['pending_approval', 'cancelled'],
    ['approved', 'active'], ['approved', 'pending_approval'], ['approved', 'cancelled'],
    ['active', 'paused'], ['active', 'completed'], ['active', 'cancelled'],
    ['paused', 'active'], ['paused', 'pending_approval'], ['paused', 'cancelled'], ['paused', 'completed']
  ]
);

create table public.email_campaigns (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 120),
  description text check (description is null or char_length(description) <= 1000),
  status text not null default 'draft',
  sending_identity_id uuid references public.sending_identities (id) on delete restrict,
  -- {states: [], industry_keys: [], min_score: int|null}; always qualified, compliance-eligible leads.
  audience jsonb not null default '{}'::jsonb check (jsonb_typeof(audience) = 'object'),
  daily_send_limit int not null default 50 check (daily_send_limit between 1 and 5000),
  max_recipients int not null default 100 check (max_recipients between 1 and 100000),
  budget_micros bigint not null default 1000000 check (budget_micros between 0 and 1000000000000),
  send_window_start int not null default 9 check (send_window_start between 0 and 23),
  send_window_end int not null default 17 check (send_window_end between 1 and 24),
  send_days int[] not null default array[1, 2, 3, 4, 5] check (cardinality(send_days) between 1 and 7 and send_days <@ array[1, 2, 3, 4, 5, 6, 7]),
  approval_hash text,
  submitted_by uuid references public.profiles (id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  activated_at timestamptz,
  pause_reason text check (pause_reason is null or pause_reason in ('staff', 'budget_exhausted', 'identity_unavailable')),
  status_note text check (status_note is null or char_length(status_note) <= 1000),
  is_synthetic boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (send_window_end > send_window_start)
);

create index email_campaigns_org_idx on public.email_campaigns (organisation_id, created_at desc);

create trigger email_campaigns_state_machine
  before insert or update of status on public.email_campaigns
  for each row execute function private.enforce_state_machine('email_campaign');
create trigger email_campaigns_set_updated_at
  before update on public.email_campaigns
  for each row execute function private.set_updated_at();

create table public.email_sequence_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  step_number int not null check (step_number between 1 and 5),
  template_version_id uuid not null references public.email_template_versions (id) on delete restrict,
  -- Days after the previous step was sent (0 for the first step).
  delay_days int not null check (delay_days between 0 and 60),
  unique (campaign_id, step_number),
  check ((step_number = 1) = (delay_days = 0))
);

select private.define_state_machine(
  'campaign_enrolment',
  'One business in one campaign sequence. Stops on a reply, unsubscribe, bounce, complaint, decline, ineligibility or the end of the sequence.',
  array['active'],
  array['completed', 'stopped'],
  array[['active', 'completed'], ['active', 'stopped']]
);

create table public.campaign_enrolments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  campaign_id uuid not null references public.email_campaigns (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  opportunity_id uuid references public.opportunities (id) on delete set null,
  contact_id uuid references public.business_contacts (id) on delete set null,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  status text not null default 'active',
  stop_reason text check (stop_reason is null or stop_reason in (
    'replied', 'unsubscribed', 'hard_bounce', 'complaint', 'declined', 'negotiation_started', 'sequence_complete',
    'ineligible', 'opportunity_closed', 'campaign_cancelled', 'staff', 'template_unavailable'
  )),
  current_step int not null default 0,
  paused_until timestamptz,
  enrolled_at timestamptz not null default now(),
  finished_at timestamptz,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  unique (campaign_id, business_id),
  check ((status = 'active') = (finished_at is null))
);

-- One active sequence per business across campaigns: no duplicate outreach.
create unique index campaign_enrolments_one_active_idx on public.campaign_enrolments (business_id) where status = 'active';
create index campaign_enrolments_campaign_idx on public.campaign_enrolments (campaign_id, status);

create trigger campaign_enrolments_state_machine
  before insert or update of status on public.campaign_enrolments
  for each row execute function private.enforce_state_machine('campaign_enrolment');

-- -----------------------------------------------------------------------------
-- 7. Outbound messages and delivery events
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'email_message',
  'Outbound email. Blocked messages wait for a person; delivery outcomes come from provider webhooks.',
  array['queued'],
  array['cancelled'],
  array[
    ['queued', 'sending'], ['queued', 'blocked'], ['queued', 'cancelled'],
    ['sending', 'sent'], ['sending', 'queued'], ['sending', 'blocked'], ['sending', 'failed'],
    ['sent', 'delivered'], ['sent', 'bounced'], ['sent', 'complained'],
    ['delivered', 'complained'], ['delivered', 'bounced'],
    ['blocked', 'queued'], ['blocked', 'cancelled'],
    ['failed', 'queued'], ['failed', 'cancelled']
  ]
);

create table public.email_messages (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  kind text not null check (kind in ('campaign', 'reply', 'test')),
  campaign_id uuid references public.email_campaigns (id) on delete set null,
  enrolment_id uuid references public.campaign_enrolments (id) on delete set null,
  step_number int check (step_number is null or step_number between 1 and 5),
  conversation_id uuid references public.conversations (id) on delete cascade,
  business_id uuid references public.businesses (id) on delete cascade,
  contact_id uuid references public.business_contacts (id) on delete set null,
  sending_identity_id uuid not null references public.sending_identities (id) on delete restrict,
  template_version_id uuid references public.email_template_versions (id) on delete restrict,
  to_address text not null check (to_address = private.normalise_email(to_address)),
  to_name text check (to_name is null or char_length(to_name) <= 200),
  -- Staff-written reply text (kind 'reply'); never AI output in Phase 4.
  staff_body text check (staff_body is null or char_length(staff_body) between 1 and 20000),
  status text not null default 'queued',
  send_after timestamptz not null default now(),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 300),
  current_job_id uuid references public.background_jobs (id) on delete set null,
  waiting_reason text check (waiting_reason is null or char_length(waiting_reason) <= 300),
  block_reason text check (block_reason is null or block_reason in (
    'render_failed', 'ineligible', 'suppressed', 'identity_unavailable', 'unsubscribe_unavailable', 'provider_unavailable',
    'template_unavailable', 'live_synthetic_mismatch', 'staff'
  )),
  block_detail text check (block_detail is null or char_length(block_detail) <= 500),
  subject text check (subject is null or char_length(subject) <= 300),
  text_body text check (text_body is null or char_length(text_body) <= 60000),
  html_body text check (html_body is null or char_length(html_body) <= 220000),
  message_id_header text unique,
  provider_key text,
  provider_message_id text,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  sent_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  bounce_type text check (bounce_type is null or bounce_type in ('hard', 'soft')),
  complained_at timestamptz,
  cancelled_reason text check (cancelled_reason is null or char_length(cancelled_reason) <= 300),
  created_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, idempotency_key),
  check (kind <> 'campaign' or (campaign_id is not null and template_version_id is not null and step_number is not null)),
  check (kind <> 'reply' or (staff_body is not null and conversation_id is not null))
);

create unique index email_messages_provider_idx on public.email_messages (provider_key, provider_message_id)
  where provider_message_id is not null;
create index email_messages_due_idx on public.email_messages (send_after) where status = 'queued';
create index email_messages_org_idx on public.email_messages (organisation_id, created_at desc, id desc);
create index email_messages_conversation_idx on public.email_messages (conversation_id, created_at);
create index email_messages_identity_sent_idx on public.email_messages (sending_identity_id, sent_at) where sent_at is not null;

create trigger email_messages_state_machine
  before insert or update of status on public.email_messages
  for each row execute function private.enforce_state_machine('email_message');
create trigger email_messages_set_updated_at
  before update on public.email_messages
  for each row execute function private.set_updated_at();

create table public.email_delivery_events (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  provider_key text not null,
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 300),
  message_id uuid references public.email_messages (id) on delete set null,
  event_type text not null check (event_type in ('delivered', 'bounced', 'complained')),
  bounce_type text check (bounce_type is null or bounce_type in ('hard', 'soft')),
  occurred_at timestamptz not null,
  -- False when the event arrived out of order and did not change the message.
  applied boolean not null,
  is_synthetic boolean not null default false,
  received_at timestamptz not null default now(),
  unique (provider_key, provider_event_id)
);

-- -----------------------------------------------------------------------------
-- 8. Events and handlers
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('email.identity_changed', 1, 'sending_identity', 'A sending identity was created, changed, approved, suspended or retired.', true),
  ('email.template_changed', 1, 'email_template_version', 'A template version was created, edited, submitted, approved, sent back or retired.', true),
  ('campaign.changed', 1, 'email_campaign', 'A campaign was created, edited, submitted, approved, activated, paused, resumed, completed or cancelled.', true),
  ('campaign.enrolment_stopped', 1, 'campaign_enrolment', 'A business''s sequence stopped (reply, unsubscribe, bounce, complaint, decline, ineligibility or end of sequence).', false),
  ('email.sent', 1, 'email_message', 'An email was handed to the email provider.', true),
  ('email.blocked', 1, 'email_message', 'An email was blocked before sending and needs a person.', true),
  ('email.delivered', 1, 'email_message', 'The provider reported an email delivered.', false),
  ('email.bounced', 1, 'email_message', 'The provider reported a bounce.', true),
  ('email.complained', 1, 'email_message', 'A recipient marked an email as spam.', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('email.send', 'Sends one outbound email after the pre-send gate (eligibility, suppression, window, limits, budget).',
   'business', 'jobs_default', 5, 15, 900, 60, '{all_automation,outbound_email}', null),
  ('email.simulate_events', 'Simulation only: produces delivery outcomes and replies for a simulated email.',
   'business', 'jobs_default', 5, 10, 600, 60, '{all_automation}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('email.sent', 'email.simulate_events');

-- -----------------------------------------------------------------------------
-- 9. Internals
-- -----------------------------------------------------------------------------
create function private.template_content_sha256(p_subject text, p_text text, p_html text, p_variables jsonb, p_claims jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(
    coalesce(p_subject, '') || chr(30) || coalesce(p_text, '') || chr(30) || coalesce(p_html, '') || chr(30)
    || coalesce(p_variables::text, '') || chr(30) || coalesce(p_claims::text, ''), 'UTF8')), 'hex');
$$;

-- Validates template content; raises 22023 with a message for staff.
create function private.validate_template_content(p_content jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_keys text[];
  v_subject text;
  v_text text;
  v_html text;
  v_var jsonb;
  v_name text;
  v_ref text;
  v_declared text[] := '{}';
  v_claim jsonb;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'Template content is required.' using errcode = '22023';
  end if;
  select coalesce(array_agg(k), '{}') into v_keys from jsonb_object_keys(p_content) k;
  if not (v_keys <@ array['subject', 'text_body', 'html_body', 'variables', 'locked_claims']) then
    raise exception 'Template content has unknown fields.' using errcode = '22023';
  end if;
  v_subject := private.cfg_text(p_content, 'subject', 'Subject', 300, true);
  v_text := p_content ->> 'text_body';
  if v_text is null or char_length(btrim(v_text)) = 0 or char_length(v_text) > 50000 then
    raise exception 'The plain-text body is required (at most 50,000 characters).' using errcode = '22023';
  end if;
  v_html := nullif(p_content ->> 'html_body', '');
  if v_html is not null and char_length(v_html) > 200000 then
    raise exception 'The HTML body must be at most 200,000 characters.' using errcode = '22023';
  end if;
  if v_html is not null and v_html ~* '<\s*(script|iframe|object|embed|form)\b|\son[a-z]+\s*=|javascript:' then
    raise exception 'The HTML body may not contain scripts, frames, forms or event handlers.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_content -> 'variables', '[]'::jsonb)) <> 'array' then
    raise exception 'Variables must be a list.' using errcode = '22023';
  end if;
  for v_var in select e from jsonb_array_elements(coalesce(p_content -> 'variables', '[]'::jsonb)) e loop
    v_name := v_var ->> 'name';
    if jsonb_typeof(v_var) <> 'object' or v_name is null or not (v_name = any (private.email_template_variables()))
       or jsonb_typeof(v_var -> 'required') is distinct from 'boolean'
       or (select count(*) from jsonb_object_keys(v_var)) <> 2 then
      raise exception 'Unknown or malformed variable declaration "%".', coalesce(v_name, '?') using errcode = '22023';
    end if;
    v_declared := v_declared || v_name;
  end loop;
  -- Every {{name}} or {{#if name}} must be a known variable.
  for v_ref in
    select (regexp_matches(v_subject || ' ' || v_text || ' ' || coalesce(v_html, ''),
                           '\{\{\s*(?:#if\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\}\}', 'g'))[1]
  loop
    if not (v_ref = any (private.email_template_variables())) then
      raise exception 'Unknown variable {{%}}.', v_ref using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) > 20 then
    raise exception 'Locked claims must be a list of at most 20 statements.' using errcode = '22023';
  end if;
  for v_claim in select e from jsonb_array_elements(coalesce(p_content -> 'locked_claims', '[]'::jsonb)) e loop
    if jsonb_typeof(v_claim) <> 'string' or char_length(v_claim #>> '{}') not between 3 and 500 then
      raise exception 'Each locked claim is a statement of 3 to 500 characters.' using errcode = '22023';
    end if;
  end loop;
  return jsonb_build_object('subject', v_subject, 'text_body', v_text, 'html_body', v_html,
                            'variables', coalesce(p_content -> 'variables', '[]'::jsonb),
                            'locked_claims', coalesce(p_content -> 'locked_claims', '[]'::jsonb));
end;
$$;

create function private.campaign_material_hash(p_campaign_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'identity', c.sending_identity_id, 'audience', c.audience, 'daily', c.daily_send_limit, 'max', c.max_recipients,
    'budget', c.budget_micros, 'window', jsonb_build_array(c.send_window_start, c.send_window_end, to_jsonb(c.send_days)),
    'steps', (select coalesce(jsonb_agg(jsonb_build_array(s.step_number, s.template_version_id, s.delay_days)
                                         order by s.step_number), '[]'::jsonb)
              from public.email_sequence_steps s where s.campaign_id = c.id)
  )::text, 'UTF8')), 'hex')
  from public.email_campaigns c where c.id = p_campaign_id;
$$;

create function private.enqueue_email_send(p_message_id uuid, p_suffix text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
  v_job uuid;
begin
  select * into v_m from public.email_messages m where m.id = p_message_id;
  if not found then
    return null;
  end if;
  v_job := private.create_job(v_m.organisation_id, 'email.send', jsonb_build_object('message_id', v_m.id),
                              'email.send:' || v_m.id::text || ':' || p_suffix, gen_random_uuid(), null, 0, null,
                              v_m.is_synthetic);
  update public.email_messages set current_job_id = v_job where id = v_m.id;
  return v_job;
end;
$$;

create function private.stop_enrolment(p_enrolment_id uuid, p_reason text, p_actor_type text, p_actor_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_e public.campaign_enrolments%rowtype;
begin
  select * into v_e from public.campaign_enrolments e where e.id = p_enrolment_id for update;
  if not found or v_e.status <> 'active' then
    return;
  end if;
  update public.campaign_enrolments set
    status = case when p_reason = 'sequence_complete' then 'completed' else 'stopped' end,
    stop_reason = p_reason, finished_at = now()
  where id = v_e.id;
  update public.email_messages set status = 'cancelled', cancelled_reason = 'Sequence stopped: ' || replace(p_reason, '_', ' ')
  where enrolment_id = v_e.id and status in ('queued', 'blocked', 'failed');
  perform private.publish_event(
    v_e.organisation_id, 'campaign.enrolment_stopped', 'campaign_enrolment', v_e.id,
    jsonb_build_object('campaign_id', v_e.campaign_id, 'business_id', v_e.business_id, 'reason', p_reason),
    'campaign.enrolment_stopped:' || v_e.id::text, p_actor_type, p_actor_id, 'outreach', null, null, null, null,
    v_e.is_synthetic
  );
end;
$$;

-- Stops every active sequence for a business (any reply, unsubscribe, bounce, complaint, decline).
create function private.stop_business_outreach(p_business_id uuid, p_reason text, p_actor_type text, p_actor_id text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count int := 0;
begin
  for v_id in select e.id from public.campaign_enrolments e where e.business_id = p_business_id and e.status = 'active' loop
    perform private.stop_enrolment(v_id, p_reason, p_actor_type, p_actor_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function private.pause_campaign(p_campaign_id uuid, p_reason text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id for update;
  if not found or v_c.status <> 'active' then
    return;
  end if;
  update public.email_campaigns set status = 'paused', pause_reason = p_reason, status_note = left(p_note, 1000)
  where id = v_c.id;
  perform private.raise_exception_record(
    v_c.organisation_id, 'campaign.paused', 'warning', left('Campaign paused: ' || v_c.name, 300), p_note,
    jsonb_build_object('campaign_id', v_c.id, 'reason', p_reason), 'email_campaign', v_c.id,
    'campaign_paused:' || v_c.id::text || ':' || p_reason, null
  );
  perform private.publish_event(
    v_c.organisation_id, 'campaign.changed', 'email_campaign', v_c.id,
    jsonb_build_object('change', 'paused', 'status', 'paused', 'reason', p_reason),
    'campaign.changed:' || v_c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'system', null, 'outreach', null, null, null, null, v_c.is_synthetic
  );
end;
$$;

-- Ensures the conversation for (business, address) exists.
create function private.ensure_conversation(
  p_organisation_id uuid, p_business_id uuid, p_contact_id uuid, p_address text, p_opportunity_id uuid, p_is_synthetic boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.conversations (organisation_id, business_id, contact_id, contact_address, opportunity_id, is_synthetic)
  values (p_organisation_id, p_business_id, p_contact_id, p_address, p_opportunity_id, coalesce(p_is_synthetic, false))
  on conflict (organisation_id, business_id, contact_address) do update
    set contact_id = coalesce(public.conversations.contact_id, excluded.contact_id),
        opportunity_id = coalesce(public.conversations.opportunity_id, excluded.opportunity_id)
  returning id into v_id;
  return v_id;
end;
$$;

-- Server-resolved template variables. Nothing here comes from AI output or inbound mail.
-- Prices, invoices and bank details arrive with Phases 5 and 7 and resolve to null until then.
create function private.email_render_variables(p_message_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'business_name', b.display_name,
    'contact_name', c.display_name,
    'business_location', nullif(concat_ws(' ', b.suburb, b.state), ''),
    'business_category', (select i.name from public.industries i where i.key = b.industry_key),
    'eligible_review_count', (select nullif(ind.confirmed_count, 0)::text from public.business_review_indicators ind
                              where ind.business_id = b.id),
    'verified_review_reference', null, 'review_assessment', null,
    'quoted_price', null, 'agreed_price', null, 'successful_review_count', null,
    'invoice_number', null, 'invoice_amount', null, 'payment_due_date', null,
    'bank_name', null, 'account_name', null, 'bsb', null, 'account_number', null, 'payment_reference', null,
    'company_name', si.company_name,
    'sender_name', si.from_name
  )
  from public.email_messages m
  join public.sending_identities si on si.id = m.sending_identity_id
  left join public.businesses b on b.id = m.business_id
  left join public.business_contacts c on c.id = m.contact_id
  where m.id = p_message_id;
$$;

-- Holds a queued message for later without using an attempt (the scheduler re-queues it).
create function private.hold_email_message(p_message_id uuid, p_reason text, p_minutes int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_messages set waiting_reason = left(p_reason, 300), current_job_id = null,
    send_after = greatest(send_after, now() + make_interval(mins => p_minutes))
  where id = p_message_id and status = 'queued';
  return jsonb_build_object('action', 'hold', 'reason', p_reason);
end;
$$;

create function private.block_email_message(p_message_id uuid, p_reason text, p_detail text, p_actor text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
begin
  select * into v_m from public.email_messages m where m.id = p_message_id for update;
  if not found or v_m.status not in ('queued', 'sending') then
    return jsonb_build_object('action', 'skip', 'reason', 'not_blockable');
  end if;
  update public.email_messages set status = 'blocked', block_reason = p_reason, block_detail = left(p_detail, 500),
    current_job_id = null, waiting_reason = null
  where id = v_m.id;
  perform private.raise_exception_record(
    v_m.organisation_id, case when p_reason = 'render_failed' then 'email.render_failed' else 'email.blocked' end,
    'warning', left('Email blocked: ' || replace(p_reason, '_', ' '), 300), p_detail,
    jsonb_build_object('message_id', v_m.id, 'campaign_id', v_m.campaign_id, 'reason', p_reason), 'email_message', v_m.id,
    'email_blocked:' || coalesce(v_m.campaign_id::text, v_m.id::text) || ':' || p_reason, null
  );
  perform private.publish_event(
    v_m.organisation_id, 'email.blocked', 'email_message', v_m.id,
    jsonb_build_object('campaign_id', v_m.campaign_id, 'kind', v_m.kind, 'reason', p_reason),
    'email.blocked:' || v_m.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'automation', p_actor, 'worker', null, null, null, null, v_m.is_synthetic
  );
  return jsonb_build_object('action', 'blocked', 'reason', p_reason);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Scheduler (cron, every minute)
-- -----------------------------------------------------------------------------
create function private.schedule_email_work()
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
                and private.marketing_eligibility(c.id) ->> 'status' = 'eligible'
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
      insert into public.campaign_enrolments (organisation_id, campaign_id, business_id, opportunity_id, contact_id,
                                              conversation_id, is_synthetic)
      values (v_c.organisation_id, v_c.id, v_cand.business_id, v_cand.opportunity_id, v_contact.id, v_conv,
              v_cand.is_synthetic)
      on conflict do nothing
      returning id into v_enr;
      continue when v_enr is null;
      insert into public.email_messages (
        organisation_id, kind, campaign_id, enrolment_id, step_number, conversation_id, business_id, contact_id,
        sending_identity_id, template_version_id, to_address, to_name, idempotency_key, is_synthetic
      ) values (
        v_c.organisation_id, 'campaign', v_c.id, v_enr, 1, v_conv, v_cand.business_id, v_contact.id,
        v_c.sending_identity_id, v_step.template_version_id, v_contact.value, v_contact.display_name,
        'campaign:' || v_c.id::text || ':' || v_cand.business_id::text || ':' || v_contact.id::text || ':1',
        v_cand.is_synthetic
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

select cron.schedule('riq-email-scheduler', '* * * * *', 'select private.schedule_email_work()');

-- -----------------------------------------------------------------------------
-- 11. Worker RPCs (service role only)
-- -----------------------------------------------------------------------------
create function public.email_send_begin(p_message_id uuid, p_job_id uuid, p_lease_token uuid)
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
  if v_m.kind = 'campaign' and v_cv.automation_paused then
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
  select count(*) into v_count from public.email_messages m
  where m.sending_identity_id = v_si.id and m.sent_at >= date_trunc('day', now() at time zone v_org_tz) at time zone v_org_tz;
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

  -- Campaign budget: never raised automatically.
  if v_m.kind = 'campaign' then
    select coalesce(sum(m.cost_micros), 0) into v_spent from public.email_messages m where m.campaign_id = v_c.id;
    if v_spent + v_si.cost_micros_per_email > v_c.budget_micros then
      perform private.pause_campaign(v_c.id, 'budget_exhausted', 'The campaign spent its budget. Raising it needs approval.');
      return private.hold_email_message(v_m.id, 'Campaign budget exhausted.', 60);
    end if;
  end if;

  update public.email_messages set status = 'sending', current_job_id = p_job_id, waiting_reason = null where id = v_m.id;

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

create function public.email_send_record(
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
    if v_next.id is null then
      perform private.stop_enrolment(v_e.id, 'sequence_complete', 'automation', v_job.locked_by);
    elsif v_e.status = 'active' then
      insert into public.email_messages (
        organisation_id, kind, campaign_id, enrolment_id, step_number, conversation_id, business_id, contact_id,
        sending_identity_id, template_version_id, to_address, to_name, send_after, idempotency_key, is_synthetic
      ) values (
        v_m.organisation_id, 'campaign', v_m.campaign_id, v_m.enrolment_id, v_next.step_number, v_m.conversation_id,
        v_m.business_id, v_m.contact_id, v_m.sending_identity_id, v_next.template_version_id, v_m.to_address, v_m.to_name,
        now() + make_interval(days => v_next.delay_days),
        'campaign:' || v_m.campaign_id::text || ':' || v_m.business_id::text || ':' || v_m.contact_id::text || ':'
          || v_next.step_number::text,
        v_m.is_synthetic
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

create function public.email_send_block(p_message_id uuid, p_job_id uuid, p_lease_token uuid, p_reason text, p_detail text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
begin
  if p_reason not in ('render_failed', 'unsubscribe_unavailable', 'provider_unavailable') then
    raise exception 'Unknown block reason.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.email_messages m where m.id = p_message_id and m.organisation_id = v_job.organisation_id) then
    raise exception 'Message not found.' using errcode = 'P0002';
  end if;
  return private.block_email_message(p_message_id, p_reason, p_detail, v_job.locked_by);
end;
$$;

-- A transient provider failure returns the message to the queue for the job's retry.
create function public.email_send_release(p_message_id uuid, p_job_id uuid, p_lease_token uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
begin
  update public.email_messages set status = 'queued', waiting_reason = left(p_reason, 300)
  where id = p_message_id and organisation_id = v_job.organisation_id and status = 'sending';
end;
$$;

-- Simulation only: what the simulator needs to produce outcomes for a simulated email.
create function public.email_simulation_context(p_message_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_m public.email_messages%rowtype;
  v_si public.sending_identities%rowtype;
  v_token text;
begin
  select * into v_m from public.email_messages m where m.id = p_message_id and m.organisation_id = v_job.organisation_id;
  if not found or v_m.provider_key is distinct from 'simulated' or v_m.provider_message_id is null then
    return jsonb_build_object('action', 'skip', 'reason', 'not_simulated');
  end if;
  select * into v_si from public.sending_identities s where s.id = v_m.sending_identity_id;
  select c.reply_token into v_token from public.conversations c where c.id = v_m.conversation_id;
  return jsonb_build_object(
    'action', 'simulate', 'message_id', v_m.id, 'kind', v_m.kind, 'provider_message_id', v_m.provider_message_id,
    'message_id_header', v_m.message_id_header, 'to_address', v_m.to_address, 'from_address', v_si.from_address,
    'reply_to', case when v_token is null then null else 'reply+' || v_token || '@' || v_si.reply_domain end,
    'subject', v_m.subject, 'settings', coalesce(private.get_setting(v_m.organisation_id, 'email.simulation'), '{}'::jsonb)
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 12. Staff RPCs: identities and templates
-- -----------------------------------------------------------------------------
create function public.upsert_sending_identity(p_organisation_id uuid, p_identity_id uuid, p_identity jsonb)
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
  if v_provider not in ('simulated', 'resend') then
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

create function public.set_sending_identity_status(p_identity_id uuid, p_status text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_s public.sending_identities%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_campaign uuid;
begin
  select * into v_s from public.sending_identities s where s.id = p_identity_id for update;
  if not found then
    raise exception 'Sending identity not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_s.organisation_id, 'email.settings');
  if p_status not in ('approved', 'suspended', 'retired') then
    raise exception 'Unknown identity status.' using errcode = '22023';
  end if;
  if p_status in ('suspended', 'retired') and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  if p_status = 'approved' and v_s.provider_key <> 'simulated'
     and not (v_s.spf_verified and v_s.dkim_verified and v_s.dmarc_verified) then
    raise exception 'The domain''s SPF, DKIM and DMARC must be verified by the email provider before approval.'
      using errcode = '23514';
  end if;
  update public.sending_identities set status = p_status, status_reason = v_reason where id = v_s.id;
  if p_status <> 'approved' then
    for v_campaign in select c.id from public.email_campaigns c where c.sending_identity_id = v_s.id and c.status = 'active' loop
      perform private.pause_campaign(v_campaign, 'identity_unavailable',
        'The sending identity was ' || p_status || '. Traffic is not moved to another identity.');
    end loop;
  end if;
  perform private.write_audit(
    v_s.organisation_id, 'user', v_user::text, 'email.identity_' || p_status, 'sending_identity', v_s.id::text, v_reason,
    jsonb_build_object('status', v_s.status), jsonb_build_object('status', p_status), null, 'email'
  );
  perform private.publish_event(
    v_s.organisation_id, 'email.identity_changed', 'sending_identity', v_s.id,
    jsonb_build_object('change', p_status, 'status', p_status),
    'email.identity_changed:' || v_s.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, v_s.is_synthetic
  );
end;
$$;

create function public.upsert_email_template(p_organisation_id uuid, p_template_id uuid, p_template jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'templates.manage');
  v_category text;
  v_id uuid;
begin
  if p_template is null or jsonb_typeof(p_template) <> 'object' then
    raise exception 'The template is required.' using errcode = '22023';
  end if;
  v_category := private.cfg_text(p_template, 'category', 'Category', 40, p_template_id is null);
  if v_category is not null and not (v_category = any (private.email_template_categories())) then
    raise exception 'Unknown template category.' using errcode = '22023';
  end if;
  begin
    if p_template_id is null then
      insert into public.email_templates (organisation_id, category, name, description, is_commercial, created_by)
      values (p_organisation_id, v_category, private.cfg_text(p_template, 'name', 'Name', 120, true),
              private.cfg_text(p_template, 'description', 'Description', 500, false),
              coalesce((p_template ->> 'is_commercial')::boolean, true), v_user)
      returning id into v_id;
    else
      update public.email_templates set
        name = private.cfg_text(p_template, 'name', 'Name', 120, true),
        description = private.cfg_text(p_template, 'description', 'Description', 500, false)
      where id = p_template_id and organisation_id = p_organisation_id
      returning id into v_id;
      if v_id is null then
        raise exception 'Template not found.' using errcode = 'P0002';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'Another template already has that name.' using errcode = '23505';
  end;
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_template_id is null then 'email.template_created' else 'email.template_updated' end,
    'email_template', v_id::text, null, null, p_template, null, 'email'
  );
  return v_id;
end;
$$;

-- Creates a new draft version (from scratch or a copy of the latest), or edits a draft.
create function public.save_email_template_version(p_template_id uuid, p_version_id uuid, p_content jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t public.email_templates%rowtype;
  v_user uuid;
  v_c jsonb;
  v_v public.email_template_versions%rowtype;
  v_id uuid;
begin
  select * into v_t from public.email_templates t where t.id = p_template_id;
  if not found then
    raise exception 'Template not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_t.organisation_id, 'templates.manage');
  v_c := private.validate_template_content(p_content);
  if p_version_id is null then
    insert into public.email_template_versions (
      organisation_id, template_id, version, subject, text_body, html_body, variables, locked_claims, content_sha256,
      created_by
    ) values (
      v_t.organisation_id, v_t.id,
      coalesce((select max(v.version) + 1 from public.email_template_versions v where v.template_id = v_t.id), 1),
      v_c ->> 'subject', v_c ->> 'text_body', v_c ->> 'html_body', v_c -> 'variables', v_c -> 'locked_claims',
      private.template_content_sha256(v_c ->> 'subject', v_c ->> 'text_body', v_c ->> 'html_body', v_c -> 'variables',
                                      v_c -> 'locked_claims'),
      v_user
    )
    returning id into v_id;
  else
    select * into v_v from public.email_template_versions v where v.id = p_version_id and v.template_id = v_t.id for update;
    if not found then
      raise exception 'Template version not found.' using errcode = 'P0002';
    end if;
    if v_v.status <> 'draft' then
      raise exception 'Only drafts can be edited. Create a new version instead.' using errcode = '23514';
    end if;
    update public.email_template_versions set
      subject = v_c ->> 'subject', text_body = v_c ->> 'text_body', html_body = v_c ->> 'html_body',
      variables = v_c -> 'variables', locked_claims = v_c -> 'locked_claims',
      content_sha256 = private.template_content_sha256(v_c ->> 'subject', v_c ->> 'text_body', v_c ->> 'html_body',
                                                       v_c -> 'variables', v_c -> 'locked_claims')
    where id = v_v.id
    returning id into v_id;
  end if;
  perform private.publish_event(
    v_t.organisation_id, 'email.template_changed', 'email_template_version', v_id,
    jsonb_build_object('template_id', v_t.id, 'change', case when p_version_id is null then 'created' else 'edited' end,
                       'status', 'draft'),
    'email.template_changed:' || v_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, false
  );
  return v_id;
end;
$$;

create function public.set_email_template_version_status(p_version_id uuid, p_action text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_v public.email_template_versions%rowtype;
  v_t public.email_templates%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(p_note), '');
  v_next text;
begin
  select * into v_v from public.email_template_versions v where v.id = p_version_id for update;
  if not found then
    raise exception 'Template version not found.' using errcode = 'P0002';
  end if;
  select * into v_t from public.email_templates t where t.id = v_v.template_id;
  if p_action = 'submit' then
    v_user := private.require_permission(v_v.organisation_id, 'templates.manage');
    v_next := 'in_review';
  elsif p_action in ('approve', 'reject', 'retire') then
    v_user := private.require_permission(v_v.organisation_id, 'templates.approve');
    v_next := case p_action when 'approve' then 'approved' when 'reject' then 'draft' else 'retired' end;
  else
    raise exception 'Unknown template action.' using errcode = '22023';
  end if;
  if p_action in ('reject', 'retire') and (v_note is null or char_length(v_note) < 5) then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  if p_action = 'approve' then
    if v_v.status <> 'in_review' then
      raise exception 'Only a version in review can be approved.' using errcode = '23514';
    end if;
    -- Seeded or example text cannot be approved until replaced (templates are owner-supplied).
    if v_v.subject ~* 'SAMPLE' or v_v.text_body ~* 'SAMPLE\s*[—-]\s*replace' or coalesce(v_v.html_body, '') ~* 'SAMPLE\s*[—-]\s*replace' then
      raise exception 'Replace the sample text before approving.' using errcode = '23514';
    end if;
    -- Bank details only ever come from the restricted banking settings (Phase 7), never a template.
    if v_v.text_body ~* '\mBSB\M\s*:?\s*[0-9]{3}-?[0-9]{3}' or coalesce(v_v.html_body, '') ~* '\mBSB\M\s*:?\s*[0-9]{3}-?[0-9]{3}' then
      raise exception 'Templates may not contain bank details; use the payment variables.' using errcode = '23514';
    end if;
  end if;
  update public.email_template_versions set
    status = v_next,
    review_note = coalesce(v_note, review_note),
    submitted_by = case when p_action = 'submit' then v_user else submitted_by end,
    submitted_at = case when p_action = 'submit' then now() else submitted_at end,
    approved_by = case when p_action = 'approve' then v_user else approved_by end,
    approved_at = case when p_action = 'approve' then now() else approved_at end,
    retired_at = case when p_action = 'retire' then now() else retired_at end
  where id = v_v.id;
  perform private.write_audit(
    v_v.organisation_id, 'user', v_user::text, 'email.template_' || p_action, 'email_template_version', v_v.id::text,
    v_note, jsonb_build_object('status', v_v.status),
    jsonb_build_object('status', v_next, 'content_sha256', v_v.content_sha256, 'version', v_v.version), null, 'email'
  );
  perform private.publish_event(
    v_v.organisation_id, 'email.template_changed', 'email_template_version', v_v.id,
    jsonb_build_object('template_id', v_v.template_id,
                       'change', case p_action when 'submit' then 'submitted' when 'approve' then 'approved'
                                               when 'reject' then 'sent_back' else 'retired' end,
                       'status', v_next),
    'email.template_changed:' || v_v.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'email', null, null, null, null, false
  );
end;
$$;

-- Test sends go only to the signed-in staff member's own address.
create function public.send_test_email(p_version_id uuid, p_identity_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_v public.email_template_versions%rowtype;
  v_si public.sending_identities%rowtype;
  v_user uuid;
  v_email text;
  v_id uuid;
begin
  select * into v_v from public.email_template_versions v where v.id = p_version_id;
  if not found then
    raise exception 'Template version not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_v.organisation_id, 'templates.manage');
  select * into v_si from public.sending_identities s where s.id = p_identity_id and s.organisation_id = v_v.organisation_id;
  if not found or v_si.status <> 'approved' then
    raise exception 'Choose an approved sending identity.' using errcode = '23514';
  end if;
  select private.normalise_email(p.email) into v_email from public.profiles p where p.id = v_user;
  if v_email is null then
    raise exception 'Your profile has no email address to send the test to.' using errcode = '23514';
  end if;
  insert into public.email_messages (
    organisation_id, kind, sending_identity_id, template_version_id, to_address, idempotency_key, created_by,
    is_synthetic
  ) values (
    v_v.organisation_id, 'test', v_si.id, v_v.id, v_email,
    'test:' || v_v.id::text || ':' || v_user::text || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    v_user, v_si.is_synthetic
  )
  on conflict (organisation_id, idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    raise exception 'A test of this version was already sent in the last minute.' using errcode = '23505';
  end if;
  perform private.write_audit(
    v_v.organisation_id, 'user', v_user::text, 'email.test_requested', 'email_template_version', v_v.id::text, null,
    null, jsonb_build_object('message_id', v_id, 'identity_id', v_si.id), null, 'email'
  );
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 13. Staff RPCs: campaigns
-- -----------------------------------------------------------------------------
create function public.upsert_email_campaign(p_organisation_id uuid, p_campaign_id uuid, p_campaign jsonb)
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
                          'budget_micros', 'send_window_start', 'send_window_end', 'send_days', 'steps']) then
    raise exception 'The campaign has unknown fields.' using errcode = '22023';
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
        budget_micros, send_window_start, send_window_end, send_days, is_synthetic, created_by
      ) values (
        p_organisation_id, private.cfg_text(p_campaign, 'name', 'Name', 120, true),
        private.cfg_text(p_campaign, 'description', 'Description', 1000, false), v_identity, v_audience,
        coalesce((p_campaign ->> 'daily_send_limit')::int, 50), coalesce((p_campaign ->> 'max_recipients')::int, 100),
        coalesce((p_campaign ->> 'budget_micros')::bigint, 1000000),
        coalesce((p_campaign ->> 'send_window_start')::int, 9), coalesce((p_campaign ->> 'send_window_end')::int, 17),
        coalesce((select array_agg(x::int order by x::int) from jsonb_array_elements_text(p_campaign -> 'send_days') x),
                 array[1, 2, 3, 4, 5]),
        coalesce((select s.is_synthetic from public.sending_identities s where s.id = v_identity), false), v_user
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
        is_synthetic = coalesce((select s.is_synthetic from public.sending_identities s where s.id = v_identity), false)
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
        raise exception 'Step %: follow-ups wait 1 to 60 days after the previous step.', v_n using errcode = '22023';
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

create function public.set_email_campaign_status(p_campaign_id uuid, p_action text, p_reason text)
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
               where s.campaign_id = v_c.id and v.status <> 'approved') then
      raise exception 'Every step must use an approved template version.' using errcode = '23514';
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

-- How many qualified, eligible leads match the audience, and how many have an eligible address.
create function public.preview_campaign_audience(p_campaign_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.email_campaigns%rowtype;
  v_matching int;
  v_with_contact int;
  v_in_sequence int;
begin
  select * into v_c from public.email_campaigns c where c.id = p_campaign_id;
  if not found then
    raise exception 'Campaign not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_c.organisation_id, 'campaigns.read');
  with m as (
    select b.id from public.opportunities o join public.businesses b on b.id = o.business_id
    where o.organisation_id = v_c.organisation_id and o.status = 'qualified' and o.compliance_status = 'eligible'
      and b.status = 'active'
      and (jsonb_array_length(coalesce(v_c.audience -> 'states', '[]'::jsonb)) = 0
           or b.state in (select jsonb_array_elements_text(v_c.audience -> 'states')))
      and (jsonb_array_length(coalesce(v_c.audience -> 'industry_keys', '[]'::jsonb)) = 0
           or b.industry_key in (select jsonb_array_elements_text(v_c.audience -> 'industry_keys')))
      and (v_c.audience ->> 'min_score' is null or o.score >= (v_c.audience ->> 'min_score')::numeric)
    limit 5000
  )
  select count(*),
         count(*) filter (where exists (select 1 from public.business_contacts c where c.business_id = m.id and c.kind = 'email'
                                        and private.marketing_eligibility(c.id) ->> 'status' = 'eligible')),
         count(*) filter (where exists (select 1 from public.campaign_enrolments e where e.business_id = m.id and e.status = 'active'))
  into v_matching, v_with_contact, v_in_sequence
  from m;
  return jsonb_build_object('matching_leads', v_matching, 'with_eligible_contact', v_with_contact,
                            'already_in_a_sequence', v_in_sequence);
end;
$$;

create function public.list_email_messages(p_organisation_id uuid, p_filters jsonb default '{}'::jsonb, p_limit int default 50)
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
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cursor_at timestamptz;
  v_cursor_id uuid;
  v_rows jsonb;
begin
  perform private.require_permission(p_organisation_id, 'campaigns.read');
  if v_status not in ('all', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'blocked', 'cancelled', 'failed') then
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
  select coalesce(jsonb_agg(r order by (r ->> 'created_at')::timestamptz desc, r ->> 'id' desc), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'id', m.id, 'kind', m.kind, 'status', m.status, 'campaign_id', m.campaign_id, 'campaign_name', c.name,
      'step_number', m.step_number, 'business_id', m.business_id, 'business_name', b.display_name,
      'conversation_id', m.conversation_id, 'to_address', m.to_address, 'subject', m.subject,
      'send_after', m.send_after, 'waiting_reason', m.waiting_reason, 'block_reason', m.block_reason,
      'block_detail', m.block_detail, 'sent_at', m.sent_at, 'delivered_at', m.delivered_at, 'bounce_type', m.bounce_type,
      'complained_at', m.complained_at, 'cancelled_reason', m.cancelled_reason, 'cost_micros', m.cost_micros,
      'is_synthetic', m.is_synthetic, 'created_at', m.created_at
    ) as r
    from public.email_messages m
    left join public.email_campaigns c on c.id = m.campaign_id
    left join public.businesses b on b.id = m.business_id
    where m.organisation_id = p_organisation_id
      and (v_status = 'all' or m.status = v_status)
      and (v_campaign is null or m.campaign_id = v_campaign)
      and (v_cursor_at is null or (m.created_at, m.id) < (v_cursor_at, v_cursor_id))
    order by m.created_at desc, m.id desc
    limit v_limit + 1
  ) page;
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e order by o), '[]'::jsonb) from jsonb_array_elements(v_rows) with ordinality t(e, o) where o <= v_limit),
    'next_cursor', case when jsonb_array_length(v_rows) > v_limit then jsonb_build_object(
      'created_at', v_rows -> (v_limit - 1) ->> 'created_at', 'id', v_rows -> (v_limit - 1) ->> 'id') end
  );
end;
$$;

-- Blocked or failed messages go back to the queue after a person fixed the cause; or are cancelled.
create function public.resolve_email_message(p_message_id uuid, p_action text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(p_reason), '');
begin
  select * into v_m from public.email_messages m where m.id = p_message_id for update;
  if not found then
    raise exception 'Message not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_m.organisation_id, 'campaigns.manage');
  if v_m.status not in ('blocked', 'failed') and not (p_action = 'cancel' and v_m.status = 'queued') then
    raise exception 'Only blocked or failed messages can be retried; queued ones can be cancelled.' using errcode = '23514';
  end if;
  if v_reason is null or char_length(v_reason) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  if p_action = 'retry' then
    update public.email_messages set status = 'queued', block_reason = null, block_detail = null, current_job_id = null,
      send_after = now(), waiting_reason = null where id = v_m.id;
  elsif p_action = 'cancel' then
    update public.email_messages set status = 'cancelled', cancelled_reason = left(v_reason, 300), current_job_id = null
    where id = v_m.id;
  else
    raise exception 'Unknown message action.' using errcode = '22023';
  end if;
  perform private.write_audit(
    v_m.organisation_id, 'user', v_user::text, 'email.message_' || p_action, 'email_message', v_m.id::text, v_reason,
    jsonb_build_object('status', v_m.status, 'block_reason', v_m.block_reason), null, null, 'email'
  );
end;
$$;

create function public.get_email_delivery_stats(p_organisation_id uuid, p_days int default 30)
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

-- -----------------------------------------------------------------------------
-- 14. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.sending_identities enable row level security;
alter table public.email_templates enable row level security;
alter table public.email_template_versions enable row level security;
alter table public.conversations enable row level security;
alter table public.email_campaigns enable row level security;
alter table public.email_sequence_steps enable row level security;
alter table public.campaign_enrolments enable row level security;
alter table public.email_messages enable row level security;
alter table public.email_delivery_events enable row level security;

create policy sending_identities_read on public.sending_identities
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read'))
                                     or organisation_id in (select private.permitted_org_ids('email.settings')));
create policy email_templates_read on public.email_templates
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('templates.read')));
create policy email_template_versions_read on public.email_template_versions
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('templates.read')));
create policy email_campaigns_read on public.email_campaigns
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy email_sequence_steps_read on public.email_sequence_steps
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy campaign_enrolments_read on public.campaign_enrolments
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy email_delivery_events_read on public.email_delivery_events
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
-- Conversations and messages are also readable from the inbox (migration 3 of 3 adds inbox.read).
create policy email_messages_read on public.email_messages
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));
create policy conversations_read on public.conversations
  for select to authenticated using (organisation_id in (select private.permitted_org_ids('campaigns.read')));

grant select on public.sending_identities, public.email_templates, public.email_template_versions, public.conversations,
  public.email_campaigns, public.email_sequence_steps, public.campaign_enrolments, public.email_messages,
  public.email_delivery_events to authenticated;
grant all on public.sending_identities, public.email_templates, public.email_template_versions, public.conversations,
  public.email_campaigns, public.email_sequence_steps, public.campaign_enrolments, public.email_messages,
  public.email_delivery_events to service_role;

revoke execute on function
  public.email_send_begin(uuid, uuid, uuid),
  public.email_send_record(uuid, uuid, uuid, text, text, text, text, text, text),
  public.email_send_block(uuid, uuid, uuid, text, text),
  public.email_send_release(uuid, uuid, uuid, text),
  public.email_simulation_context(uuid, uuid, uuid),
  public.upsert_sending_identity(uuid, uuid, jsonb),
  public.set_sending_identity_status(uuid, text, text),
  public.upsert_email_template(uuid, uuid, jsonb),
  public.save_email_template_version(uuid, uuid, jsonb),
  public.set_email_template_version_status(uuid, text, text),
  public.send_test_email(uuid, uuid),
  public.upsert_email_campaign(uuid, uuid, jsonb),
  public.set_email_campaign_status(uuid, text, text),
  public.preview_campaign_audience(uuid),
  public.list_email_messages(uuid, jsonb, int),
  public.resolve_email_message(uuid, text, text),
  public.get_email_delivery_stats(uuid, int)
from public, anon;

grant execute on function
  public.upsert_sending_identity(uuid, uuid, jsonb),
  public.set_sending_identity_status(uuid, text, text),
  public.upsert_email_template(uuid, uuid, jsonb),
  public.save_email_template_version(uuid, uuid, jsonb),
  public.set_email_template_version_status(uuid, text, text),
  public.send_test_email(uuid, uuid),
  public.upsert_email_campaign(uuid, uuid, jsonb),
  public.set_email_campaign_status(uuid, text, text),
  public.preview_campaign_audience(uuid),
  public.list_email_messages(uuid, jsonb, int),
  public.resolve_email_message(uuid, text, text),
  public.get_email_delivery_stats(uuid, int)
to authenticated;

grant execute on function
  public.email_send_begin(uuid, uuid, uuid),
  public.email_send_record(uuid, uuid, uuid, text, text, text, text, text, text),
  public.email_send_block(uuid, uuid, uuid, text, text),
  public.email_send_release(uuid, uuid, uuid, text),
  public.email_simulation_context(uuid, uuid, uuid)
to service_role;
