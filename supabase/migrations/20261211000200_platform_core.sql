-- =============================================================================
-- Platform core: audit log, settings, feature flags, automation kill switches,
-- state-machine enforcement, exception queue and cost reference data.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Audit log (append-only)
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  occurred_at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('user', 'automation', 'system', 'webhook', 'ai')),
  actor_id text,
  action text not null check (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  entity_type text not null,
  entity_id text,
  reason text check (reason is null or char_length(reason) <= 2000),
  before_state jsonb,
  after_state jsonb,
  correlation_id uuid,
  source text not null default 'rpc'
);

comment on table public.audit_logs is 'Immutable record of human and automated administrative actions. Never store secrets here.';

create index audit_logs_org_id_idx on public.audit_logs (organisation_id, id desc);
create index audit_logs_entity_idx on public.audit_logs (organisation_id, entity_type, entity_id);

create function private.prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Retention purges must opt in explicitly inside a privileged transaction.
  if tg_op = 'DELETE' and coalesce(current_setting('riq.allow_audit_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'audit_logs is append-only (% rejected).', tg_op using errcode = '42501';
end;
$$;

create trigger audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function private.prevent_audit_mutation();

create trigger audit_logs_no_truncate
  before truncate on public.audit_logs
  for each statement execute function private.prevent_audit_mutation();

create function private.write_audit(
  p_organisation_id uuid,
  p_actor_type text,
  p_actor_id text,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_reason text default null,
  p_before jsonb default null,
  p_after jsonb default null,
  p_correlation_id uuid default null,
  p_source text default 'rpc'
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.audit_logs (
    organisation_id, actor_type, actor_id, action, entity_type, entity_id,
    reason, before_state, after_state, correlation_id, source
  ) values (
    p_organisation_id, p_actor_type, p_actor_id, p_action, p_entity_type, p_entity_id,
    p_reason, p_before, p_after, p_correlation_id, p_source
  )
  returning id into v_id;
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. System settings (typed by definition) and feature flags
-- -----------------------------------------------------------------------------
create table public.setting_definitions (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  description text not null,
  json_type text not null check (json_type in ('number', 'string', 'boolean', 'object', 'array')),
  default_value jsonb not null,
  check (jsonb_typeof(default_value) = json_type)
);

create table public.system_settings (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  key text not null references public.setting_definitions (key),
  value jsonb not null,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (organisation_id, key)
);

create table public.feature_flags (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),
  is_enabled boolean not null default false,
  description text,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (organisation_id, key)
);

insert into public.setting_definitions (key, description, json_type, default_value) values
  ('monitoring.outbox_lag_warning_seconds', 'Warn when the oldest undispatched event is older than this.', 'number', '60'),
  ('monitoring.queue_age_warning_seconds', 'Warn when the oldest ready job has waited longer than this.', 'number', '300'),
  ('monitoring.worker_silence_warning_seconds', 'Warn when no worker run has started for this long while work is ready.', 'number', '120');

create function private.get_setting(p_organisation_id uuid, p_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.value from public.system_settings s where s.organisation_id = p_organisation_id and s.key = p_key),
    (select d.default_value from public.setting_definitions d where d.key = p_key)
  );
$$;

-- -----------------------------------------------------------------------------
-- 3. Automation kill switches
--    Missing rows are treated as PAUSED (fail closed).
-- -----------------------------------------------------------------------------
create table public.automation_control_types (
  key text primary key check (key ~ '^[a-z][a-z_]*$'),
  name text not null,
  description text not null,
  default_paused boolean not null default true,
  sort_order int not null default 100
);

insert into public.automation_control_types (key, name, description, default_paused, sort_order) values
  ('all_automation', 'All business automation', 'Master switch. While paused, no business automation job executes.', true, 0),
  ('outbound_email', 'Outbound email', 'Sending of any customer-facing email (outreach, follow-ups, invoices, reminders).', true, 10),
  ('ai_replies', 'AI replies', 'AI-generated responses being sent without a human.', true, 20),
  ('provider_calls', 'External data provider calls', 'Paid calls to business-data and review providers.', true, 30),
  ('payment_reminders', 'Payment reminders', 'Automated payment reminder sequences.', true, 40);

create table public.automation_controls (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  control_key text not null references public.automation_control_types (key),
  is_paused boolean not null default true,
  reason text check (reason is null or char_length(reason) <= 500),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now(),
  primary key (organisation_id, control_key)
);

-- Returns the control keys that currently block execution: the requested keys
-- that are paused OR have no row at all (fail closed).
create function private.blocking_controls(p_organisation_id uuid, p_control_keys text[])
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(k order by k), '{}'::text[])
  from (select distinct unnest(coalesce(p_control_keys, '{}'::text[])) as k) keys
  where not exists (
    select 1 from public.automation_controls c
    where c.organisation_id = p_organisation_id
      and c.control_key = keys.k
      and c.is_paused = false
  );
$$;

create function private.seed_organisation_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.automation_controls (organisation_id, control_key, is_paused, reason)
  select new.id, t.key, t.default_paused,
         case when t.default_paused then 'Paused by default until an administrator activates it.' end
  from public.automation_control_types t
  on conflict do nothing;
  return new;
end;
$$;

create trigger organisations_seed_defaults
  after insert on public.organisations
  for each row execute function private.seed_organisation_defaults();

-- -----------------------------------------------------------------------------
-- 4. State-machine enforcement
--    Each stateful table attaches private.enforce_state_machine('<machine>')
--    so invalid transitions are impossible regardless of the caller.
--    Definitions are mirrored in src/lib/state-machines/definitions.ts and a
--    parity test keeps them identical.
-- -----------------------------------------------------------------------------
create table public.state_machines (
  key text primary key check (key ~ '^[a-z][a-z_]*$'),
  description text not null
);

create table public.state_machine_states (
  machine_key text not null references public.state_machines (key) on delete cascade,
  state text not null check (state ~ '^[a-z][a-z_]*$'),
  is_initial boolean not null default false,
  is_terminal boolean not null default false,
  primary key (machine_key, state)
);

create table public.state_machine_transitions (
  machine_key text not null,
  from_state text not null,
  to_state text not null,
  primary key (machine_key, from_state, to_state),
  foreign key (machine_key, from_state) references public.state_machine_states (machine_key, state) on delete cascade,
  foreign key (machine_key, to_state) references public.state_machine_states (machine_key, state) on delete cascade,
  check (from_state <> to_state)
);

create function private.enforce_state_machine()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_machine text := tg_argv[0];
  v_column text := coalesce(tg_argv[1], 'status');
  v_new text := to_jsonb(new) ->> v_column;
  v_old text;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1 from public.state_machine_states s
      where s.machine_key = v_machine and s.state = v_new and s.is_initial
    ) then
      raise exception 'Invalid initial state "%" for state machine "%".', v_new, v_machine
        using errcode = 'RQ001';
    end if;
    return new;
  end if;

  v_old := to_jsonb(old) ->> v_column;
  if v_old is distinct from v_new then
    if not exists (
      select 1 from public.state_machine_transitions t
      where t.machine_key = v_machine and t.from_state = v_old and t.to_state = v_new
    ) then
      raise exception 'Invalid % transition: % -> %.', v_machine, v_old, v_new
        using errcode = 'RQ001';
    end if;
    if to_jsonb(new) ? 'state_entered_at' then
      new := jsonb_populate_record(new, jsonb_build_object('state_entered_at', now()));
    end if;
  end if;
  return new;
end;
$$;

-- Seed helper used by this and later migrations.
create function private.define_state_machine(
  p_machine text,
  p_description text,
  p_initial text[],
  p_terminal text[],
  p_transitions text[][]
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_pair text[];
begin
  insert into public.state_machines (key, description) values (p_machine, p_description)
  on conflict (key) do update set description = excluded.description;

  insert into public.state_machine_states (machine_key, state, is_initial, is_terminal)
  select p_machine, s, s = any (p_initial), s = any (p_terminal)
  from (
    select unnest(p_initial) as s
    union select unnest(p_terminal)
    union select p_transitions[i][1] from generate_subscripts(p_transitions, 1) i
    union select p_transitions[i][2] from generate_subscripts(p_transitions, 1) i
  ) states
  on conflict (machine_key, state) do update
    set is_initial = excluded.is_initial, is_terminal = excluded.is_terminal;

  foreach v_pair slice 1 in array p_transitions loop
    insert into public.state_machine_transitions (machine_key, from_state, to_state)
    values (p_machine, v_pair[1], v_pair[2])
    on conflict do nothing;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Exception queue
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'exception_record',
  'Lifecycle of an operational exception requiring human attention.',
  array['open'],
  array['resolved', 'dismissed'],
  array[
    ['open', 'acknowledged'], ['open', 'resolved'], ['open', 'dismissed'],
    ['acknowledged', 'resolved'], ['acknowledged', 'dismissed'], ['acknowledged', 'open']
  ]
);

create table public.exception_records (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  category text not null check (category ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  severity text not null check (severity in ('info', 'warning', 'error', 'critical')),
  status text not null default 'open',
  title text not null check (char_length(title) between 3 and 300),
  detail text check (detail is null or char_length(detail) <= 4000),
  context jsonb not null default '{}'::jsonb check (jsonb_typeof(context) = 'object'),
  entity_type text,
  entity_id uuid,
  -- Open exceptions sharing a dedupe key are merged (occurrence_count++).
  dedupe_key text,
  occurrence_count int not null default 1 check (occurrence_count >= 1),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  correlation_id uuid,
  assigned_to uuid references public.profiles (id) on delete set null,
  acknowledged_by uuid references public.profiles (id) on delete set null,
  acknowledged_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 2000),
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index exception_records_open_dedupe_idx
  on public.exception_records (organisation_id, dedupe_key)
  where status in ('open', 'acknowledged');
create index exception_records_queue_idx
  on public.exception_records (organisation_id, status, last_seen_at desc);
create index exception_records_entity_idx
  on public.exception_records (organisation_id, entity_type, entity_id);

create trigger exception_records_state_machine
  before insert or update of status on public.exception_records
  for each row execute function private.enforce_state_machine('exception_record');

create trigger exception_records_set_updated_at
  before update on public.exception_records
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. Cost categories (cost_events itself lives with the job engine)
-- -----------------------------------------------------------------------------
create table public.cost_categories (
  key text primary key check (key ~ '^[a-z][a-z_]*$'),
  name text not null,
  default_unit text,
  description text not null
);

insert into public.cost_categories (key, name, default_unit, description) values
  ('discovery_api', 'Business discovery API', 'request', 'Search/discovery calls to business data providers.'),
  ('business_details_api', 'Business details API', 'request', 'Business detail lookups.'),
  ('contact_data_api', 'Contact data API', 'request', 'Contact enrichment lookups.'),
  ('review_retrieval_api', 'Review retrieval API', 'request', 'Review retrieval calls.'),
  ('review_monitoring_api', 'Review monitoring API', 'request', 'Outcome-monitoring status checks.'),
  ('ai_input_tokens', 'AI input tokens', 'token', 'Model input tokens (including cache reads/writes).'),
  ('ai_output_tokens', 'AI output tokens', 'token', 'Model output tokens.'),
  ('outbound_email', 'Outbound email', 'message', 'Email provider sending fees.'),
  ('storage', 'Storage', 'gb_month', 'Object and database storage.'),
  ('database_processing', 'Database processing', 'unit', 'Attributed database compute.'),
  ('human_assessment', 'Human assessment', 'minute', 'Staff time assessing reviews and evidence.'),
  ('human_reporting', 'Human reporting', 'minute', 'Staff time preparing and submitting reports.'),
  ('customer_support', 'Customer support', 'minute', 'Staff time handling customer conversations.'),
  ('payment_processing', 'Payment processing', 'transaction', 'Bank and payment processing fees.');

-- -----------------------------------------------------------------------------
-- 7. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.audit_logs enable row level security;
alter table public.setting_definitions enable row level security;
alter table public.system_settings enable row level security;
alter table public.feature_flags enable row level security;
alter table public.automation_control_types enable row level security;
alter table public.automation_controls enable row level security;
alter table public.state_machines enable row level security;
alter table public.state_machine_states enable row level security;
alter table public.state_machine_transitions enable row level security;
alter table public.exception_records enable row level security;
alter table public.cost_categories enable row level security;

create policy audit_logs_read on public.audit_logs
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('audit.read')));

create policy setting_definitions_read on public.setting_definitions for select to authenticated using (true);

create policy system_settings_read on public.system_settings
  for select to authenticated
  using (organisation_id in (select private.member_org_ids()));

create policy feature_flags_read on public.feature_flags
  for select to authenticated
  using (organisation_id in (select private.member_org_ids()));

create policy automation_control_types_read on public.automation_control_types for select to authenticated using (true);

create policy automation_controls_read on public.automation_controls
  for select to authenticated
  using (organisation_id in (select private.member_org_ids()));

create policy state_machines_read on public.state_machines for select to authenticated using (true);
create policy state_machine_states_read on public.state_machine_states for select to authenticated using (true);
create policy state_machine_transitions_read on public.state_machine_transitions for select to authenticated using (true);

create policy exception_records_read on public.exception_records
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('exceptions.read')));

create policy cost_categories_read on public.cost_categories for select to authenticated using (true);

grant select on public.audit_logs, public.setting_definitions, public.system_settings, public.feature_flags,
  public.automation_control_types, public.automation_controls, public.state_machines,
  public.state_machine_states, public.state_machine_transitions, public.exception_records,
  public.cost_categories to authenticated;

grant all on public.audit_logs, public.setting_definitions, public.system_settings, public.feature_flags,
  public.automation_control_types, public.automation_controls, public.state_machines,
  public.state_machine_states, public.state_machine_transitions, public.exception_records,
  public.cost_categories to service_role;
