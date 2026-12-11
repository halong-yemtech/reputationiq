-- =============================================================================
-- User-facing RPC API for Phase 1: session context, organisations, staff,
-- automation controls, self-tests, dead letters, circuit breakers, exceptions,
-- settings and the control-centre / system-health snapshots.
--
-- Every mutating function: checks a permission, changes state, writes the
-- audit log and publishes a domain event in the same transaction.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Session context
-- -----------------------------------------------------------------------------
create function public.get_my_context()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', (
      select jsonb_build_object('id', p.id, 'email', p.email, 'full_name', p.full_name)
      from public.profiles p where p.id = (select auth.uid())
    ),
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'membership_id', m.id,
        'organisation_id', o.id,
        'organisation_name', o.name,
        'organisation_slug', o.slug,
        'execution_mode', o.execution_mode,
        'role_key', r.key,
        'role_name', r.name,
        'role_rank', r.rank,
        'permissions', (
          select coalesce(jsonb_agg(rp.permission_key order by rp.permission_key), '[]'::jsonb)
          from public.role_permissions rp where rp.role_key = m.role_key
        )
      ) order by o.name)
      from public.memberships m
      join public.organisations o on o.id = m.organisation_id
      join public.roles r on r.key = m.role_key
      where m.profile_id = (select auth.uid()) and m.status = 'active'
    ), '[]'::jsonb)
  );
$$;

-- -----------------------------------------------------------------------------
-- Organisations and staff
-- -----------------------------------------------------------------------------
create function public.create_organisation(p_name text, p_slug text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text;
  v_org uuid;
  v_membership uuid;
begin
  if v_user is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if char_length(v_name) not between 2 and 200 then
    raise exception 'Organisation name must be between 2 and 200 characters.' using errcode = '22023';
  end if;
  v_slug := coalesce(nullif(private.slugify(p_slug), ''), private.slugify(v_name));
  if v_slug = '' then
    v_slug := 'org';
  end if;
  if exists (select 1 from public.organisations o where o.slug = v_slug) then
    v_slug := left(v_slug, 50) || '-' || substr(md5(gen_random_uuid()::text), 1, 6);
  end if;

  insert into public.organisations (name, slug) values (v_name, v_slug) returning id into v_org;
  insert into public.memberships (organisation_id, profile_id, role_key)
  values (v_org, v_user, 'owner') returning id into v_membership;

  perform private.publish_event(
    v_org, 'organisation.created', 'organisation', v_org,
    jsonb_build_object('slug', v_slug), 'organisation.created:' || v_org::text,
    'user', v_user::text, 'onboarding'
  );
  perform private.publish_event(
    v_org, 'membership.created', 'membership', v_membership,
    jsonb_build_object('role_key', 'owner'), 'membership.created:' || v_membership::text,
    'user', v_user::text, 'onboarding'
  );
  perform private.write_audit(
    v_org, 'user', v_user::text, 'organisation.created', 'organisation', v_org::text,
    null, null, jsonb_build_object('name', v_name, 'slug', v_slug), null, 'onboarding'
  );
  return v_org;
end;
$$;

create function public.add_member_by_email(p_organisation_id uuid, p_email text, p_role_key text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'members.manage');
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_profile uuid;
  v_membership uuid;
begin
  if private.role_rank(p_role_key) is null then
    raise exception 'Unknown role "%".', p_role_key using errcode = '22023';
  end if;
  if private.role_rank(p_role_key) > private.caller_role_rank(p_organisation_id) then
    raise exception 'You cannot grant a role ranked above your own.' using errcode = '42501';
  end if;
  select p.id into v_profile from public.profiles p where lower(p.email) = v_email;
  if v_profile is null then
    raise exception 'No user account exists for %. Create the user in Supabase Auth first.', v_email
      using errcode = 'P0002';
  end if;

  insert into public.memberships (organisation_id, profile_id, role_key)
  values (p_organisation_id, v_profile, p_role_key)
  on conflict (organisation_id, profile_id) do nothing
  returning id into v_membership;
  if v_membership is null then
    raise exception '% is already a member of this organisation.', v_email using errcode = '23505';
  end if;

  perform private.publish_event(
    p_organisation_id, 'membership.created', 'membership', v_membership,
    jsonb_build_object('role_key', p_role_key), 'membership.created:' || v_membership::text,
    'user', v_user::text, 'staff_admin'
  );
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'membership.created', 'membership', v_membership::text,
    null, null, jsonb_build_object('profile_id', v_profile, 'role_key', p_role_key), null, 'staff_admin'
  );
  return v_membership;
end;
$$;

create function public.update_membership(p_membership_id uuid, p_role_key text, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.memberships%rowtype;
  v_user uuid;
  v_caller_rank int;
begin
  select * into v_target from public.memberships m where m.id = p_membership_id for update;
  if not found then
    raise exception 'Membership not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_target.organisation_id, 'members.manage');
  v_caller_rank := private.caller_role_rank(v_target.organisation_id);

  if p_status not in ('active', 'suspended') then
    raise exception 'Unknown membership status "%".', p_status using errcode = '22023';
  end if;
  if private.role_rank(p_role_key) is null then
    raise exception 'Unknown role "%".', p_role_key using errcode = '22023';
  end if;
  if private.role_rank(v_target.role_key) > v_caller_rank or private.role_rank(p_role_key) > v_caller_rank then
    raise exception 'You cannot modify or grant a role ranked above your own.' using errcode = '42501';
  end if;
  if v_target.role_key = p_role_key and v_target.status = p_status then
    return;
  end if;

  update public.memberships set role_key = p_role_key, status = p_status where id = p_membership_id;

  perform private.publish_event(
    v_target.organisation_id, 'membership.updated', 'membership', p_membership_id,
    jsonb_build_object('role_key', p_role_key, 'status', p_status,
                       'previous_role_key', v_target.role_key, 'previous_status', v_target.status),
    'membership.updated:' || p_membership_id::text || ':' || gen_random_uuid()::text,
    'user', v_user::text, 'staff_admin'
  );
  perform private.write_audit(
    v_target.organisation_id, 'user', v_user::text, 'membership.updated', 'membership', p_membership_id::text,
    null,
    jsonb_build_object('role_key', v_target.role_key, 'status', v_target.status),
    jsonb_build_object('role_key', p_role_key, 'status', p_status),
    null, 'staff_admin'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Automation kill switches
-- -----------------------------------------------------------------------------
create function public.set_automation_control(
  p_organisation_id uuid,
  p_control_key text,
  p_paused boolean,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(
    p_organisation_id, case when p_paused then 'automation.pause' else 'automation.resume' end
  );
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before public.automation_controls%rowtype;
  v_after public.automation_controls%rowtype;
  r record;
begin
  if p_paused is null then
    raise exception 'p_paused is required.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.automation_control_types t where t.key = p_control_key) then
    raise exception 'Unknown automation control "%".', p_control_key using errcode = '22023';
  end if;
  if not p_paused and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'A reason of at least 5 characters is required to resume automation.' using errcode = '22023';
  end if;
  if char_length(coalesce(v_reason, '')) > 500 then
    raise exception 'Reason must be at most 500 characters.' using errcode = '22023';
  end if;

  insert into public.automation_controls (organisation_id, control_key, is_paused)
  values (p_organisation_id, p_control_key, true)
  on conflict do nothing;

  select * into v_before from public.automation_controls c
  where c.organisation_id = p_organisation_id and c.control_key = p_control_key
  for update;

  if v_before.is_paused = p_paused then
    return to_jsonb(v_before); -- idempotent no-op
  end if;

  update public.automation_controls
  set is_paused = p_paused, reason = v_reason, changed_by = v_user, changed_at = now()
  where organisation_id = p_organisation_id and control_key = p_control_key
  returning * into v_after;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text,
    case when p_paused then 'automation_control.paused' else 'automation_control.resumed' end,
    'automation_control', p_control_key, v_reason,
    jsonb_build_object('is_paused', v_before.is_paused), jsonb_build_object('is_paused', p_paused),
    null, 'control_centre'
  );
  perform private.publish_event(
    p_organisation_id, 'automation.control_changed', 'organisation', p_organisation_id,
    jsonb_build_object('control_key', p_control_key, 'is_paused', p_paused),
    'automation.control_changed:' || gen_random_uuid()::text,
    'user', v_user::text, 'control_centre'
  );

  -- Resuming wakes jobs that were deferred because of this switch (bounded).
  if not p_paused then
    for r in
      update public.background_jobs j
      set run_after = now()
      where j.id in (
        select b.id from public.background_jobs b
        where b.organisation_id = p_organisation_id
          and b.status = 'deferred'
          and b.waiting_reason like 'paused:%'
          and p_control_key = any (string_to_array(substr(b.waiting_reason, 8), ','))
        limit 5000
      )
      returning j.queue_name, j.queue_msg_id
    loop
      perform pgmq.set_vt(r.queue_name, r.queue_msg_id, 0);
    end loop;
  end if;

  return to_jsonb(v_after);
end;
$$;

create function public.set_workflow_execution_paused(p_execution_id uuid, p_paused boolean, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exec public.workflow_executions%rowtype;
  v_user uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  r record;
begin
  select * into v_exec from public.workflow_executions w where w.id = p_execution_id for update;
  if not found then
    raise exception 'Workflow execution not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(
    v_exec.organisation_id, case when p_paused then 'automation.pause' else 'automation.resume' end
  );
  if not p_paused and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'A reason of at least 5 characters is required to resume a workflow.' using errcode = '22023';
  end if;
  if (v_exec.paused_at is not null) = p_paused then
    return;
  end if;

  update public.workflow_executions
  set paused_at = case when p_paused then now() end,
      paused_by = case when p_paused then v_user end,
      pause_reason = v_reason
  where id = p_execution_id;

  perform private.write_audit(
    v_exec.organisation_id, 'user', v_user::text,
    case when p_paused then 'workflow_execution.paused' else 'workflow_execution.resumed' end,
    'workflow_execution', p_execution_id::text, v_reason, null, null, v_exec.correlation_id, 'control_centre'
  );

  if not p_paused then
    for r in
      update public.background_jobs j set run_after = now()
      where j.workflow_execution_id = p_execution_id and j.status = 'deferred' and j.waiting_reason = 'workflow_paused'
      returning j.queue_name, j.queue_msg_id
    loop
      perform pgmq.set_vt(r.queue_name, r.queue_msg_id, 0);
    end loop;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Pipeline self-test (a real end-to-end vertical slice through the engine)
-- -----------------------------------------------------------------------------
create function public.request_pipeline_self_test(p_organisation_id uuid, p_simulated_failures int default 0)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'jobs.manage');
  v_exec uuid := gen_random_uuid();
  v_correlation uuid := gen_random_uuid();
  v_sla int;
begin
  if p_simulated_failures is null or p_simulated_failures not between 0 and 5 then
    raise exception 'Simulated failures must be between 0 and 5.' using errcode = '22023';
  end if;
  select s.sla_seconds into v_sla from public.workflow_stages s
  where s.workflow_key = 'system.self_test' and s.stage_key = 'round_trip';

  insert into public.workflow_executions (
    id, organisation_id, workflow_key, stage_key, entity_type, entity_id, status, correlation_id,
    idempotency_key, started_at, sla_due_at, last_action, next_action, waiting_reason,
    responsible_actor_type, responsible_actor_id
  ) values (
    v_exec, p_organisation_id, 'system.self_test', 'round_trip', 'organisation', p_organisation_id,
    'pending', v_correlation, v_exec::text, now(), now() + make_interval(secs => coalesce(v_sla, 60)),
    'Self-test requested', 'Worker picks up the dispatched job', 'Awaiting outbox dispatch',
    'user', v_user::text
  );

  perform private.publish_event(
    p_organisation_id, 'system.self_test_requested', 'workflow_execution', v_exec,
    jsonb_build_object('simulated_failures', p_simulated_failures),
    'system.self_test_requested:' || v_exec::text,
    'user', v_user::text, 'control_centre', v_correlation
  );
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'pipeline_self_test.requested', 'workflow_execution',
    v_exec::text, null, null, jsonb_build_object('simulated_failures', p_simulated_failures),
    v_correlation, 'control_centre'
  );
  return v_exec;
end;
$$;

-- Called by the system.self_test handler (service role).
create function public.complete_self_test(p_execution_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.background_jobs%rowtype;
  v_exec public.workflow_executions%rowtype;
begin
  select * into v_job from public.background_jobs j
  where j.id = p_job_id and j.lease_token = p_lease_token and j.status = 'running'
    and j.workflow_execution_id = p_execution_id;
  if not found then
    raise exception 'Job lease is not held for this self-test.' using errcode = 'RQ004';
  end if;

  update public.workflow_executions
  set status = 'succeeded', completed_at = now(), last_success_at = now(),
      last_action = 'Round trip completed on attempt ' || v_job.attempts,
      waiting_reason = null, next_action = null, next_action_at = null
  where id = p_execution_id and status in ('pending', 'running', 'waiting')
  returning * into v_exec;

  if not found then
    select * into v_exec from public.workflow_executions w where w.id = p_execution_id;
    return jsonb_build_object('execution_id', p_execution_id, 'status', v_exec.status,
                              'duration_ms', v_exec.duration_ms, 'duplicate', true);
  end if;

  perform private.publish_event(
    v_exec.organisation_id, 'system.self_test_completed', 'workflow_execution', p_execution_id,
    jsonb_build_object('outcome', 'succeeded', 'attempts', v_job.attempts, 'duration_ms', v_exec.duration_ms),
    'system.self_test_completed:' || p_execution_id::text,
    'automation', v_job.locked_by, 'worker', v_exec.correlation_id, v_job.event_id
  );
  return jsonb_build_object('execution_id', p_execution_id, 'status', v_exec.status,
                            'duration_ms', v_exec.duration_ms, 'attempts', v_job.attempts, 'duplicate', false);
end;
$$;

-- -----------------------------------------------------------------------------
-- Dead letters and circuit breakers
-- -----------------------------------------------------------------------------
create function public.retry_dead_letter(p_dead_letter_id uuid, p_note text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dl public.dead_letter_jobs%rowtype;
  v_job public.background_jobs%rowtype;
  v_user uuid;
  v_msg_id bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_dl from public.dead_letter_jobs d where d.id = p_dead_letter_id for update;
  if not found then
    raise exception 'Dead-lettered job not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_dl.organisation_id, 'jobs.manage');
  if v_dl.status <> 'open' then
    raise exception 'This dead-lettered job was already %.', v_dl.status using errcode = '22023';
  end if;

  update public.dead_letter_jobs
  set status = 'replayed', resolved_at = now(), resolved_by = v_user, resolution_note = v_note
  where id = p_dead_letter_id;

  update public.background_jobs
  set status = 'queued', attempts = 0, max_attempts = (select h.max_attempts from public.job_handlers h where h.key = handler_key),
      replay_count = replay_count + 1, run_after = now(), completed_at = null, lease_token = null,
      lease_expires_at = null, waiting_reason = 'replayed_by_operator'
  where id = v_dl.job_id
  returning * into v_job;

  select s into v_msg_id from pgmq.send(v_job.queue_name, jsonb_build_object('job_id', v_job.id), 0) as s;
  update public.background_jobs set queue_msg_id = v_msg_id where id = v_job.id;

  if v_job.workflow_execution_id is not null then
    update public.workflow_executions
    set status = 'pending', completed_at = null, failure_reason = null,
        waiting_reason = 'Replayed by operator', next_action = 'Worker retries ' || v_job.handler_key
    where id = v_job.workflow_execution_id and status = 'failed';
  end if;

  update public.exception_records
  set status = 'resolved', resolved_by = v_user, resolved_at = now(),
      resolution_note = coalesce(v_note, 'Dead-lettered job replayed by an operator.')
  where organisation_id = v_dl.organisation_id and dedupe_key = 'dead_letter:' || v_dl.job_id::text
    and status in ('open', 'acknowledged');

  perform private.publish_event(
    v_dl.organisation_id, 'job.replayed', 'background_job', v_job.id,
    jsonb_build_object('handler_key', v_job.handler_key, 'dead_letter_id', p_dead_letter_id),
    'job.replayed:' || p_dead_letter_id::text,
    'user', v_user::text, 'control_centre', v_job.correlation_id
  );
  perform private.write_audit(
    v_dl.organisation_id, 'user', v_user::text, 'dead_letter.replayed', 'background_job', v_job.id::text,
    v_note, null, null, v_job.correlation_id, 'control_centre'
  );
  return v_job.id;
end;
$$;

create function public.discard_dead_letter(p_dead_letter_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dl public.dead_letter_jobs%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_dl from public.dead_letter_jobs d where d.id = p_dead_letter_id for update;
  if not found then
    raise exception 'Dead-lettered job not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_dl.organisation_id, 'jobs.manage');
  if v_dl.status <> 'open' then
    raise exception 'This dead-lettered job was already %.', v_dl.status using errcode = '22023';
  end if;
  if v_note is null or char_length(v_note) < 5 then
    raise exception 'A note of at least 5 characters is required to discard a job.' using errcode = '22023';
  end if;

  update public.dead_letter_jobs
  set status = 'discarded', resolved_at = now(), resolved_by = v_user, resolution_note = v_note
  where id = p_dead_letter_id;

  update public.exception_records
  set status = 'resolved', resolved_by = v_user, resolved_at = now(),
      resolution_note = 'Dead-lettered job discarded: ' || v_note
  where organisation_id = v_dl.organisation_id and dedupe_key = 'dead_letter:' || v_dl.job_id::text
    and status in ('open', 'acknowledged');

  perform private.write_audit(
    v_dl.organisation_id, 'user', v_user::text, 'dead_letter.discarded', 'background_job', v_dl.job_id::text,
    v_note, null, null, null, 'control_centre'
  );
end;
$$;

create function public.reset_circuit_breaker(p_organisation_id uuid, p_dependency_key text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'jobs.manage');
  v_cb public.circuit_breakers%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_note is null or char_length(v_note) < 5 then
    raise exception 'A note of at least 5 characters is required to reset a circuit breaker.' using errcode = '22023';
  end if;
  select * into v_cb from public.circuit_breakers c
  where c.organisation_id = p_organisation_id and c.dependency_key = p_dependency_key
  for update;
  if not found then
    raise exception 'Circuit breaker not found.' using errcode = 'P0002';
  end if;
  if v_cb.status = 'closed' then
    return;
  end if;

  update public.circuit_breakers
  set status = 'closed', consecutive_failures = 0, opened_at = null, probe_started_at = null
  where organisation_id = p_organisation_id and dependency_key = p_dependency_key;
  perform private.wake_deferred_jobs(p_organisation_id, 'circuit_open:' || p_dependency_key);

  perform private.publish_event(
    p_organisation_id, 'circuit.closed', 'circuit_breaker', v_cb.id,
    jsonb_build_object('dependency_key', p_dependency_key, 'manual_reset', true),
    'circuit.closed:' || v_cb.id::text || ':' || gen_random_uuid()::text,
    'user', v_user::text, 'control_centre'
  );
  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'circuit_breaker.reset', 'circuit_breaker', p_dependency_key,
    v_note, jsonb_build_object('status', v_cb.status), jsonb_build_object('status', 'closed'), null, 'control_centre'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Exceptions
-- -----------------------------------------------------------------------------
create function public.update_exception_status(p_exception_id uuid, p_status text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_exc public.exception_records%rowtype;
  v_user uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into v_exc from public.exception_records e where e.id = p_exception_id for update;
  if not found then
    raise exception 'Exception not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_exc.organisation_id, 'exceptions.manage');
  if p_status in ('resolved', 'dismissed') and (v_note is null or char_length(v_note) < 3) then
    raise exception 'A note is required to % an exception.', p_status using errcode = '22023';
  end if;
  if v_exc.status = p_status then
    return;
  end if;

  -- The state-machine trigger rejects transitions that are not allowed.
  update public.exception_records
  set status = p_status,
      acknowledged_by = case when p_status = 'acknowledged' then v_user else acknowledged_by end,
      acknowledged_at = case when p_status = 'acknowledged' then now() else acknowledged_at end,
      resolved_by = case when p_status in ('resolved', 'dismissed') then v_user else resolved_by end,
      resolved_at = case when p_status in ('resolved', 'dismissed') then now() else resolved_at end,
      resolution_note = case when p_status in ('resolved', 'dismissed') then v_note else resolution_note end
  where id = p_exception_id;

  perform private.publish_event(
    v_exc.organisation_id, 'exception.status_changed', 'exception_record', p_exception_id,
    jsonb_build_object('from', v_exc.status, 'to', p_status),
    'exception.status_changed:' || p_exception_id::text || ':' || gen_random_uuid()::text,
    'user', v_user::text, 'exceptions', v_exc.correlation_id
  );
  perform private.write_audit(
    v_exc.organisation_id, 'user', v_user::text, 'exception.' || p_status, 'exception_record',
    p_exception_id::text, v_note, jsonb_build_object('status', v_exc.status),
    jsonb_build_object('status', p_status), v_exc.correlation_id, 'exceptions'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Settings
-- -----------------------------------------------------------------------------
create function public.update_system_setting(p_organisation_id uuid, p_key text, p_value jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'settings.manage');
  v_def public.setting_definitions%rowtype;
  v_before jsonb;
begin
  select * into v_def from public.setting_definitions d where d.key = p_key;
  if not found then
    raise exception 'Unknown setting "%".', p_key using errcode = '22023';
  end if;
  if p_value is null or jsonb_typeof(p_value) <> v_def.json_type then
    raise exception 'Setting "%" must be a JSON %.', p_key, v_def.json_type using errcode = '22023';
  end if;
  v_before := private.get_setting(p_organisation_id, p_key);

  insert into public.system_settings (organisation_id, key, value, updated_by, updated_at)
  values (p_organisation_id, p_key, p_value, v_user, now())
  on conflict (organisation_id, key) do update
    set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  perform private.write_audit(
    p_organisation_id, 'user', v_user::text, 'system_setting.updated', 'system_setting', p_key,
    null, jsonb_build_object('value', v_before), jsonb_build_object('value', p_value), null, 'settings'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Read models
-- -----------------------------------------------------------------------------
create function public.get_control_centre_snapshot(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_permission(p_organisation_id, 'automation.read');

  return jsonb_build_object(
    'generated_at', now(),
    'execution_mode', (select o.execution_mode from public.organisations o where o.id = p_organisation_id),
    'controls', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'key', t.key, 'name', t.name, 'description', t.description,
        -- Missing row = paused (fail closed).
        'is_paused', coalesce(c.is_paused, true),
        'reason', c.reason, 'changed_at', c.changed_at,
        'changed_by_name', coalesce(p.full_name, p.email)
      ) order by t.sort_order), '[]'::jsonb)
      from public.automation_control_types t
      left join public.automation_controls c on c.organisation_id = p_organisation_id and c.control_key = t.key
      left join public.profiles p on p.id = c.changed_by
    ),
    'jobs', (
      select jsonb_build_object(
        'queued', count(*) filter (where j.status = 'queued'),
        'running', count(*) filter (where j.status = 'running'),
        'retry_scheduled', count(*) filter (where j.status = 'retry_scheduled'),
        'deferred', count(*) filter (where j.status = 'deferred'),
        'ready', count(*) filter (where j.status in ('queued', 'retry_scheduled', 'deferred') and j.run_after <= now()),
        'oldest_ready_seconds', floor(extract(epoch from (now() - min(j.run_after) filter (
          where j.status in ('queued', 'retry_scheduled', 'deferred') and j.run_after <= now()))))
      )
      from public.background_jobs j
      where j.organisation_id = p_organisation_id
        and j.status in ('queued', 'running', 'retry_scheduled', 'deferred')
    ),
    'last_24h', (
      select jsonb_build_object(
        'succeeded', count(*) filter (where j.status = 'succeeded'),
        'dead_lettered', count(*) filter (where j.status = 'dead_lettered')
      )
      from public.background_jobs j
      where j.organisation_id = p_organisation_id
        and j.status in ('succeeded', 'dead_lettered')
        and j.completed_at >= now() - interval '24 hours'
    ),
    'queues', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'queue_name', q.queue_name, 'ready', q.ready, 'scheduled', q.scheduled, 'running', q.running
      ) order by q.queue_name), '[]'::jsonb)
      from (
        select j.queue_name,
               count(*) filter (where j.status in ('queued', 'retry_scheduled', 'deferred') and j.run_after <= now()) as ready,
               count(*) filter (where j.status in ('queued', 'retry_scheduled', 'deferred') and j.run_after > now()) as scheduled,
               count(*) filter (where j.status = 'running') as running
        from public.background_jobs j
        where j.organisation_id = p_organisation_id
          and j.status in ('queued', 'running', 'retry_scheduled', 'deferred')
        group by j.queue_name
      ) q
    ),
    'outbox', (
      select jsonb_build_object(
        'pending', count(*) filter (where o.status = 'pending'),
        'failed', count(*) filter (where o.status = 'failed'),
        'oldest_pending_seconds', floor(extract(epoch from (now() - min(o.created_at) filter (where o.status = 'pending'))))
      )
      from public.outbox_events o
      where o.organisation_id = p_organisation_id and o.status in ('pending', 'failed')
    ),
    'dead_letters_open', (
      select count(*) from public.dead_letter_jobs d
      where d.organisation_id = p_organisation_id and d.status = 'open'
    ),
    'exceptions_open', (
      select jsonb_build_object(
        'critical', count(*) filter (where e.severity = 'critical'),
        'error', count(*) filter (where e.severity = 'error'),
        'warning', count(*) filter (where e.severity = 'warning'),
        'info', count(*) filter (where e.severity = 'info')
      )
      from public.exception_records e
      where e.organisation_id = p_organisation_id and e.status in ('open', 'acknowledged')
    ),
    'circuit_breakers', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'dependency_key', c.dependency_key, 'status', c.status,
        'consecutive_failures', c.consecutive_failures, 'failure_threshold', c.failure_threshold,
        'opened_at', c.opened_at, 'last_failure_at', c.last_failure_at, 'last_error', c.last_error
      ) order by c.dependency_key), '[]'::jsonb)
      from public.circuit_breakers c where c.organisation_id = p_organisation_id
    ),
    'worker', (
      select jsonb_build_object(
        'last_started_at', max(w.started_at),
        'last_completed_at', max(w.finished_at) filter (where w.status = 'completed'),
        'runs_last_hour', count(*) filter (where w.started_at >= now() - interval '1 hour'),
        'failed_last_hour', count(*) filter (where w.status = 'failed' and w.started_at >= now() - interval '1 hour')
      )
      from public.worker_runs w
      where w.started_at >= now() - interval '24 hours'
    ),
    'self_tests', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', w.id, 'status', w.status, 'created_at', w.created_at, 'completed_at', w.completed_at,
        'duration_ms', w.duration_ms, 'retry_count', w.retry_count, 'failure_reason', w.failure_reason,
        'waiting_reason', w.waiting_reason, 'sla_due_at', w.sla_due_at
      ) order by w.created_at desc), '[]'::jsonb)
      from (
        select * from public.workflow_executions x
        where x.organisation_id = p_organisation_id and x.workflow_key = 'system.self_test'
        order by x.created_at desc
        limit 5
      ) w
    ),
    'thresholds', jsonb_build_object(
      'outbox_lag_warning_seconds', private.get_setting(p_organisation_id, 'monitoring.outbox_lag_warning_seconds'),
      'queue_age_warning_seconds', private.get_setting(p_organisation_id, 'monitoring.queue_age_warning_seconds'),
      'worker_silence_warning_seconds', private.get_setting(p_organisation_id, 'monitoring.worker_silence_warning_seconds')
    )
  );
end;
$$;

create function public.get_system_health(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cron jsonb := '[]'::jsonb;
  v_trigger_configured boolean := false;
begin
  perform private.require_permission(p_organisation_id, 'automation.read');

  if to_regclass('vault.secrets') is not null then
    execute $q$
      select count(distinct s.name) = 2 from vault.secrets s
      where s.name in ('riq_worker_url', 'riq_worker_secret')
    $q$ into v_trigger_configured;
  end if;

  if to_regclass('cron.job') is not null and to_regclass('cron.job_run_details') is not null then
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', j.jobname, 'schedule', j.schedule, 'active', j.active,
        'last_status', d.status, 'last_started_at', d.start_time, 'last_finished_at', d.end_time
      ) order by j.jobname), '[]'::jsonb)
      from cron.job j
      left join lateral (
        select r.status, r.start_time, r.end_time from cron.job_run_details r
        where r.jobid = j.jobid order by r.runid desc limit 1
      ) d on true
      where j.jobname like 'riq-%'
    $q$ into v_cron;
  end if;

  -- Worker runs are shared infrastructure: expose timing and status only,
  -- never per-run job counts (they would leak other tenants' volumes).
  return jsonb_build_object(
    'database_time', now(),
    'cron_jobs', v_cron,
    'worker_runs', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'started_at', w.started_at, 'finished_at', w.finished_at, 'status', w.status,
        'trigger', w.trigger, 'duration_ms', floor(extract(epoch from (w.finished_at - w.started_at)) * 1000)
      ) order by w.started_at desc), '[]'::jsonb)
      from (select * from public.worker_runs r order by r.started_at desc limit 20) w
    ),
    'worker_trigger_configured', v_trigger_configured
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Grants: user-facing RPCs to authenticated; self-test completion to the worker.
-- -----------------------------------------------------------------------------
grant execute on function
  public.get_my_context(),
  public.create_organisation(text, text),
  public.add_member_by_email(uuid, text, text),
  public.update_membership(uuid, text, text),
  public.set_automation_control(uuid, text, boolean, text),
  public.set_workflow_execution_paused(uuid, boolean, text),
  public.request_pipeline_self_test(uuid, int),
  public.retry_dead_letter(uuid, text),
  public.discard_dead_letter(uuid, text),
  public.reset_circuit_breaker(uuid, text, text),
  public.update_exception_status(uuid, text, text),
  public.update_system_setting(uuid, text, jsonb),
  public.get_control_centre_snapshot(uuid),
  public.get_system_health(uuid)
to authenticated, service_role;

revoke execute on function public.complete_self_test(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_self_test(uuid, uuid, uuid) to service_role;
