-- =============================================================================
-- TEST-ONLY shims that emulate the parts of the Supabase platform our
-- migrations depend on, so the real migrations can run inside PGlite
-- (WASM Postgres) without Docker.
--
-- These are NOT deployed. They mirror documented public interfaces:
--   * roles anon / authenticated / service_role and Supabase default privileges
--   * auth.users, auth.uid(), auth.jwt(), auth.role()
--   * pgmq: create, send, read, delete, archive, set_vt (Supabase Queues)
--   * pg_cron: cron.schedule, cron.job, cron.job_run_details
--   * pg_net: net.http_post (records requests instead of sending them)
--   * vault: vault.secrets, vault.decrypted_secrets, vault.create_secret
--   * realtime: realtime.messages, realtime.topic(), realtime.send()
-- =============================================================================

-- Roles -----------------------------------------------------------------------
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema extensions;
-- pg_trgm is loaded into PGlite by the harness (supabase/migrations/*_search_extensions.sql on Supabase).
create extension if not exists pg_trgm with schema extensions;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;

-- Supabase's permissive defaults; our first migration revokes them.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

-- auth ------------------------------------------------------------------------
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

-- pgmq (Supabase Queues) ------------------------------------------------------
create schema pgmq;
grant usage on schema pgmq to service_role;

create table pgmq.meta (queue_name text primary key, created_at timestamptz not null default now());

create type pgmq.message_record as (
  msg_id bigint,
  read_ct integer,
  enqueued_at timestamptz,
  vt timestamptz,
  message jsonb
);

create function pgmq."create"(queue_name text) returns void language plpgsql as $fn$
begin
  execute format(
    'create table if not exists pgmq.%I (
       msg_id bigint generated always as identity primary key,
       read_ct integer not null default 0,
       enqueued_at timestamptz not null default clock_timestamp(),
       vt timestamptz not null,
       message jsonb)', 'q_' || queue_name);
  execute format(
    'create table if not exists pgmq.%I (
       msg_id bigint primary key,
       read_ct integer not null default 0,
       enqueued_at timestamptz not null,
       archived_at timestamptz not null default clock_timestamp(),
       vt timestamptz not null,
       message jsonb)', 'a_' || queue_name);
  execute 'insert into pgmq.meta (queue_name) values ($1) on conflict do nothing' using queue_name;
end;
$fn$;

create function pgmq.send(queue_name text, msg jsonb, delay integer default 0)
returns setof bigint language plpgsql as $fn$
begin
  return query execute format(
    'insert into pgmq.%I (vt, message) values (clock_timestamp() + make_interval(secs => $1), $2) returning msg_id',
    'q_' || queue_name) using greatest(delay, 0), msg;
end;
$fn$;

create function pgmq.read(queue_name text, vt integer, qty integer)
returns setof pgmq.message_record language plpgsql as $fn$
begin
  return query execute format(
    'with cte as (
       select q.msg_id from pgmq.%1$I q
       where q.vt <= clock_timestamp()
       order by q.msg_id
       limit $1
       for update skip locked)
     update pgmq.%1$I m
       set vt = clock_timestamp() + make_interval(secs => $2), read_ct = m.read_ct + 1
     from cte where m.msg_id = cte.msg_id
     returning m.msg_id, m.read_ct, m.enqueued_at, m.vt, m.message',
    'q_' || queue_name) using qty, vt;
end;
$fn$;

create function pgmq.delete(queue_name text, msg_id bigint) returns boolean language plpgsql as $fn$
declare
  v_count int;
begin
  execute format('delete from pgmq.%I where msg_id = $1', 'q_' || queue_name) using msg_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$fn$;

create function pgmq.archive(queue_name text, msg_id bigint) returns boolean language plpgsql as $fn$
declare
  v_count int;
begin
  execute format(
    'with moved as (delete from pgmq.%1$I where msg_id = $1 returning msg_id, read_ct, enqueued_at, vt, message)
     insert into pgmq.%2$I (msg_id, read_ct, enqueued_at, vt, message)
     select msg_id, read_ct, enqueued_at, vt, message from moved',
    'q_' || queue_name, 'a_' || queue_name) using msg_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$fn$;

create function pgmq.set_vt(queue_name text, msg_id bigint, vt integer)
returns setof pgmq.message_record language plpgsql as $fn$
begin
  return query execute format(
    'update pgmq.%I set vt = clock_timestamp() + make_interval(secs => $2) where msg_id = $1
     returning msg_id, read_ct, enqueued_at, vt, message', 'q_' || queue_name) using msg_id, vt;
end;
$fn$;

-- pg_cron ---------------------------------------------------------------------
create schema cron;
create table cron.job (
  jobid bigint generated always as identity primary key,
  jobname text unique,
  schedule text not null,
  command text not null,
  active boolean not null default true
);
create table cron.job_run_details (
  runid bigint generated always as identity primary key,
  jobid bigint,
  status text,
  start_time timestamptz,
  end_time timestamptz
);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language plpgsql as $fn$
declare
  v_id bigint;
begin
  -- Same schedule grammar as pg_cron: a 5-field cron expression or '[1-59] seconds'.
  -- Real pg_cron rejects anything else (e.g. '1 minute') with 22023.
  if not (
    $2 ~ '^\s*([1-9]|[1-5][0-9])\s+seconds?\s*$'
    or $2 ~ '^\s*[0-9A-Za-z*/,-]+(\s+[0-9A-Za-z*/,-]+){4}\s*$'
    or $2 ~ '^\s*@(yearly|annually|monthly|weekly|daily|hourly|reboot)\s*$'
  ) then
    raise exception 'invalid schedule: %', $2
      using errcode = '22023', hint = 'Use cron format (e.g. 5 4 * * *), or interval format ''[1-59] seconds''';
  end if;
  insert into cron.job (jobname, schedule, command) values ($1, $2, $3)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid into v_id;
  return v_id;
end;
$fn$;
-- Like pg_cron: removes the named job; an unknown name is an error.
create function cron.unschedule(job_name text) returns boolean language plpgsql as $fn$
begin
  delete from cron.job where jobname = $1;
  if not found then
    raise exception 'could not find valid entry for job ''%''', $1 using errcode = 'XX000';
  end if;
  return true;
end;
$fn$;

-- pg_net ----------------------------------------------------------------------
create schema net;
create table net.http_request_queue (
  id bigint generated always as identity primary key,
  url text not null,
  body jsonb,
  headers jsonb,
  timeout_milliseconds integer,
  created_at timestamptz not null default now()
);
create function net.http_post(
  url text,
  body jsonb default '{}'::jsonb,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
  timeout_milliseconds integer default 5000
) returns bigint language plpgsql as $fn$
declare
  v_id bigint;
begin
  insert into net.http_request_queue (url, body, headers, timeout_milliseconds)
  values ($1, $2, $4, $5) returning id into v_id;
  return v_id;
end;
$fn$;

-- vault -----------------------------------------------------------------------
create schema vault;
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text unique,
  secret text not null
);
create view vault.decrypted_secrets as
  select s.id, s.name, s.secret as decrypted_secret from vault.secrets s;
create function vault.create_secret(new_secret text, new_name text) returns uuid language sql as $fn$
  insert into vault.secrets (name, secret) values (new_name, new_secret) returning id;
$fn$;

-- realtime --------------------------------------------------------------------
create schema realtime;
grant usage on schema realtime to authenticated, service_role;
create table realtime.messages (
  id bigint generated always as identity primary key,
  topic text not null,
  extension text not null,
  payload jsonb,
  event text,
  private boolean not null default true,
  inserted_at timestamptz not null default now()
);
alter table realtime.messages enable row level security;
grant select on realtime.messages to authenticated;

-- In Supabase the topic comes from the channel being joined; tests set it.
create function realtime.topic() returns text language sql stable as $fn$
  select nullif(current_setting('realtime.topic', true), '')
$fn$;

create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void language plpgsql security definer as $fn$
begin
  insert into realtime.messages (topic, extension, payload, event, private)
  values ($3, 'broadcast', $1, $2, $4);
end;
$fn$;
