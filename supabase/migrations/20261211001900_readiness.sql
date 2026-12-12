-- Phase 9: simulation, security, performance and production readiness (specification §38–41).
--
--   1. Bank statements imported while an organisation is in simulation are labelled synthetic
--      (found by the end-to-end simulation: they reconciled synthetic invoices as if real money).
--   2. A pipeline self-test's workflow execution is labelled synthetic: it is a test by definition
--      (found the same way: it was the only unlabelled row in a simulated organisation).
--   3. Go-live readiness checks (public.get_readiness_checks).

-- -----------------------------------------------------------------------------
-- 1. Synthetic labelling of statements in simulation
-- -----------------------------------------------------------------------------
create or replace function public.import_bank_statement(p_organisation_id uuid, p_file_name text, p_file_sha256 text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'payments.import');
  v_import uuid;
  v_row jsonb;
  v_idx int := 0;
  v_new int := 0;
  v_dup int := 0;
  v_id uuid;
  v_amount bigint;
  v_date date;
  -- Statements imported while the organisation runs in simulation are test data, like everything they reconcile.
  v_synthetic boolean := not private.org_is_live(p_organisation_id);
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then
    raise exception 'A statement has 1 to 2,000 transactions.' using errcode = '22023';
  end if;
  if p_file_sha256 is not null and p_file_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The file fingerprint is not valid.' using errcode = '22023';
  end if;
  insert into public.bank_imports (organisation_id, source, file_name, file_sha256, row_count, imported_count, duplicate_count,
                                   imported_by, is_synthetic)
  values (p_organisation_id, 'csv', left(p_file_name, 200), p_file_sha256, jsonb_array_length(p_rows), 0, 0, v_user, v_synthetic)
  returning id into v_import;
  for v_row in select e from jsonb_array_elements(p_rows) e loop
    v_idx := v_idx + 1;
    begin
      v_amount := (v_row ->> 'amount_cents')::bigint;
      v_date := (v_row ->> 'date')::date;
    exception when others then
      raise exception 'Row %: the date or amount is not valid.', v_idx using errcode = '22023';
    end;
    if v_amount is null or v_amount = 0 or v_date is null or v_date > current_date + 1 or v_date < current_date - 3650 then
      raise exception 'Row %: needs a date in the last ten years and a non-zero amount.', v_idx using errcode = '22023';
    end if;
    insert into public.bank_transactions (organisation_id, import_id, source, transaction_date, amount_cents, description, reference,
      payer_name, bank_transaction_id, dedupe_key, recorded_by, is_synthetic)
    values (p_organisation_id, v_import, 'csv', v_date, v_amount, left(v_row ->> 'description', 500), left(v_row ->> 'reference', 200),
      left(v_row ->> 'payer_name', 200), left(v_row ->> 'bank_transaction_id', 200),
      -- Re-importing the same statement does not duplicate its lines.
      coalesce('bank:' || nullif(v_row ->> 'bank_transaction_id', ''),
               'csv:' || md5(concat_ws('|', v_date, v_amount, v_row ->> 'description', v_row ->> 'reference', v_idx))),
      v_user, v_synthetic)
    on conflict (organisation_id, dedupe_key) do nothing
    returning id into v_id;
    if v_id is null then
      v_dup := v_dup + 1;
    else
      v_new := v_new + 1;
      if v_amount > 0 then
        perform private.publish_event(p_organisation_id, 'payment.received', 'bank_transaction', v_id,
          jsonb_build_object('amount_cents', v_amount, 'source', 'csv'), 'payment.received:' || v_id::text,
          'user', v_user::text, 'billing', null, null, null, null, v_synthetic);
      end if;
    end if;
    v_id := null;
  end loop;
  update public.bank_imports set imported_count = v_new, duplicate_count = v_dup where id = v_import;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'payments.statement_imported', 'bank_import', v_import::text,
                              null, null, jsonb_build_object('file_name', p_file_name, 'rows', v_idx, 'imported', v_new,
                                                             'duplicates', v_dup), null, 'billing');
  perform private.publish_event(p_organisation_id, 'payment.statement_imported', 'bank_import', v_import,
    jsonb_build_object('rows', v_idx, 'imported', v_new, 'duplicates', v_dup), 'payment.statement_imported:' || v_import::text,
    'user', v_user::text, 'billing', null, null, null, null, v_synthetic);
  if v_new > 0 then
    perform private.create_job(p_organisation_id, 'payments.reconcile', '{}'::jsonb, 'reconcile:' || v_import::text,
                               gen_random_uuid(), null, 0, null, v_synthetic);
  end if;
  return jsonb_build_object('import_id', v_import, 'rows', v_idx, 'imported', v_new, 'duplicates', v_dup);
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. A pipeline self-test is synthetic by definition
-- -----------------------------------------------------------------------------
create or replace function public.request_pipeline_self_test(p_organisation_id uuid, p_simulated_failures int default 0)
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
    responsible_actor_type, responsible_actor_id, is_synthetic
  ) values (
    v_exec, p_organisation_id, 'system.self_test', 'round_trip', 'organisation', p_organisation_id,
    'pending', v_correlation, v_exec::text, now(), now() + make_interval(secs => coalesce(v_sla, 60)),
    'Self-test requested', 'Worker picks up the dispatched job', 'Awaiting outbox dispatch',
    'user', v_user::text, true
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

-- -----------------------------------------------------------------------------
-- 3. Go-live readiness checks (specification §41)
-- -----------------------------------------------------------------------------
-- Read-only. Each check is pass, warn or fail with a sentence for staff; anything
-- that cannot be verified here fails (fail closed). Deployment settings that live
-- outside the database (environment variables, the live-side-effects flag) are
-- checked by the page from the server environment.
create function public.get_readiness_checks(p_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org public.organisations%rowtype;
  v_checks jsonb := '[]'::jsonb;
  v_n int;
  v_m int;
  v_missing text[];
  v_text text;
  v_real int := 0;
  v_cron_total int := 0;
  v_cron_failed int := 0;
  v_trigger boolean := false;
begin
  perform private.require_permission(p_organisation_id, 'organisation.manage');
  select * into v_org from public.organisations o where o.id = p_organisation_id;

  -- Safety -----------------------------------------------------------------------
  v_checks := v_checks || jsonb_build_object(
    'key', 'execution_mode', 'area', 'Safety', 'label', 'Execution mode',
    'status', case when v_org.execution_mode = 'simulation' then 'pass' else 'warn' end,
    'detail', case when v_org.execution_mode = 'simulation'
      then 'Simulation: nothing leaves the system until go-live is approved.'
      else 'Live: emails, provider calls and payments are real.' end);

  select count(*) into v_n from public.automation_control_types t
  where not exists (select 1 from public.automation_controls c
                    where c.organisation_id = p_organisation_id and c.control_key = t.key);
  v_checks := v_checks || jsonb_build_object(
    'key', 'automation_controls', 'area', 'Safety', 'label', 'Automation controls',
    'status', case when v_n = 0 then 'pass' else 'fail' end,
    'detail', case when v_n = 0 then 'Every automation control has a setting.'
      else v_n || ' automation control(s) have no setting and count as paused.' end);

  select count(*) into v_n from public.dead_letter_jobs d where d.organisation_id = p_organisation_id and d.status = 'open';
  v_checks := v_checks || jsonb_build_object(
    'key', 'dead_letters', 'area', 'Safety', 'label', 'Failed jobs',
    'status', case when v_n = 0 then 'pass' else 'warn' end,
    'detail', case when v_n = 0 then 'No failed jobs are waiting for review.'
      else v_n || ' failed job(s) wait for a replay or discard decision.' end);

  select count(*) filter (where e.severity = 'critical'), count(*) filter (where e.severity = 'error')
    into v_n, v_m
  from public.exception_records e
  where e.organisation_id = p_organisation_id and e.status in ('open', 'acknowledged');
  v_checks := v_checks || jsonb_build_object(
    'key', 'exceptions', 'area', 'Safety', 'label', 'Open exceptions',
    'status', case when v_n > 0 then 'fail' when v_m > 0 then 'warn' else 'pass' end,
    'detail', case when v_n + v_m = 0 then 'No critical or error exceptions are open.'
      else v_n || ' critical and ' || v_m || ' error exception(s) are open.' end);

  -- People and access ------------------------------------------------------------
  select count(*) into v_n from public.memberships m
  where m.organisation_id = p_organisation_id and m.status = 'active' and m.role_key in ('owner', 'admin');
  v_checks := v_checks || jsonb_build_object(
    'key', 'two_administrators', 'area', 'Access', 'label', 'Two administrators',
    'status', case when v_n >= 2 then 'pass' else 'fail' end,
    'detail', case when v_n >= 2 then v_n || ' active owners or administrators can check each other''s changes.'
      else 'Bank details and other sensitive changes need a second administrator to approve them.' end);

  if to_regclass('auth.mfa_factors') is null then
    v_checks := v_checks || jsonb_build_object(
      'key', 'mfa', 'area', 'Access', 'label', 'Multi-factor authentication',
      'status', 'fail', 'detail', 'MFA enrolment cannot be checked on this database.');
  else
    execute $q$
      select count(*) from public.memberships m
      where m.organisation_id = $1 and m.status = 'active' and m.role_key in ('owner', 'admin')
        and not exists (select 1 from auth.mfa_factors f where f.user_id = m.profile_id and f.status = 'verified')
    $q$ into v_n using p_organisation_id;
    v_checks := v_checks || jsonb_build_object(
      'key', 'mfa', 'area', 'Access', 'label', 'Multi-factor authentication',
      'status', case when v_n = 0 then 'pass' else 'fail' end,
      'detail', case when v_n = 0 then 'Every owner and administrator has a verified authenticator.'
        else v_n || ' owner(s) or administrator(s) have no verified authenticator.' end);
  end if;

  -- Commercial -------------------------------------------------------------------
  select count(*) into v_n from public.banking_details b where b.organisation_id = p_organisation_id and b.status = 'active';
  v_checks := v_checks || jsonb_build_object(
    'key', 'banking_details', 'area', 'Commercial', 'label', 'Bank details',
    'status', case when v_n > 0 then 'pass' else 'fail' end,
    'detail', case when v_n > 0 then 'Approved bank details are active for invoices.'
      else 'No approved bank details: invoices cannot be issued.' end);

  select count(*) into v_n from public.pricing_versions p where p.organisation_id = p_organisation_id and p.status = 'active';
  v_checks := v_checks || jsonb_build_object(
    'key', 'pricing', 'area', 'Commercial', 'label', 'Pricing',
    'status', case when v_n > 0 then 'pass' else 'fail' end,
    'detail', case when v_n > 0 then 'A pricing version is active.' else 'No pricing version is active: quotes cannot be prepared.' end);

  select count(*) into v_n from public.terms_versions t where t.organisation_id = p_organisation_id and t.status = 'approved';
  v_checks := v_checks || jsonb_build_object(
    'key', 'terms', 'area', 'Commercial', 'label', 'Service terms',
    'status', case when v_n > 0 then 'pass' else 'fail' end,
    'detail', case when v_n > 0 then 'Service terms have passed legal review.' else 'No legally reviewed service terms are approved.' end);

  select coalesce(array_agg(c.category order by c.category), '{}') into v_missing
  from unnest(array['initial_outreach', 'payment_request', 'payment_reminder']) as c(category)
  where not exists (
    select 1 from public.email_template_versions v join public.email_templates t on t.id = v.template_id
    where t.organisation_id = p_organisation_id and t.category = c.category and v.status = 'approved');
  v_checks := v_checks || jsonb_build_object(
    'key', 'templates', 'area', 'Commercial', 'label', 'Email templates',
    'status', case when cardinality(v_missing) = 0 then 'pass' else 'fail' end,
    'detail', case when cardinality(v_missing) = 0 then 'Outreach, payment request and reminder templates are approved.'
      else 'No approved template for: ' || replace(array_to_string(v_missing, ', '), '_', ' ') || '.' end);

  select a.autonomy_mode into v_text from public.ai_settings a where a.organisation_id = p_organisation_id;
  v_checks := v_checks || jsonb_build_object(
    'key', 'ai_autonomy', 'area', 'Commercial', 'label', 'AI autonomy',
    'status', case when coalesce(v_text, 'manual') = 'controlled' then 'warn' else 'pass' end,
    'detail', case coalesce(v_text, 'manual')
      when 'controlled' then 'The AI answers some intents without approval. Review the allowed intents before go-live.'
      when 'supervised' then 'The AI drafts replies; staff approve anything commercial.'
      else 'The AI only drafts; staff send every reply.' end);

  -- Email ------------------------------------------------------------------------
  select count(*), count(*) filter (where s.spf_verified and s.dkim_verified and s.dmarc_verified),
         count(*) filter (where s.provider_key <> 'simulated')
    into v_n, v_m, v_real
  from public.sending_identities s where s.organisation_id = p_organisation_id and s.status = 'approved';
  v_checks := v_checks || jsonb_build_object(
    'key', 'sending_identity', 'area', 'Email', 'label', 'Sending identity',
    'status', case when v_n > 0 then 'pass' else 'fail' end,
    'detail', case when v_n > 0 then v_n || ' sending identit' || case when v_n = 1 then 'y is' else 'ies are' end || ' approved.'
      else 'No approved sending identity.' end);
  v_checks := v_checks || jsonb_build_object(
    'key', 'email_authentication', 'area', 'Email', 'label', 'SPF, DKIM and DMARC',
    'status', case when v_m > 0 then 'pass' else 'fail' end,
    'detail', case when v_m > 0 then 'An approved identity has SPF, DKIM and DMARC verified.'
      else 'No approved identity has SPF, DKIM and DMARC all verified.' end);
  v_checks := v_checks || jsonb_build_object(
    'key', 'email_provider', 'area', 'Email', 'label', 'Email provider',
    'status', case when v_real > 0 then 'pass' else 'warn' end,
    'detail', case when v_real > 0 then 'An approved identity uses a real email provider.'
      else 'Every approved identity uses the simulated provider.' end);

  -- Integrations -----------------------------------------------------------------
  select count(*) into v_n from public.provider_configs p
  where p.organisation_id = p_organisation_id and p.status = 'approved' and p.key <> 'mock' and p.credential_set_at is not null;
  v_checks := v_checks || jsonb_build_object(
    'key', 'discovery_provider', 'area', 'Integrations', 'label', 'Discovery provider',
    'status', case when v_n > 0 then 'pass' else 'warn' end,
    'detail', case when v_n > 0 then 'A real discovery provider is approved with a stored credential.'
      else 'Only the mock provider is approved.' end);

  if to_regclass('vault.secrets') is not null then
    execute $q$
      select count(distinct s.name) = 2 from vault.secrets s where s.name in ('riq_worker_url', 'riq_worker_secret')
    $q$ into v_trigger;
  end if;
  v_checks := v_checks || jsonb_build_object(
    'key', 'worker_trigger', 'area', 'Integrations', 'label', 'Worker trigger',
    'status', case when v_trigger then 'pass' else 'fail' end,
    'detail', case when v_trigger then 'Supabase Cron can reach the worker.'
      else 'The Vault secrets riq_worker_url and riq_worker_secret are missing.' end);

  if to_regclass('cron.job') is not null and to_regclass('cron.job_run_details') is not null then
    execute $q$
      select count(*), count(*) filter (where d.status = 'failed')
      from cron.job j
      left join lateral (select r.status from cron.job_run_details r where r.jobid = j.jobid order by r.runid desc limit 1) d on true
      where j.jobname like 'riq-%' and j.active
    $q$ into v_cron_total, v_cron_failed;
  end if;
  v_checks := v_checks || jsonb_build_object(
    'key', 'schedules', 'area', 'Integrations', 'label', 'Schedules',
    'status', case when v_cron_total = 0 then 'fail' when v_cron_failed > 0 then 'warn' else 'pass' end,
    'detail', case when v_cron_total = 0 then 'No active schedules were found.'
      when v_cron_failed > 0 then v_cron_failed || ' of ' || v_cron_total || ' schedules failed on their last run.'
      else v_cron_total || ' schedules are active.' end);

  return jsonb_build_object(
    'checked_at', now(),
    'execution_mode', v_org.execution_mode,
    'checks', v_checks
  );
end;
$$;

revoke execute on function public.get_readiness_checks(uuid) from public, anon;
grant execute on function public.get_readiness_checks(uuid) to authenticated;
