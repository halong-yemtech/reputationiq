-- =============================================================================
-- Event-driven automation engine
--
--   domain write + private.publish_event()   (same transaction: transactional outbox)
--        -> domain_events (immutable log) + outbox_events (pending)
--   pg_cron: private.dispatch_outbox()
--        -> background_jobs (one per subscribed handler, idempotent)
--        -> pgmq message {job_id} on the handler's queue
--   Next.js worker route: claim_jobs() -> handler -> complete_job()/fail_job()
--        -> retries with exponential backoff, dead letters, exceptions
--
-- Delivery is AT LEAST ONCE. Every handler must be idempotent; every side
-- effect is keyed by an idempotency key. See docs/ARCHITECTURE.md.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Event catalog
-- -----------------------------------------------------------------------------
create table public.event_types (
  event_type text primary key check (event_type ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  current_version int not null default 1 check (current_version >= 1),
  entity_type text not null check (entity_type ~ '^[a-z][a-z_]*$'),
  description text not null,
  -- High-volume event types can opt out of realtime broadcast.
  broadcast boolean not null default true
);

insert into public.event_types (event_type, current_version, entity_type, description) values
  ('organisation.created', 1, 'organisation', 'An organisation (tenant) was created.'),
  ('membership.created', 1, 'membership', 'A staff member was added to an organisation.'),
  ('membership.updated', 1, 'membership', 'A membership role or status changed.'),
  ('automation.control_changed', 1, 'organisation', 'An automation kill switch was paused or resumed.'),
  ('system.self_test_requested', 1, 'workflow_execution', 'An operator requested an end-to-end pipeline self-test.'),
  ('system.self_test_completed', 1, 'workflow_execution', 'A pipeline self-test finished.'),
  ('job.dead_lettered', 1, 'background_job', 'A job exhausted its retries or failed permanently.'),
  ('job.replayed', 1, 'background_job', 'An operator replayed a dead-lettered job.'),
  ('exception.raised', 1, 'exception_record', 'A new exception requiring attention was recorded.'),
  ('exception.status_changed', 1, 'exception_record', 'An exception was acknowledged, resolved, dismissed or reopened.'),
  ('circuit.opened', 1, 'circuit_breaker', 'A dependency circuit breaker opened after repeated failures.'),
  ('circuit.closed', 1, 'circuit_breaker', 'A dependency circuit breaker closed again.');

-- -----------------------------------------------------------------------------
-- 2. Domain events (immutable) and transactional outbox
-- -----------------------------------------------------------------------------
create table public.domain_events (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  event_type text not null references public.event_types (event_type),
  event_version int not null check (event_version >= 1),
  entity_type text not null,
  entity_id uuid not null,
  correlation_id uuid not null,
  causation_id uuid,
  occurred_at timestamptz not null default now(),
  recorded_at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('user', 'automation', 'system', 'webhook', 'ai')),
  actor_id text,
  source text not null check (char_length(source) between 1 and 100),
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 16384),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 300),
  is_synthetic boolean not null default false,
  unique (organisation_id, idempotency_key)
);

comment on table public.domain_events is 'Append-only business event log. Source of truth for operational metrics.';
comment on column public.domain_events.is_synthetic is 'True for simulation-generated data; analytics must filter or label it.';

create index domain_events_org_seq_idx on public.domain_events (organisation_id, seq desc);
create index domain_events_entity_idx on public.domain_events (organisation_id, entity_type, entity_id, seq);
create index domain_events_type_idx on public.domain_events (organisation_id, event_type, recorded_at);
create index domain_events_correlation_idx on public.domain_events (correlation_id);

create function private.prevent_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.organisations o where o.id = old.organisation_id) then
    return old; -- organisation cascade
  end if;
  raise exception 'domain_events is append-only (% rejected).', tg_op using errcode = '42501';
end;
$$;

create trigger domain_events_append_only
  before update or delete on public.domain_events
  for each row execute function private.prevent_event_mutation();

create table public.outbox_events (
  id bigint generated always as identity primary key,
  event_id uuid not null unique references public.domain_events (id) on delete cascade,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'dispatched', 'failed')),
  attempts int not null default 0,
  available_at timestamptz not null default now(),
  dispatched_at timestamptz,
  jobs_created int,
  last_error text,
  created_at timestamptz not null default now()
);

create index outbox_events_pending_idx on public.outbox_events (available_at, id) where status = 'pending';
create index outbox_events_dispatched_idx on public.outbox_events (dispatched_at) where status = 'dispatched';

create function private.publish_event(
  p_organisation_id uuid,
  p_event_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_metadata jsonb,
  p_idempotency_key text,
  p_actor_type text,
  p_actor_id text,
  p_source text,
  p_correlation_id uuid default null,
  p_causation_id uuid default null,
  p_event_version int default null,
  p_occurred_at timestamptz default null,
  p_is_synthetic boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type public.event_types%rowtype;
  v_id uuid := gen_random_uuid();
  v_existing public.domain_events%rowtype;
  v_correlation uuid;
begin
  select * into v_type from public.event_types t where t.event_type = p_event_type;
  if not found then
    raise exception 'Unknown event type "%".', p_event_type using errcode = '22023';
  end if;
  if p_entity_type is distinct from v_type.entity_type then
    raise exception 'Event "%" requires entity type "%", got "%".', p_event_type, v_type.entity_type, p_entity_type
      using errcode = '22023';
  end if;

  v_correlation := coalesce(
    p_correlation_id,
    (select e.correlation_id from public.domain_events e where e.id = p_causation_id),
    v_id
  );

  insert into public.domain_events (
    id, organisation_id, event_type, event_version, entity_type, entity_id,
    correlation_id, causation_id, occurred_at, actor_type, actor_id, source,
    metadata, idempotency_key, is_synthetic
  ) values (
    v_id, p_organisation_id, p_event_type, coalesce(p_event_version, v_type.current_version),
    p_entity_type, p_entity_id, v_correlation, p_causation_id, coalesce(p_occurred_at, now()),
    p_actor_type, p_actor_id, p_source, coalesce(p_metadata, '{}'::jsonb), p_idempotency_key,
    coalesce(p_is_synthetic, false)
  )
  on conflict (organisation_id, idempotency_key) do nothing;

  if not found then
    -- Duplicate delivery: return the original event, but refuse key reuse
    -- for a different event.
    select * into v_existing from public.domain_events e
    where e.organisation_id = p_organisation_id and e.idempotency_key = p_idempotency_key;
    if v_existing.event_type <> p_event_type or v_existing.entity_id <> p_entity_id then
      raise exception 'Idempotency key "%" was already used for a different event.', p_idempotency_key
        using errcode = 'RQ003';
    end if;
    return v_existing.id;
  end if;

  insert into public.outbox_events (event_id, organisation_id) values (v_id, p_organisation_id);
  return v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Job handlers (mirror of src/server/jobs/registry.ts) and subscriptions
-- -----------------------------------------------------------------------------
create table public.job_handlers (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  description text not null,
  category text not null check (category in ('system', 'business')),
  queue_name text not null check (queue_name in ('jobs_critical', 'jobs_default', 'jobs_bulk')),
  max_attempts int not null default 5 check (max_attempts between 1 and 50),
  backoff_base_seconds int not null default 10 check (backoff_base_seconds between 1 and 3600),
  backoff_max_seconds int not null default 3600 check (backoff_max_seconds between 1 and 86400),
  lease_seconds int not null default 120 check (lease_seconds between 10 and 900),
  control_keys text[] not null default '{}'::text[],
  dependency_key text check (dependency_key is null or dependency_key ~ '^[a-z][a-z0-9_]*:[a-z0-9_.-]+$'),
  is_enabled boolean not null default true,
  check (backoff_max_seconds >= backoff_base_seconds),
  -- Business automation must always respect the master kill switch.
  check (category = 'system' or control_keys @> array['all_automation'])
);

create table public.event_subscriptions (
  event_type text not null references public.event_types (event_type) on delete cascade,
  handler_key text not null references public.job_handlers (key) on delete cascade,
  is_enabled boolean not null default true,
  primary key (event_type, handler_key)
);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values (
  'system.self_test',
  'Round-trips an event through outbox, queue, worker and back to verify the automation pipeline.',
  'system', 'jobs_critical', 3, 2, 30, 60, '{}', null
);

insert into public.event_subscriptions (event_type, handler_key) values
  ('system.self_test_requested', 'system.self_test');

-- -----------------------------------------------------------------------------
-- 4. Workflow definitions and stage executions (pipeline stage tracking)
-- -----------------------------------------------------------------------------
create table public.workflow_definitions (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  name text not null,
  description text not null,
  entity_type text not null,
  version int not null default 1
);

create table public.workflow_stages (
  workflow_key text not null references public.workflow_definitions (key) on delete cascade,
  stage_key text not null check (stage_key ~ '^[a-z][a-z0-9_]*$'),
  position int not null check (position >= 1),
  name text not null,
  sla_seconds int check (sla_seconds is null or sla_seconds > 0),
  primary key (workflow_key, stage_key),
  unique (workflow_key, position)
);

insert into public.workflow_definitions (key, name, description, entity_type) values
  ('system.self_test', 'Pipeline self-test', 'Verifies event publication, dispatch, queueing, worker execution and completion.', 'organisation');
insert into public.workflow_stages (workflow_key, stage_key, position, name, sla_seconds) values
  ('system.self_test', 'round_trip', 1, 'Event round trip', 60);

select private.define_state_machine(
  'workflow_execution',
  'Lifecycle of one workflow stage execution for one entity.',
  array['pending', 'running'],
  array['succeeded', 'cancelled'],
  array[
    ['pending', 'running'], ['pending', 'waiting'], ['pending', 'cancelled'], ['pending', 'failed'],
    ['running', 'waiting'], ['running', 'succeeded'], ['running', 'failed'], ['running', 'cancelled'],
    ['waiting', 'running'], ['waiting', 'succeeded'], ['waiting', 'failed'], ['waiting', 'cancelled'],
    ['failed', 'pending'], ['failed', 'running']
  ]
);

create table public.workflow_executions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  workflow_key text not null,
  stage_key text not null,
  entity_type text not null,
  entity_id uuid not null,
  status text not null default 'pending',
  correlation_id uuid not null default gen_random_uuid(),
  idempotency_key text not null,
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms bigint generated always as (
    case when started_at is not null and completed_at is not null
      then (extract(epoch from (completed_at - started_at)) * 1000)::bigint
    end
  ) stored,
  state_entered_at timestamptz not null default now(),
  last_action text,
  last_success_at timestamptz,
  next_action text,
  next_action_at timestamptz,
  waiting_reason text,
  failure_reason text,
  retry_count int not null default 0 check (retry_count >= 0),
  sla_due_at timestamptz,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  responsible_actor_type text check (responsible_actor_type in ('user', 'automation', 'system', 'webhook', 'ai')),
  responsible_actor_id text,
  paused_at timestamptz,
  paused_by uuid references public.profiles (id) on delete set null,
  pause_reason text,
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workflow_key, stage_key) references public.workflow_stages (workflow_key, stage_key),
  unique (organisation_id, workflow_key, idempotency_key),
  check (completed_at is null or started_at is null or completed_at >= started_at)
);

create index workflow_executions_org_idx on public.workflow_executions (organisation_id, workflow_key, created_at desc);
create index workflow_executions_entity_idx on public.workflow_executions (organisation_id, entity_type, entity_id);
create index workflow_executions_active_idx on public.workflow_executions (organisation_id, status, sla_due_at)
  where status in ('pending', 'running', 'waiting');

create trigger workflow_executions_state_machine
  before insert or update of status on public.workflow_executions
  for each row execute function private.enforce_state_machine('workflow_execution');

create trigger workflow_executions_set_updated_at
  before update on public.workflow_executions
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. Background jobs, dead letters, locks, circuit breakers, worker runs
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'background_job',
  'Lifecycle of one background job (one handler reacting to one event or request).',
  array['queued'],
  array['succeeded', 'cancelled'],
  array[
    ['queued', 'running'], ['queued', 'deferred'], ['queued', 'cancelled'], ['queued', 'dead_lettered'],
    ['running', 'succeeded'], ['running', 'retry_scheduled'], ['running', 'deferred'],
    ['running', 'dead_lettered'], ['running', 'cancelled'],
    ['retry_scheduled', 'running'], ['retry_scheduled', 'deferred'], ['retry_scheduled', 'cancelled'],
    ['retry_scheduled', 'dead_lettered'],
    ['deferred', 'running'], ['deferred', 'cancelled'], ['deferred', 'dead_lettered'],
    ['dead_lettered', 'queued']
  ]
);

create table public.background_jobs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  handler_key text not null references public.job_handlers (key),
  queue_name text not null,
  status text not null default 'queued',
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 65536),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 300),
  event_id uuid references public.domain_events (id) on delete set null,
  correlation_id uuid not null,
  workflow_execution_id uuid references public.workflow_executions (id) on delete set null,
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null check (max_attempts >= 1),
  replay_count int not null default 0,
  run_after timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  locked_by text,
  queue_msg_id bigint,
  waiting_reason text,
  last_error text,
  last_error_class text check (last_error_class is null or last_error_class in ('retryable', 'permanent', 'dependency', 'timeout', 'exhausted')),
  result jsonb,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  last_attempt_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (organisation_id, handler_key, idempotency_key)
);

create index background_jobs_org_created_idx on public.background_jobs (organisation_id, created_at desc);
create index background_jobs_org_status_idx on public.background_jobs (organisation_id, status, completed_at);
create index background_jobs_ready_idx on public.background_jobs (run_after)
  where status in ('queued', 'retry_scheduled', 'deferred');
create index background_jobs_running_lease_idx on public.background_jobs (lease_expires_at) where status = 'running';
create index background_jobs_event_idx on public.background_jobs (event_id);
create index background_jobs_correlation_idx on public.background_jobs (correlation_id);
create index background_jobs_workflow_idx on public.background_jobs (workflow_execution_id);

create trigger background_jobs_state_machine
  before insert or update of status on public.background_jobs
  for each row execute function private.enforce_state_machine('background_job');

create trigger background_jobs_set_updated_at
  before update on public.background_jobs
  for each row execute function private.set_updated_at();

select private.define_state_machine(
  'dead_letter',
  'Operator handling of a dead-lettered job.',
  array['open'],
  array['replayed', 'discarded'],
  array[['open', 'replayed'], ['open', 'discarded']]
);

create table public.dead_letter_jobs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  job_id uuid not null references public.background_jobs (id) on delete cascade,
  handler_key text not null,
  queue_name text not null,
  payload jsonb not null,
  attempts int not null,
  last_error text,
  error_class text,
  status text not null default 'open',
  failed_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 2000),
  state_entered_at timestamptz not null default now()
);

create unique index dead_letter_jobs_open_job_idx on public.dead_letter_jobs (job_id) where status = 'open';
create index dead_letter_jobs_org_idx on public.dead_letter_jobs (organisation_id, status, failed_at desc);

create trigger dead_letter_jobs_state_machine
  before insert or update of status on public.dead_letter_jobs
  for each row execute function private.enforce_state_machine('dead_letter');

create table public.job_locks (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  lock_key text not null check (char_length(lock_key) between 1 and 200),
  holder text not null,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (organisation_id, lock_key)
);

select private.define_state_machine(
  'circuit_breaker',
  'Dependency circuit breaker.',
  array['closed'],
  array[]::text[],
  array[
    ['closed', 'open'], ['open', 'half_open'], ['open', 'closed'],
    ['half_open', 'closed'], ['half_open', 'open']
  ]
);

create table public.circuit_breakers (
  id uuid not null unique default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  dependency_key text not null check (dependency_key ~ '^[a-z][a-z0-9_]*:[a-z0-9_.-]+$'),
  status text not null default 'closed',
  consecutive_failures int not null default 0 check (consecutive_failures >= 0),
  failure_threshold int not null default 5 check (failure_threshold between 1 and 100),
  cooldown_seconds int not null default 60 check (cooldown_seconds between 1 and 86400),
  opened_at timestamptz,
  probe_started_at timestamptz,
  last_failure_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  state_entered_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organisation_id, dependency_key)
);

create trigger circuit_breakers_state_machine
  before insert or update of status on public.circuit_breakers
  for each row execute function private.enforce_state_machine('circuit_breaker');

create trigger circuit_breakers_set_updated_at
  before update on public.circuit_breakers
  for each row execute function private.set_updated_at();

-- Worker runs are infrastructure records shared by all tenants; tenants only
-- ever see derived health information through get_system_health().
create table public.worker_runs (
  id uuid primary key default gen_random_uuid(),
  worker_id text not null,
  trigger text not null default 'cron' check (trigger in ('cron', 'manual', 'dev')),
  status text not null default 'running' check (status in ('running', 'completed', 'failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  events_dispatched int not null default 0,
  jobs_claimed int not null default 0,
  jobs_succeeded int not null default 0,
  jobs_retried int not null default 0,
  jobs_dead_lettered int not null default 0,
  jobs_deferred int not null default 0,
  error text
);

create index worker_runs_started_idx on public.worker_runs (started_at desc);
create index worker_runs_running_idx on public.worker_runs (started_at) where status = 'running';

-- -----------------------------------------------------------------------------
-- 6. Cost events (operational cost ledger)
--    Customer-facing money is integer cents. Operational costs are integer
--    AUD micro-dollars because per-request and per-token costs are sub-cent.
--    Non-AUD costs record their original amount and FX rate.
-- -----------------------------------------------------------------------------
create table public.cost_events (
  id bigint generated always as identity primary key,
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  category_key text not null references public.cost_categories (key),
  amount_micros bigint not null check (amount_micros >= 0),
  original_currency text not null default 'AUD' check (original_currency ~ '^[A-Z]{3}$'),
  original_amount_micros bigint not null check (original_amount_micros >= 0),
  fx_rate_to_aud numeric(18, 8) not null default 1 check (fx_rate_to_aud > 0),
  quantity numeric(20, 6) check (quantity is null or quantity >= 0),
  unit text,
  provider_key text,
  job_id uuid references public.background_jobs (id) on delete set null,
  workflow_execution_id uuid references public.workflow_executions (id) on delete set null,
  entity_type text,
  entity_id uuid,
  correlation_id uuid,
  is_estimate boolean not null default false,
  is_synthetic boolean not null default false,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 300),
  occurred_at timestamptz not null default now(),
  recorded_at timestamptz not null default now(),
  unique (organisation_id, idempotency_key),
  check (original_currency <> 'AUD' or (fx_rate_to_aud = 1 and original_amount_micros = amount_micros)),
  check (amount_micros = round(original_amount_micros * fx_rate_to_aud))
);

create index cost_events_org_time_idx on public.cost_events (organisation_id, occurred_at desc);
create index cost_events_category_idx on public.cost_events (organisation_id, category_key, occurred_at);
create index cost_events_job_idx on public.cost_events (job_id);
create index cost_events_workflow_idx on public.cost_events (workflow_execution_id);

-- -----------------------------------------------------------------------------
-- 7. Queues (Supabase Queues / pgmq)
-- -----------------------------------------------------------------------------
select pgmq.create('jobs_critical');
select pgmq.create('jobs_default');
select pgmq.create('jobs_bulk');

-- -----------------------------------------------------------------------------
-- 8. Engine internals
-- -----------------------------------------------------------------------------

-- Exponential backoff with "equal jitter": uniformly in [cap/2, cap] where
-- cap = min(max, base * 2^(attempt-1)). Never zero, never above max.
create function private.backoff_seconds(p_attempt int, p_base int, p_max int)
returns int
language sql
volatile
set search_path = ''
as $$
  with c as (
    select least(p_max::numeric, p_base::numeric * power(2::numeric, greatest(p_attempt, 1) - 1)) as cap
  )
  select greatest(1, ceil(c.cap / 2 + random() * c.cap / 2))::int from c;
$$;

create function private.raise_exception_record(
  p_organisation_id uuid,
  p_category text,
  p_severity text,
  p_title text,
  p_detail text,
  p_context jsonb,
  p_entity_type text,
  p_entity_id uuid,
  p_dedupe_key text,
  p_correlation_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_inserted boolean;
  v_severities text[] := array['info', 'warning', 'error', 'critical'];
begin
  insert into public.exception_records (
    organisation_id, category, severity, title, detail, context,
    entity_type, entity_id, dedupe_key, correlation_id
  ) values (
    p_organisation_id, p_category, p_severity, left(p_title, 300), left(p_detail, 4000),
    coalesce(p_context, '{}'::jsonb), p_entity_type, p_entity_id, p_dedupe_key, p_correlation_id
  )
  on conflict (organisation_id, dedupe_key) where status in ('open', 'acknowledged')
  do update set
    occurrence_count = public.exception_records.occurrence_count + 1,
    last_seen_at = now(),
    detail = excluded.detail,
    context = excluded.context,
    severity = case
      when array_position(v_severities, excluded.severity) > array_position(v_severities, public.exception_records.severity)
        then excluded.severity
      else public.exception_records.severity
    end
  returning id, (xmax = 0) into v_id, v_inserted;

  if v_inserted then
    perform private.publish_event(
      p_organisation_id, 'exception.raised', 'exception_record', v_id,
      jsonb_build_object('category', p_category, 'severity', p_severity),
      'exception.raised:' || v_id::text,
      'system', null, 'exception-engine', p_correlation_id
    );
  end if;
  return v_id;
end;
$$;

-- Makes deferred jobs waiting for `p_waiting_reason` eligible immediately
-- (bounded). Used when a kill switch resumes or a circuit breaker closes.
create function private.wake_deferred_jobs(p_organisation_id uuid, p_waiting_reason text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_count int := 0;
begin
  for r in
    update public.background_jobs j
    set run_after = now()
    where j.id in (
      select b.id from public.background_jobs b
      where b.organisation_id = p_organisation_id
        and b.status = 'deferred'
        and b.waiting_reason = p_waiting_reason
      limit 5000
    )
    returning j.queue_name, j.queue_msg_id
  loop
    perform pgmq.set_vt(r.queue_name, r.queue_msg_id, 0);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function private.circuit_check(p_organisation_id uuid, p_dependency_key text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cb public.circuit_breakers%rowtype;
begin
  select * into v_cb from public.circuit_breakers c
  where c.organisation_id = p_organisation_id and c.dependency_key = p_dependency_key
  for update;
  if not found or v_cb.status = 'closed' then
    return 'allow';
  end if;
  if v_cb.status = 'open' then
    if now() >= v_cb.opened_at + make_interval(secs => v_cb.cooldown_seconds) then
      update public.circuit_breakers set status = 'half_open', probe_started_at = now()
      where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
      return 'probe';
    end if;
    return 'deny';
  end if;
  -- half_open: one probe at a time; a probe that never reported back is retried.
  if v_cb.probe_started_at is null
     or v_cb.probe_started_at < now() - make_interval(secs => greatest(v_cb.cooldown_seconds, 60)) then
    update public.circuit_breakers set probe_started_at = now()
    where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
    return 'probe';
  end if;
  return 'deny';
end;
$$;

create function private.circuit_record(
  p_organisation_id uuid,
  p_dependency_key text,
  p_success boolean,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cb public.circuit_breakers%rowtype;
  v_failures int;
begin
  insert into public.circuit_breakers (organisation_id, dependency_key)
  values (p_organisation_id, p_dependency_key)
  on conflict do nothing;

  select * into v_cb from public.circuit_breakers c
  where c.organisation_id = p_organisation_id and c.dependency_key = p_dependency_key
  for update;

  if p_success then
    update public.circuit_breakers
    set status = 'closed', consecutive_failures = 0, opened_at = null, probe_started_at = null,
        last_success_at = now()
    where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
    if v_cb.status <> 'closed' then
      perform private.publish_event(
        p_organisation_id, 'circuit.closed', 'circuit_breaker', v_cb.id,
        jsonb_build_object('dependency_key', p_dependency_key),
        'circuit.closed:' || v_cb.id::text || ':' || extract(epoch from clock_timestamp())::text,
        'system', null, 'circuit-breaker'
      );
      perform private.wake_deferred_jobs(p_organisation_id, 'circuit_open:' || p_dependency_key);
    end if;
    return 'closed';
  end if;

  v_failures := v_cb.consecutive_failures + 1;
  if v_cb.status = 'half_open' or (v_cb.status = 'closed' and v_failures >= v_cb.failure_threshold) then
    update public.circuit_breakers
    set status = 'open', consecutive_failures = v_failures, opened_at = now(), probe_started_at = null,
        last_failure_at = now(), last_error = left(p_error, 2000)
    where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
    perform private.publish_event(
      p_organisation_id, 'circuit.opened', 'circuit_breaker', v_cb.id,
      jsonb_build_object('dependency_key', p_dependency_key, 'consecutive_failures', v_failures),
      'circuit.opened:' || v_cb.id::text || ':' || extract(epoch from clock_timestamp())::text,
      'system', null, 'circuit-breaker'
    );
    perform private.raise_exception_record(
      p_organisation_id, 'dependency.circuit_open', 'warning',
      'Dependency unavailable: ' || p_dependency_key,
      p_error,
      jsonb_build_object('dependency_key', p_dependency_key, 'consecutive_failures', v_failures),
      'circuit_breaker', v_cb.id, 'circuit:' || p_dependency_key, null
    );
    return 'open';
  end if;

  update public.circuit_breakers
  set consecutive_failures = v_failures, last_failure_at = now(), last_error = left(p_error, 2000)
  where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
  return v_cb.status;
end;
$$;

create function private.create_job(
  p_organisation_id uuid,
  p_handler_key text,
  p_payload jsonb,
  p_idempotency_key text,
  p_correlation_id uuid,
  p_event_id uuid default null,
  p_delay_seconds int default 0,
  p_workflow_execution_id uuid default null,
  p_is_synthetic boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_handler public.job_handlers%rowtype;
  v_job_id uuid;
  v_msg_id bigint;
  v_delay int := greatest(coalesce(p_delay_seconds, 0), 0);
begin
  select * into v_handler from public.job_handlers h where h.key = p_handler_key;
  if not found then
    raise exception 'Unknown job handler "%".', p_handler_key using errcode = '22023';
  end if;

  insert into public.background_jobs (
    organisation_id, handler_key, queue_name, payload, idempotency_key, event_id,
    correlation_id, workflow_execution_id, max_attempts, run_after, is_synthetic
  ) values (
    p_organisation_id, p_handler_key, v_handler.queue_name, coalesce(p_payload, '{}'::jsonb),
    p_idempotency_key, p_event_id, coalesce(p_correlation_id, gen_random_uuid()),
    p_workflow_execution_id, v_handler.max_attempts, now() + make_interval(secs => v_delay),
    coalesce(p_is_synthetic, false)
  )
  on conflict (organisation_id, handler_key, idempotency_key) do nothing
  returning id into v_job_id;

  if v_job_id is null then
    -- Already created by an earlier (duplicate) dispatch: idempotent no-op.
    select j.id into v_job_id from public.background_jobs j
    where j.organisation_id = p_organisation_id and j.handler_key = p_handler_key
      and j.idempotency_key = p_idempotency_key;
    return v_job_id;
  end if;

  select s into v_msg_id from pgmq.send(v_handler.queue_name, jsonb_build_object('job_id', v_job_id), v_delay) as s;
  update public.background_jobs set queue_msg_id = v_msg_id where id = v_job_id;
  return v_job_id;
end;
$$;

create function private.dispatch_outbox(p_batch_size int default 500)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  s record;
  v_dispatched int := 0;
  v_jobs int;
begin
  for r in
    select o.id as outbox_id, o.attempts, e.id as event_id, e.organisation_id, e.event_type,
           e.correlation_id, e.entity_type, e.entity_id, e.is_synthetic
    from public.outbox_events o
    join public.domain_events e on e.id = o.event_id
    where o.status = 'pending' and o.available_at <= now()
    order by o.id
    limit greatest(1, least(coalesce(p_batch_size, 500), 5000))
    for update of o skip locked
  loop
    begin
      v_jobs := 0;
      for s in
        select h.key
        from public.event_subscriptions es
        join public.job_handlers h on h.key = es.handler_key
        where es.event_type = r.event_type and es.is_enabled and h.is_enabled
        order by h.key
      loop
        perform private.create_job(
          r.organisation_id, s.key, jsonb_build_object('event_id', r.event_id),
          r.event_id::text || ':' || s.key, r.correlation_id, r.event_id, 0,
          -- Link the job to its workflow stage execution when the event is about one.
          (select w.id from public.workflow_executions w
           where r.entity_type = 'workflow_execution' and w.id = r.entity_id
             and w.organisation_id = r.organisation_id),
          r.is_synthetic
        );
        v_jobs := v_jobs + 1;
      end loop;

      update public.outbox_events
      set status = 'dispatched', dispatched_at = now(), jobs_created = v_jobs,
          attempts = attempts + 1, last_error = null
      where id = r.outbox_id;
      v_dispatched := v_dispatched + 1;
    exception when others then
      update public.outbox_events
      set attempts = attempts + 1,
          last_error = left(sqlerrm, 2000),
          status = case when attempts + 1 >= 10 then 'failed' else 'pending' end,
          available_at = now() + make_interval(secs => private.backoff_seconds(attempts + 1, 5, 600))
      where id = r.outbox_id;
      if r.attempts + 1 >= 10 then
        perform private.raise_exception_record(
          r.organisation_id, 'outbox.dispatch_failed', 'critical',
          'Event could not be dispatched: ' || r.event_type, sqlerrm,
          jsonb_build_object('event_id', r.event_id, 'outbox_id', r.outbox_id),
          null, null, 'outbox:' || r.outbox_id::text, r.correlation_id
        );
      end if;
    end;
  end loop;
  return v_dispatched;
end;
$$;

create function private.dead_letter_job(p_job_id uuid, p_error text, p_error_class text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
  v_dead_letter_id uuid;
begin
  update public.background_jobs
  set status = 'dead_lettered', completed_at = now(), last_error = left(p_error, 2000),
      last_error_class = p_error_class, lease_token = null, lease_expires_at = null,
      waiting_reason = null
  where id = p_job_id
  returning * into v_job;

  insert into public.dead_letter_jobs (
    organisation_id, job_id, handler_key, queue_name, payload, attempts, last_error, error_class
  ) values (
    v_job.organisation_id, v_job.id, v_job.handler_key, v_job.queue_name, v_job.payload,
    v_job.attempts, left(p_error, 2000), p_error_class
  )
  returning id into v_dead_letter_id;

  if v_job.workflow_execution_id is not null then
    update public.workflow_executions
    set status = 'failed', completed_at = now(), failure_reason = left(p_error, 2000),
        waiting_reason = null, next_action = 'Operator review of dead-lettered job', next_action_at = null
    where id = v_job.workflow_execution_id and status in ('pending', 'running', 'waiting');
  end if;

  perform private.publish_event(
    v_job.organisation_id, 'job.dead_lettered', 'background_job', v_job.id,
    jsonb_build_object('handler_key', v_job.handler_key, 'attempts', v_job.attempts,
                       'error_class', p_error_class, 'dead_letter_id', v_dead_letter_id),
    'job.dead_lettered:' || v_dead_letter_id::text,
    'system', null, 'job-engine', v_job.correlation_id, v_job.event_id
  );

  perform private.raise_exception_record(
    v_job.organisation_id, 'job.dead_lettered', 'error',
    'Background job failed permanently: ' || v_job.handler_key,
    p_error,
    jsonb_build_object('job_id', v_job.id, 'dead_letter_id', v_dead_letter_id,
                       'attempts', v_job.attempts, 'error_class', p_error_class),
    'background_job', v_job.id, 'dead_letter:' || v_job.id::text, v_job.correlation_id
  );
  return v_dead_letter_id;
end;
$$;

create function private.reap_expired_job_leases()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  -- The pgmq message becomes visible again after lease + grace, so the job
  -- is re-claimed automatically; this only keeps the recorded state honest.
  update public.background_jobs
  set status = 'retry_scheduled', waiting_reason = 'lease_expired', lease_token = null,
      lease_expires_at = null, run_after = now(),
      last_error = coalesce(last_error, 'Worker lease expired before the job reported completion.'),
      last_error_class = coalesce(last_error_class, 'timeout')
  where status = 'running' and lease_expires_at < now() - interval '30 seconds';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Worker RPCs (service_role only)
-- -----------------------------------------------------------------------------
create type public.claimed_job as (
  job_id uuid,
  organisation_id uuid,
  handler_key text,
  queue_name text,
  payload jsonb,
  attempt int,
  max_attempts int,
  lease_token uuid,
  lease_expires_at timestamptz,
  lease_seconds int,
  correlation_id uuid,
  workflow_execution_id uuid,
  is_synthetic boolean,
  event jsonb
);

create function public.claim_jobs(p_queue_name text, p_batch_size int, p_worker_id text)
returns setof public.claimed_job
language plpgsql
security definer
set search_path = ''
as $$
declare
  m record;
  v_job public.background_jobs%rowtype;
  v_handler public.job_handlers%rowtype;
  v_blocked text[];
  v_circuit text;
  v_token uuid;
  v_delay int;
  v_out public.claimed_job;
begin
  if p_queue_name not in ('jobs_critical', 'jobs_default', 'jobs_bulk') then
    raise exception 'Unknown queue "%".', p_queue_name using errcode = '22023';
  end if;

  for m in select * from pgmq.read(p_queue_name, 30, least(greatest(coalesce(p_batch_size, 10), 1), 100)) loop
    select * into v_job from public.background_jobs j
    where j.id = private.try_uuid(m.message ->> 'job_id')
    for update skip locked;

    if not found then
      if not exists (select 1 from public.background_jobs j where j.id = private.try_uuid(m.message ->> 'job_id')) then
        perform pgmq.archive(p_queue_name, m.msg_id); -- orphan message
      end if;
      continue; -- otherwise another transaction holds the row; message reappears after 30s
    end if;

    if v_job.queue_msg_id is distinct from m.msg_id
       or v_job.status in ('succeeded', 'cancelled', 'dead_lettered') then
      perform pgmq.archive(p_queue_name, m.msg_id); -- stale or duplicate delivery
      continue;
    end if;

    select * into v_handler from public.job_handlers h where h.key = v_job.handler_key;

    -- Gate 1: handler disabled globally.
    if not v_handler.is_enabled then
      update public.background_jobs
      set status = 'deferred', waiting_reason = 'handler_disabled', run_after = now() + interval '5 minutes'
      where id = v_job.id;
      perform pgmq.set_vt(p_queue_name, m.msg_id, 300);
      continue;
    end if;

    -- Gate 2: automation kill switches (fail closed).
    v_blocked := private.blocking_controls(v_job.organisation_id, v_handler.control_keys);
    if cardinality(v_blocked) > 0 then
      update public.background_jobs
      set status = 'deferred', waiting_reason = 'paused:' || array_to_string(v_blocked, ','),
          run_after = now() + interval '5 minutes', lease_token = null, lease_expires_at = null
      where id = v_job.id;
      perform pgmq.set_vt(p_queue_name, m.msg_id, 300);
      continue;
    end if;

    -- Gate 3: individually paused workflow execution.
    if v_job.workflow_execution_id is not null and exists (
      select 1 from public.workflow_executions w where w.id = v_job.workflow_execution_id and w.paused_at is not null
    ) then
      update public.background_jobs
      set status = 'deferred', waiting_reason = 'workflow_paused', run_after = now() + interval '5 minutes',
          lease_token = null, lease_expires_at = null
      where id = v_job.id;
      perform pgmq.set_vt(p_queue_name, m.msg_id, 300);
      continue;
    end if;

    -- Gate 4: retry budget (covers workers that died mid-attempt).
    if v_job.attempts >= v_job.max_attempts then
      perform private.dead_letter_job(
        v_job.id,
        coalesce(v_job.last_error, 'Retry budget exhausted after the worker lease expired.'),
        'exhausted'
      );
      perform pgmq.archive(p_queue_name, m.msg_id);
      continue;
    end if;

    -- Gate 5: dependency circuit breaker.
    if v_handler.dependency_key is not null then
      v_circuit := private.circuit_check(v_job.organisation_id, v_handler.dependency_key);
      if v_circuit = 'deny' then
        select greatest(5, ceil(extract(epoch from (c.opened_at + make_interval(secs => c.cooldown_seconds) - now()))))::int
        into v_delay
        from public.circuit_breakers c
        where c.organisation_id = v_job.organisation_id and c.dependency_key = v_handler.dependency_key;
        v_delay := coalesce(v_delay, 30);
        update public.background_jobs
        set status = 'deferred', waiting_reason = 'circuit_open:' || v_handler.dependency_key,
            run_after = now() + make_interval(secs => v_delay), lease_token = null, lease_expires_at = null
        where id = v_job.id;
        perform pgmq.set_vt(p_queue_name, m.msg_id, v_delay);
        continue;
      end if;
    end if;

    v_token := gen_random_uuid();
    update public.background_jobs
    set status = 'running', attempts = attempts + 1, lease_token = v_token,
        lease_expires_at = now() + make_interval(secs => v_handler.lease_seconds),
        locked_by = left(p_worker_id, 200), started_at = coalesce(started_at, now()),
        last_attempt_at = now(), waiting_reason = null
    where id = v_job.id
    returning * into v_job;

    -- Keep the message invisible for the lease plus a grace period.
    perform pgmq.set_vt(p_queue_name, m.msg_id, v_handler.lease_seconds + 15);

    if v_job.workflow_execution_id is not null then
      update public.workflow_executions
      set status = 'running', started_at = coalesce(started_at, now()), waiting_reason = null,
          last_action = 'Job ' || v_job.handler_key || ' attempt ' || v_job.attempts || ' started'
      where id = v_job.workflow_execution_id and status in ('pending', 'running', 'waiting');
    end if;

    v_out.job_id := v_job.id;
    v_out.organisation_id := v_job.organisation_id;
    v_out.handler_key := v_job.handler_key;
    v_out.queue_name := v_job.queue_name;
    v_out.payload := v_job.payload;
    v_out.attempt := v_job.attempts;
    v_out.max_attempts := v_job.max_attempts;
    v_out.lease_token := v_token;
    v_out.lease_expires_at := v_job.lease_expires_at;
    v_out.lease_seconds := v_handler.lease_seconds;
    v_out.correlation_id := v_job.correlation_id;
    v_out.workflow_execution_id := v_job.workflow_execution_id;
    v_out.is_synthetic := v_job.is_synthetic;
    v_out.event := (
      select jsonb_build_object(
        'id', e.id, 'event_type', e.event_type, 'event_version', e.event_version,
        'entity_type', e.entity_type, 'entity_id', e.entity_id, 'correlation_id', e.correlation_id,
        'causation_id', e.causation_id, 'occurred_at', e.occurred_at, 'actor_type', e.actor_type,
        'actor_id', e.actor_id, 'source', e.source, 'metadata', e.metadata,
        'idempotency_key', e.idempotency_key, 'is_synthetic', e.is_synthetic
      )
      from public.domain_events e where e.id = v_job.event_id
    );
    return next v_out;
  end loop;
end;
$$;

create function public.complete_job(p_job_id uuid, p_lease_token uuid, p_result jsonb default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
  v_dependency text;
begin
  update public.background_jobs
  set status = 'succeeded', completed_at = now(), result = p_result, lease_token = null,
      lease_expires_at = null, waiting_reason = null
  where id = p_job_id and lease_token = p_lease_token and status = 'running'
  returning * into v_job;
  if not found then
    return false; -- lease lost: another worker owns (or finished) this job
  end if;

  perform pgmq.delete(v_job.queue_name, v_job.queue_msg_id);

  select h.dependency_key into v_dependency from public.job_handlers h where h.key = v_job.handler_key;
  if v_dependency is not null then
    perform private.circuit_record(v_job.organisation_id, v_dependency, true);
  end if;
  return true;
end;
$$;

create function public.fail_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_error text,
  p_error_class text,
  p_retry_after_seconds int default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
  v_handler public.job_handlers%rowtype;
  v_delay int;
begin
  if p_error_class not in ('retryable', 'permanent', 'dependency', 'timeout') then
    raise exception 'Unknown error class "%".', p_error_class using errcode = '22023';
  end if;

  select * into v_job from public.background_jobs j
  where j.id = p_job_id and j.lease_token = p_lease_token and j.status = 'running'
  for update;
  if not found then
    return 'lease_lost';
  end if;
  select * into v_handler from public.job_handlers h where h.key = v_job.handler_key;

  if p_error_class = 'dependency' and v_handler.dependency_key is not null then
    perform private.circuit_record(v_job.organisation_id, v_handler.dependency_key, false, p_error);
  end if;

  if p_error_class = 'permanent' or v_job.attempts >= v_job.max_attempts then
    perform private.dead_letter_job(v_job.id, p_error, p_error_class);
    perform pgmq.archive(v_job.queue_name, v_job.queue_msg_id);
    return 'dead_lettered';
  end if;

  -- A provider's Retry-After hint wins over computed backoff, clamped to 1 s..24 h.
  v_delay := coalesce(
    least(greatest(p_retry_after_seconds, 1), 86400),
    private.backoff_seconds(v_job.attempts, v_handler.backoff_base_seconds, v_handler.backoff_max_seconds)
  );

  update public.background_jobs
  set status = 'retry_scheduled', last_error = left(p_error, 2000), last_error_class = p_error_class,
      run_after = now() + make_interval(secs => v_delay), lease_token = null, lease_expires_at = null,
      waiting_reason = 'retry_backoff'
  where id = v_job.id;
  perform pgmq.set_vt(v_job.queue_name, v_job.queue_msg_id, v_delay);

  if v_job.workflow_execution_id is not null then
    update public.workflow_executions
    set status = 'waiting', retry_count = retry_count + 1,
        waiting_reason = 'Retry ' || v_job.attempts || '/' || v_job.max_attempts || ' after: ' || left(p_error, 300),
        next_action = 'Retry ' || v_job.handler_key, next_action_at = now() + make_interval(secs => v_delay)
    where id = v_job.workflow_execution_id and status in ('pending', 'running', 'waiting');
  end if;
  return 'retry_scheduled';
end;
$$;

create function public.defer_job(p_job_id uuid, p_lease_token uuid, p_delay_seconds int, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
  v_delay int := least(greatest(coalesce(p_delay_seconds, 30), 1), 86400);
begin
  -- A deferral is not a failed attempt (e.g. lock busy, provider rate limit).
  update public.background_jobs
  set status = 'deferred', attempts = greatest(attempts - 1, 0), waiting_reason = left(p_reason, 200),
      run_after = now() + make_interval(secs => v_delay), lease_token = null, lease_expires_at = null
  where id = p_job_id and lease_token = p_lease_token and status = 'running'
  returning * into v_job;
  if not found then
    return false;
  end if;
  perform pgmq.set_vt(v_job.queue_name, v_job.queue_msg_id, v_delay);
  return true;
end;
$$;

create function public.dispatch_outbox(p_batch_size int default 500)
returns int
language sql
security definer
set search_path = ''
as $$
  select private.dispatch_outbox(p_batch_size);
$$;

create function public.enqueue_job(
  p_organisation_id uuid,
  p_handler_key text,
  p_payload jsonb,
  p_idempotency_key text,
  p_delay_seconds int default 0,
  p_correlation_id uuid default null,
  p_workflow_execution_id uuid default null
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select private.create_job(
    p_organisation_id, p_handler_key, p_payload, p_idempotency_key,
    p_correlation_id, null, p_delay_seconds, p_workflow_execution_id
  );
$$;

create function public.publish_event(
  p_organisation_id uuid,
  p_event_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_metadata jsonb,
  p_idempotency_key text,
  p_actor_type text,
  p_actor_id text,
  p_source text,
  p_correlation_id uuid default null,
  p_causation_id uuid default null,
  p_is_synthetic boolean default false
)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select private.publish_event(
    p_organisation_id, p_event_type, p_entity_type, p_entity_id, p_metadata, p_idempotency_key,
    p_actor_type, p_actor_id, p_source, p_correlation_id, p_causation_id, null, null, p_is_synthetic
  );
$$;

create function public.acquire_job_lock(p_organisation_id uuid, p_lock_key text, p_holder text, p_ttl_seconds int)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean;
begin
  insert into public.job_locks (organisation_id, lock_key, holder, expires_at)
  values (p_organisation_id, p_lock_key, p_holder,
          now() + make_interval(secs => least(greatest(p_ttl_seconds, 1), 3600)))
  on conflict (organisation_id, lock_key) do update
    set holder = excluded.holder, acquired_at = now(), expires_at = excluded.expires_at
    where public.job_locks.expires_at < now() or public.job_locks.holder = excluded.holder
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

create function public.release_job_lock(p_organisation_id uuid, p_lock_key text, p_holder text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.job_locks
  where organisation_id = p_organisation_id and lock_key = p_lock_key and holder = p_holder;
  return found;
end;
$$;

create function public.record_cost_event(
  p_organisation_id uuid,
  p_category_key text,
  p_original_amount_micros bigint,
  p_original_currency text,
  p_fx_rate_to_aud numeric,
  p_idempotency_key text,
  p_quantity numeric default null,
  p_unit text default null,
  p_provider_key text default null,
  p_job_id uuid default null,
  p_workflow_execution_id uuid default null,
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_correlation_id uuid default null,
  p_is_estimate boolean default false,
  p_is_synthetic boolean default false
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  -- Rounded to the stored precision so the amount check holds exactly.
  v_rate numeric := round(case when upper(p_original_currency) = 'AUD' then 1 else p_fx_rate_to_aud end, 8);
  v_amount bigint;
begin
  if v_rate is null or v_rate <= 0 then
    raise exception 'A positive FX rate is required for % costs.', p_original_currency using errcode = '22023';
  end if;
  v_amount := round(p_original_amount_micros * v_rate);

  insert into public.cost_events (
    organisation_id, category_key, amount_micros, original_currency, original_amount_micros,
    fx_rate_to_aud, quantity, unit, provider_key, job_id, workflow_execution_id, entity_type,
    entity_id, correlation_id, is_estimate, is_synthetic, idempotency_key
  ) values (
    p_organisation_id, p_category_key, v_amount, upper(p_original_currency), p_original_amount_micros,
    v_rate, p_quantity, p_unit, p_provider_key, p_job_id, p_workflow_execution_id, p_entity_type,
    p_entity_id, p_correlation_id, p_is_estimate, p_is_synthetic, p_idempotency_key
  )
  on conflict (organisation_id, idempotency_key) do nothing
  returning id into v_id;

  -- Accumulators are only incremented for a newly inserted cost (idempotent).
  if v_id is not null then
    if p_job_id is not null then
      update public.background_jobs set cost_micros = cost_micros + v_amount where id = p_job_id;
    end if;
    if p_workflow_execution_id is not null then
      update public.workflow_executions set cost_micros = cost_micros + v_amount where id = p_workflow_execution_id;
    end if;
  else
    select c.id into v_id from public.cost_events c
    where c.organisation_id = p_organisation_id and c.idempotency_key = p_idempotency_key;
  end if;
  return v_id;
end;
$$;

create function public.start_worker_run(p_worker_id text, p_trigger text default 'cron')
returns uuid
language sql
security definer
set search_path = ''
as $$
  insert into public.worker_runs (worker_id, trigger) values (left(p_worker_id, 200), p_trigger) returning id;
$$;

create function public.finish_worker_run(
  p_run_id uuid,
  p_status text,
  p_events_dispatched int,
  p_jobs_claimed int,
  p_jobs_succeeded int,
  p_jobs_retried int,
  p_jobs_dead_lettered int,
  p_jobs_deferred int,
  p_error text default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.worker_runs
  set status = p_status, finished_at = now(), events_dispatched = p_events_dispatched,
      jobs_claimed = p_jobs_claimed, jobs_succeeded = p_jobs_succeeded, jobs_retried = p_jobs_retried,
      jobs_dead_lettered = p_jobs_dead_lettered, jobs_deferred = p_jobs_deferred, error = left(p_error, 2000)
  where id = p_run_id;
$$;

-- -----------------------------------------------------------------------------
-- 10. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.event_types enable row level security;
alter table public.domain_events enable row level security;
alter table public.outbox_events enable row level security;
alter table public.job_handlers enable row level security;
alter table public.event_subscriptions enable row level security;
alter table public.workflow_definitions enable row level security;
alter table public.workflow_stages enable row level security;
alter table public.workflow_executions enable row level security;
alter table public.background_jobs enable row level security;
alter table public.dead_letter_jobs enable row level security;
alter table public.job_locks enable row level security;
alter table public.circuit_breakers enable row level security;
alter table public.worker_runs enable row level security;
alter table public.cost_events enable row level security;

create policy event_types_read on public.event_types for select to authenticated using (true);
create policy job_handlers_read on public.job_handlers for select to authenticated using (true);
create policy event_subscriptions_read on public.event_subscriptions for select to authenticated using (true);
create policy workflow_definitions_read on public.workflow_definitions for select to authenticated using (true);
create policy workflow_stages_read on public.workflow_stages for select to authenticated using (true);

create policy domain_events_read on public.domain_events
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('events.read')));

create policy workflow_executions_read on public.workflow_executions
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('automation.read')));

create policy background_jobs_read on public.background_jobs
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('automation.read')));

create policy dead_letter_jobs_read on public.dead_letter_jobs
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('automation.read')));

create policy circuit_breakers_read on public.circuit_breakers
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('automation.read')));

create policy cost_events_read on public.cost_events
  for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('costs.read')));

-- outbox_events, job_locks and worker_runs: no authenticated access at all.

grant select on public.event_types, public.domain_events, public.job_handlers, public.event_subscriptions,
  public.workflow_definitions, public.workflow_stages, public.workflow_executions, public.background_jobs,
  public.dead_letter_jobs, public.circuit_breakers, public.cost_events to authenticated;

grant all on public.event_types, public.domain_events, public.outbox_events, public.job_handlers,
  public.event_subscriptions, public.workflow_definitions, public.workflow_stages, public.workflow_executions,
  public.background_jobs, public.dead_letter_jobs, public.job_locks, public.circuit_breakers,
  public.worker_runs, public.cost_events to service_role;

-- Worker-facing RPCs are callable by the service role only.
revoke execute on function
  public.claim_jobs(text, int, text),
  public.complete_job(uuid, uuid, jsonb),
  public.fail_job(uuid, uuid, text, text, int),
  public.defer_job(uuid, uuid, int, text),
  public.dispatch_outbox(int),
  public.enqueue_job(uuid, text, jsonb, text, int, uuid, uuid),
  public.publish_event(uuid, text, text, uuid, jsonb, text, text, text, text, uuid, uuid, boolean),
  public.acquire_job_lock(uuid, text, text, int),
  public.release_job_lock(uuid, text, text),
  public.record_cost_event(uuid, text, bigint, text, numeric, text, numeric, text, text, uuid, uuid, text, uuid, uuid, boolean, boolean),
  public.start_worker_run(text, text),
  public.finish_worker_run(uuid, text, int, int, int, int, int, int, text)
from public, anon, authenticated;

grant execute on function
  public.claim_jobs(text, int, text),
  public.complete_job(uuid, uuid, jsonb),
  public.fail_job(uuid, uuid, text, text, int),
  public.defer_job(uuid, uuid, int, text),
  public.dispatch_outbox(int),
  public.enqueue_job(uuid, text, jsonb, text, int, uuid, uuid),
  public.publish_event(uuid, text, text, uuid, jsonb, text, text, text, text, uuid, uuid, boolean),
  public.acquire_job_lock(uuid, text, text, int),
  public.release_job_lock(uuid, text, text),
  public.record_cost_event(uuid, text, bigint, text, numeric, text, numeric, text, text, uuid, uuid, text, uuid, uuid, boolean, boolean),
  public.start_worker_run(text, text),
  public.finish_worker_run(uuid, text, int, int, int, int, int, int, text)
to service_role;
