-- =============================================================================
-- Foundation: privileges, private schema, tenancy, identity and RBAC.
--
-- Security model (see docs/SECURITY.md):
--   * Every tenant-owned row carries organisation_id and is protected by RLS.
--   * Clients never write domain tables directly. State changes go through
--     SECURITY DEFINER RPC functions that check permissions, write the change,
--     append audit history and publish domain events in ONE transaction.
--   * Nothing is granted by default (fail closed); grants below are explicit.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Fail-closed default privileges for objects created by this role.
--    Supabase grants anon/authenticated full access to new public objects by
--    default; we revoke that and grant explicitly per object instead.
-- -----------------------------------------------------------------------------
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;

-- Internal helpers live in a schema that is NOT exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public;
-- authenticated needs USAGE so RLS policies can call the helper functions below.
grant usage on schema private to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Generic utilities
-- -----------------------------------------------------------------------------
create function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create function private.try_uuid(p_value text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return p_value::uuid;
exception when others then
  return null;
end;
$$;

create function private.slugify(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(
    trim(both '-' from regexp_replace(lower(coalesce(p_value, '')), '[^a-z0-9]+', '-', 'g')),
    60
  );
$$;

-- Australian Business Number checksum (ATO algorithm): subtract 1 from the
-- first digit, apply weights 10,1,3,5,7,9,11,13,15,17,19, sum mod 89 = 0.
-- Mirrored in src/lib/identity/abn.ts; both are tested against the same cases.
create function private.is_valid_abn(p_value text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_digits text := regexp_replace(coalesce(p_value, ''), '\s', '', 'g');
  v_weights int[] := array[10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  v_total int := 0;
  v_digit int;
begin
  if v_digits !~ '^[0-9]{11}$' then
    return false;
  end if;
  for i in 1..11 loop
    v_digit := substr(v_digits, i, 1)::int;
    if i = 1 then
      v_digit := v_digit - 1;
    end if;
    v_total := v_total + v_digit * v_weights[i];
  end loop;
  return v_total % 89 = 0;
end;
$$;

grant execute on function private.try_uuid(text) to authenticated, service_role;
grant execute on function private.is_valid_abn(text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Organisations (tenants)
-- -----------------------------------------------------------------------------
create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 200),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  legal_name text check (legal_name is null or char_length(legal_name) <= 300),
  abn text check (abn is null or private.is_valid_abn(abn)),
  timezone text not null default 'Australia/Sydney',
  -- 'simulation' means every outbound adapter is a sandbox: no real email,
  -- reports or money movement. 'live' additionally requires the deployment
  -- environment flag LIVE_SIDE_EFFECTS_ENABLED=true (both must agree).
  execution_mode text not null default 'simulation' check (execution_mode in ('simulation', 'live')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.organisations is 'Tenants. Every operational record belongs to exactly one organisation.';
comment on column public.organisations.execution_mode is 'simulation = sandbox adapters only. live requires LIVE_SIDE_EFFECTS_ENABLED in the deployment as well.';

create trigger organisations_set_updated_at
  before update on public.organisations
  for each row execute function private.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text check (full_name is null or char_length(full_name) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index profiles_email_lower_idx on public.profiles (lower(email));

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

create function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(new.email),
    nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '')
  )
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.sync_profile_from_auth_user();

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function private.sync_profile_from_auth_user();

-- Backfill users that existed before this migration.
insert into public.profiles (id, email)
select u.id, lower(u.email) from auth.users u
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- 5. RBAC reference data
-- -----------------------------------------------------------------------------
create table public.permissions (
  key text primary key check (key ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  category text not null,
  description text not null,
  is_sensitive boolean not null default false
);

create table public.roles (
  key text primary key check (key ~ '^[a-z][a-z_]*$'),
  name text not null,
  description text not null,
  -- A member may only grant or modify roles ranked at or below their own.
  rank int not null unique check (rank between 1 and 100)
);

create table public.role_permissions (
  role_key text not null references public.roles (key) on delete cascade,
  permission_key text not null references public.permissions (key) on delete cascade,
  primary key (role_key, permission_key)
);

insert into public.permissions (key, category, description, is_sensitive) values
  ('organisation.manage', 'administration', 'Edit organisation details and settings.', true),
  ('members.read', 'administration', 'View staff members and their roles.', false),
  ('members.manage', 'administration', 'Add staff, change roles and suspend members.', true),
  ('audit.read', 'administration', 'Read the immutable audit log.', true),
  ('settings.manage', 'administration', 'Change system settings and feature flags.', true),
  ('automation.read', 'automation', 'View the automation control centre, jobs and workflows.', false),
  ('automation.pause', 'automation', 'Pause automation kill switches (always safe).', false),
  ('automation.resume', 'automation', 'Resume paused automation kill switches.', true),
  ('jobs.manage', 'automation', 'Replay or discard dead-lettered jobs, reset circuit breakers, run self-tests.', true),
  ('events.read', 'automation', 'Read the domain event stream (live activity).', false),
  ('exceptions.read', 'automation', 'View the exception queue.', false),
  ('exceptions.manage', 'automation', 'Acknowledge, resolve and dismiss exceptions.', false),
  ('costs.read', 'finance', 'View operational cost records.', false);

insert into public.roles (key, name, description, rank) values
  ('owner', 'Owner', 'Full control, including ownership transfer.', 100),
  ('admin', 'Administrator', 'Full operational and administrative control.', 90),
  ('operations', 'Operations', 'Runs service operations and automation.', 60),
  ('finance', 'Finance', 'Invoices, payments, reconciliation and costs.', 50),
  ('sales', 'Sales', 'Leads, conversations and negotiations.', 40),
  ('analyst', 'Analyst', 'Read-only analytics and operational visibility.', 30),
  ('viewer', 'Viewer', 'Minimal read-only access.', 10);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'members.read'), ('operations', 'automation.read'), ('operations', 'automation.pause'),
  ('operations', 'jobs.manage'), ('operations', 'events.read'), ('operations', 'exceptions.read'),
  ('operations', 'exceptions.manage'),
  ('finance', 'members.read'), ('finance', 'automation.read'), ('finance', 'automation.pause'),
  ('finance', 'events.read'), ('finance', 'exceptions.read'), ('finance', 'costs.read'), ('finance', 'audit.read'),
  ('sales', 'members.read'), ('sales', 'automation.read'), ('sales', 'automation.pause'),
  ('sales', 'events.read'), ('sales', 'exceptions.read'),
  ('analyst', 'members.read'), ('analyst', 'automation.read'), ('analyst', 'events.read'),
  ('analyst', 'exceptions.read'), ('analyst', 'costs.read'),
  ('viewer', 'members.read'), ('viewer', 'events.read');

-- -----------------------------------------------------------------------------
-- 6. Memberships
-- -----------------------------------------------------------------------------
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  role_key text not null references public.roles (key),
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, profile_id)
);

create index memberships_profile_idx on public.memberships (profile_id) where status = 'active';

create trigger memberships_set_updated_at
  before update on public.memberships
  for each row execute function private.set_updated_at();

-- An organisation must always keep at least one active owner.
create function private.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_losing_owner boolean;
begin
  v_losing_owner := old.role_key = 'owner' and old.status = 'active' and (
    tg_op = 'DELETE' or new.role_key <> 'owner' or new.status <> 'active'
  );
  if not v_losing_owner then
    return coalesce(new, old);
  end if;
  -- The organisation itself is being deleted (cascade): nothing to protect.
  if not exists (select 1 from public.organisations o where o.id = old.organisation_id) then
    return coalesce(new, old);
  end if;
  -- Serialise concurrent owner changes for this organisation.
  perform 1 from public.organisations o where o.id = old.organisation_id for update;
  if not exists (
    select 1 from public.memberships m
    where m.organisation_id = old.organisation_id
      and m.role_key = 'owner'
      and m.status = 'active'
      and m.id <> old.id
  ) then
    raise exception 'An organisation must keep at least one active owner.'
      using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger memberships_protect_last_owner
  before update or delete on public.memberships
  for each row execute function private.protect_last_owner();

-- -----------------------------------------------------------------------------
-- 7. Authorisation helpers (used by RLS and RPCs)
--    SECURITY DEFINER so policies can read memberships without recursion.
--    Policies use `organisation_id in (select private.member_org_ids())` so the
--    set is evaluated once per statement instead of once per row.
-- -----------------------------------------------------------------------------
create function private.member_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  where m.profile_id = (select auth.uid())
    and m.status = 'active';
$$;

create function private.permitted_org_ids(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organisation_id
  from public.memberships m
  join public.role_permissions rp on rp.role_key = m.role_key
  where m.profile_id = (select auth.uid())
    and m.status = 'active'
    and rp.permission_key = p_permission;
$$;

create function private.has_permission(p_organisation_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.role_permissions rp on rp.role_key = m.role_key
    where m.organisation_id = p_organisation_id
      and m.profile_id = (select auth.uid())
      and m.status = 'active'
      and rp.permission_key = p_permission
  );
$$;

-- Raises insufficient_privilege unless the caller holds the permission.
-- Returns the caller's user id for convenience.
create function private.require_permission(p_organisation_id uuid, p_permission text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_organisation_id is null or not private.has_permission(p_organisation_id, p_permission) then
    raise exception 'Permission % is required for this action.', p_permission using errcode = '42501';
  end if;
  return v_user;
end;
$$;

create function private.role_rank(p_role_key text)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select r.rank from public.roles r where r.key = p_role_key;
$$;

create function private.caller_role_rank(p_organisation_id uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select r.rank
  from public.memberships m
  join public.roles r on r.key = m.role_key
  where m.organisation_id = p_organisation_id
    and m.profile_id = (select auth.uid())
    and m.status = 'active';
$$;

grant execute on function private.member_org_ids() to authenticated, service_role;
grant execute on function private.permitted_org_ids(text) to authenticated, service_role;
grant execute on function private.has_permission(uuid, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Row Level Security
-- -----------------------------------------------------------------------------
alter table public.organisations enable row level security;
alter table public.profiles enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.memberships enable row level security;

create policy organisations_select_members on public.organisations
  for select to authenticated
  using (id in (select private.member_org_ids()));

create policy profiles_select_self_or_colleague on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or id in (
      select m.profile_id from public.memberships m
      where m.organisation_id in (select private.member_org_ids())
    )
  );

create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy permissions_read on public.permissions for select to authenticated using (true);
create policy roles_read on public.roles for select to authenticated using (true);
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);

create policy memberships_select_same_org on public.memberships
  for select to authenticated
  using (organisation_id in (select private.member_org_ids()));

grant select on public.organisations, public.profiles, public.permissions, public.roles,
  public.role_permissions, public.memberships to authenticated;
-- Users may edit only their display name; email is synchronised from auth.users.
grant update (full_name) on public.profiles to authenticated;

grant all on public.organisations, public.profiles, public.permissions, public.roles,
  public.role_permissions, public.memberships to service_role;
