-- =============================================================================
-- Realtime broadcast of domain events, worker triggering, maintenance and the
-- Supabase Cron schedules that drive the engine.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Realtime: broadcast a compact summary of each event to a private,
--    per-organisation topic. Payloads carry no metadata; clients fetch details
--    through RLS. Broadcast is best-effort and never blocks the transaction.
-- -----------------------------------------------------------------------------
create function private.broadcast_domain_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.event_types t where t.event_type = new.event_type and t.broadcast) then
    return null;
  end if;
  perform realtime.send(
    jsonb_build_object(
      'id', new.id, 'seq', new.seq, 'event_type', new.event_type, 'entity_type', new.entity_type,
      'entity_id', new.entity_id, 'actor_type', new.actor_type, 'source', new.source,
      'recorded_at', new.recorded_at, 'correlation_id', new.correlation_id, 'is_synthetic', new.is_synthetic
    ),
    'domain_event',
    'org:' || new.organisation_id::text || ':events',
    true
  );
  return null;
exception when others then
  raise warning 'Realtime broadcast failed for event %: %', new.id, sqlerrm;
  return null;
end;
$$;

create trigger domain_events_broadcast
  after insert on public.domain_events
  for each row execute function private.broadcast_domain_event();

-- Authorise subscriptions to private topics "org:<uuid>:events".
create policy riq_org_event_broadcasts on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) like 'org:%:events'
    and private.has_permission(private.try_uuid(split_part((select realtime.topic()), ':', 2)), 'events.read')
  );

-- -----------------------------------------------------------------------------
-- 2. Worker trigger: Supabase Cron -> pg_net -> POST /api/internal/worker.
--    Configure per environment (see docs/DEPLOYMENT.md):
--      select vault.create_secret('https://<app>/api/internal/worker', 'riq_worker_url');
--      select vault.create_secret('<WORKER_SECRET>', 'riq_worker_secret');
--    Without both secrets this is a no-op.
-- -----------------------------------------------------------------------------
create function private.trigger_worker()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  if not exists (
    select 1 from public.background_jobs j
    where j.status in ('queued', 'retry_scheduled', 'deferred') and j.run_after <= now()
  ) then
    return null;
  end if;
  -- Bound concurrency: at most two overlapping worker runs.
  if (select count(*) from public.worker_runs w
      where w.status = 'running' and w.started_at > now() - interval '5 minutes') >= 2 then
    return null;
  end if;

  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'riq_worker_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'riq_worker_secret';
  if v_url is null or v_secret is null then
    return null;
  end if;

  select net.http_post(
    url := v_url,
    body := jsonb_build_object('trigger', 'cron'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 5000
  ) into v_request_id;
  return v_request_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Maintenance (bounded deletes; operational records are kept)
-- -----------------------------------------------------------------------------
create function private.run_maintenance()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_outbox int;
  v_runs int;
  v_locks int;
  v_stale int;
  v_queue text;
begin
  delete from public.outbox_events
  where id in (
    select o.id from public.outbox_events o
    where o.status = 'dispatched' and o.dispatched_at < now() - interval '7 days'
    limit 50000
  );
  get diagnostics v_outbox = row_count;

  update public.worker_runs
  set status = 'failed', finished_at = now(), error = 'Worker run never reported completion.'
  where status = 'running' and started_at < now() - interval '15 minutes';
  get diagnostics v_stale = row_count;

  delete from public.worker_runs where started_at < now() - interval '30 days';
  get diagnostics v_runs = row_count;

  delete from public.job_locks where expires_at < now() - interval '1 day';
  get diagnostics v_locks = row_count;

  foreach v_queue in array array['jobs_critical', 'jobs_default', 'jobs_bulk'] loop
    if to_regclass('pgmq.a_' || v_queue) is not null then
      execute format('delete from pgmq.%I where archived_at < now() - interval ''30 days''', 'a_' || v_queue);
    end if;
  end loop;

  if to_regclass('cron.job_run_details') is not null then
    execute 'delete from cron.job_run_details where end_time < now() - interval ''7 days''';
  end if;

  return jsonb_build_object(
    'outbox_deleted', v_outbox, 'worker_runs_deleted', v_runs,
    'stale_worker_runs_failed', v_stale, 'locks_deleted', v_locks
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. Schedules (Supabase Cron). cron.schedule upserts by job name.
-- -----------------------------------------------------------------------------
select cron.schedule('riq-dispatch-outbox', '5 seconds', 'select private.dispatch_outbox(500)');
select cron.schedule('riq-trigger-worker', '10 seconds', 'select private.trigger_worker()');
select cron.schedule('riq-reap-job-leases', '* * * * *', 'select private.reap_expired_job_leases()');
select cron.schedule('riq-maintenance', '17 3 * * *', 'select private.run_maintenance()');
