-- =============================================================================
-- Phase 5: pricing, terms, AI negotiation, quotations, agreements and clients
-- (specification §13–§15; NEGOTIATION_ENGINE.md; FINANCIAL_LOGIC.md §2).
--
--   Prices are computed here, deterministically, in integer cents. The
--   language model only chooses among options this database computed; its
--   output is validated in TypeScript and recorded with the validation result.
--   What happens next (draft, approval, automatic send, escalation) is decided
--   here from the autonomy mode, kill switches, takeover state and eligibility.
--
--   email.replied (category unknown) -> ai.classify_inbound
--     -> commercial intent on a qualified lead -> negotiation (sequences stop)
--     -> negotiation.reply_requested -> negotiation.respond
--   Agreements are accepted only through a secure, single-use link; vague
--   positive replies never count. Accepted agreements are immutable snapshots.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions
-- -----------------------------------------------------------------------------
insert into public.permissions (key, category, description, is_sensitive) values
  ('pricing.read', 'commercial', 'View pricing versions, price ladders and quotations.', false),
  ('pricing.manage', 'commercial', 'Create and activate pricing versions (unit prices, floors, discounts, GST).', true),
  ('pricing.approve_special', 'commercial', 'Approve special prices below the automatic floor or above the automatic discount.', true),
  ('ai.configure', 'commercial', 'Set the AI autonomy mode and manage the approved service facts the AI may use.', true),
  ('negotiations.read', 'commercial', 'View negotiations, AI drafts and their validation.', false),
  ('negotiations.manage', 'commercial', 'Approve, edit or reject AI drafts, create quotations and resolve escalations.', false),
  ('agreements.read', 'commercial', 'View agreements, acceptance records and clients.', false),
  ('agreements.manage', 'commercial', 'Prepare and send agreements for acceptance.', false),
  ('agreements.verify', 'commercial', 'Verify a customer''s authority to act for the business.', true),
  ('terms.manage', 'commercial', 'Draft and approve service terms versions (after legal review).', true);

insert into public.role_permissions (role_key, permission_key)
select r.key, p.key from public.roles r cross join public.permissions p
where r.key in ('owner', 'admin')
  and p.key in ('pricing.read', 'pricing.manage', 'pricing.approve_special', 'ai.configure', 'negotiations.read',
                'negotiations.manage', 'agreements.read', 'agreements.manage', 'agreements.verify', 'terms.manage');

insert into public.role_permissions (role_key, permission_key) values
  ('operations', 'pricing.read'), ('operations', 'negotiations.read'), ('operations', 'negotiations.manage'),
  ('operations', 'agreements.read'), ('operations', 'agreements.manage'), ('operations', 'agreements.verify'),
  ('sales', 'pricing.read'), ('sales', 'negotiations.read'), ('sales', 'negotiations.manage'),
  ('sales', 'agreements.read'), ('sales', 'agreements.manage'),
  ('finance', 'pricing.read'), ('finance', 'negotiations.read'), ('finance', 'agreements.read'),
  ('analyst', 'pricing.read'), ('analyst', 'negotiations.read');

-- -----------------------------------------------------------------------------
-- 2. Pricing versions and deterministic pricing (mirrored in src/lib/commercial/pricing.ts)
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'pricing_version',
  'Pricing settings. Only drafts change; one version is active; quotes and agreements keep the version they used.',
  array['draft'], array['retired'],
  array[['draft', 'active'], ['draft', 'retired'], ['active', 'retired']]
);

create table public.pricing_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  version int not null check (version >= 1),
  name text not null check (char_length(name) between 3 and 120),
  status text not null default 'draft',
  standard_unit_price_cents bigint not null check (standard_unit_price_cents between 0 and 100000000),
  minimum_unit_price_cents bigint not null check (minimum_unit_price_cents between 0 and 100000000),
  max_auto_discount_bps int not null check (max_auto_discount_bps between 0 and 5000),
  min_contribution_margin_bps int not null check (min_contribution_margin_bps between 0 and 9000),
  minimum_order_cents bigint not null check (minimum_order_cents between 0 and 1000000000),
  quote_validity_days int not null check (quote_validity_days between 1 and 90),
  payment_terms_days int not null check (payment_terms_days between 1 and 90),
  -- {industry_key: unit price cents}
  industry_overrides jsonb not null default '{}'::jsonb check (jsonb_typeof(industry_overrides) = 'object'),
  -- [{min_qty, discount_bps}]
  volume_tiers jsonb not null default '[]'::jsonb check (jsonb_typeof(volume_tiers) = 'array'),
  -- [{key, name, qty, price_cents}]
  packages jsonb not null default '[]'::jsonb check (jsonb_typeof(packages) = 'array'),
  gst_registered boolean not null default true,
  gst_rate_bps int not null default 1000 check (gst_rate_bps between 0 and 5000),
  notes text check (notes is null or char_length(notes) <= 1000),
  created_by uuid references public.profiles (id) on delete set null,
  activated_by uuid references public.profiles (id) on delete set null,
  activated_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, version),
  check (minimum_unit_price_cents <= standard_unit_price_cents)
);
create unique index pricing_versions_one_active_idx on public.pricing_versions (organisation_id) where status = 'active';
create trigger pricing_versions_state_machine before insert or update of status on public.pricing_versions
  for each row execute function private.enforce_state_machine('pricing_version');
create trigger pricing_versions_set_updated_at before update on public.pricing_versions
  for each row execute function private.set_updated_at();

create function private.protect_pricing_version()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (to_jsonb(new) - array['status', 'activated_by', 'activated_at', 'state_entered_at', 'updated_at'])
     is distinct from (to_jsonb(old) - array['status', 'activated_by', 'activated_at', 'state_entered_at', 'updated_at']) then
    raise exception 'Only draft pricing versions change. Create a new version instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger pricing_versions_protect before update on public.pricing_versions
  for each row execute function private.protect_pricing_version();

-- round_half_up(n * bps / 10000) for non-negative integers (FINANCIAL_LOGIC.md §2.2).
create function private.bps_of(p_amount bigint, p_bps int)
returns bigint language sql immutable set search_path = '' as $$
  select (p_amount * p_bps + 5000) / 10000;
$$;

-- One priced option. Integer arithmetic only.
create function private.price_option(
  p_v public.pricing_versions, p_quantity int, p_industry text, p_discount_bps int
)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  v_base bigint := coalesce((p_v.industry_overrides ->> p_industry)::bigint, p_v.standard_unit_price_cents);
  v_discount int := greatest(0, coalesce(p_discount_bps, 0));
  v_unit bigint;
  v_subtotal bigint;
  v_gst bigint;
begin
  v_unit := v_base - private.bps_of(v_base, v_discount);
  v_subtotal := v_unit * p_quantity;
  v_gst := case when p_v.gst_registered then private.bps_of(v_subtotal, p_v.gst_rate_bps) else 0 end;
  return jsonb_build_object(
    'quantity', p_quantity, 'base_unit_price_cents', v_base, 'discount_bps', v_discount, 'unit_price_cents', v_unit,
    'subtotal_cents', v_subtotal, 'gst_cents', v_gst, 'total_cents', v_subtotal + v_gst, 'gst_rate_bps',
    case when p_v.gst_registered then p_v.gst_rate_bps else 0 end,
    'below_floor', v_unit < p_v.minimum_unit_price_cents,
    'above_auto_discount', v_discount > p_v.max_auto_discount_bps,
    'below_minimum_order', v_subtotal < p_v.minimum_order_cents,
    'pricing_version_id', p_v.id
  );
end;
$$;

-- The options the AI and staff may offer without special approval (NEGOTIATION_ENGINE.md §3, §8.2).
create function private.price_ladder(p_v public.pricing_versions, p_quantity int, p_industry text)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  v_q int := greatest(1, p_quantity);
  v_tier int;
  v_out jsonb := '[]'::jsonb;
  v_opt jsonb;
  v_pkg jsonb;
  v_base bigint := coalesce((p_v.industry_overrides ->> p_industry)::bigint, p_v.standard_unit_price_cents);
  v_max_disc int;
begin
  v_opt := private.price_option(p_v, v_q, p_industry, 0);
  if not (v_opt ->> 'below_minimum_order')::boolean then
    v_out := v_out || jsonb_build_array(v_opt || jsonb_build_object('id', 'std', 'label', 'Standard price'));
  end if;
  select max((t ->> 'discount_bps')::int) into v_tier from jsonb_array_elements(p_v.volume_tiers) t
  where (t ->> 'min_qty')::int <= v_q;
  if coalesce(v_tier, 0) > 0 then
    v_opt := private.price_option(p_v, v_q, p_industry, least(v_tier, p_v.max_auto_discount_bps));
    if not (v_opt ->> 'below_floor')::boolean and not (v_opt ->> 'below_minimum_order')::boolean then
      v_out := v_out || jsonb_build_array(v_opt || jsonb_build_object('id', 'vol', 'label', 'Volume price'));
    end if;
  end if;
  -- The largest automatic discount that stays at or above the floor.
  v_max_disc := least(p_v.max_auto_discount_bps,
                      case when v_base = 0 then 0 else ((v_base - p_v.minimum_unit_price_cents) * 10000 / v_base)::int end);
  if v_max_disc > coalesce(v_tier, 0) and v_max_disc > 0 then
    v_opt := private.price_option(p_v, v_q, p_industry, v_max_disc);
    if not (v_opt ->> 'below_floor')::boolean and not (v_opt ->> 'below_minimum_order')::boolean then
      v_out := v_out || jsonb_build_array(v_opt || jsonb_build_object('id', 'max_disc', 'label', 'Best automatic price'));
    end if;
  end if;
  for v_pkg in select e from jsonb_array_elements(p_v.packages) e where (e ->> 'qty')::int >= v_q order by (e ->> 'qty')::int loop
    v_opt := jsonb_build_object(
      'id', 'pkg_' || (v_pkg ->> 'key'), 'label', v_pkg ->> 'name', 'quantity', (v_pkg ->> 'qty')::int,
      'base_unit_price_cents', v_base, 'discount_bps', 0,
      'unit_price_cents', (v_pkg ->> 'price_cents')::bigint / (v_pkg ->> 'qty')::int,
      'subtotal_cents', (v_pkg ->> 'price_cents')::bigint,
      'gst_cents', case when p_v.gst_registered then private.bps_of((v_pkg ->> 'price_cents')::bigint, p_v.gst_rate_bps) else 0 end,
      'gst_rate_bps', case when p_v.gst_registered then p_v.gst_rate_bps else 0 end,
      'below_floor', false, 'above_auto_discount', false, 'below_minimum_order', false, 'pricing_version_id', p_v.id);
    v_opt := v_opt || jsonb_build_object('total_cents', (v_opt ->> 'subtotal_cents')::bigint + (v_opt ->> 'gst_cents')::bigint);
    v_out := v_out || jsonb_build_array(v_opt);
  end loop;
  return v_out;
end;
$$;

create function private.validate_pricing_config(p jsonb)
returns void language plpgsql stable set search_path = '' as $$
declare
  v jsonb;
  k text;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'The pricing settings are required.' using errcode = '22023';
  end if;
  perform private.cfg_number(p, 'standard_unit_price_cents', 'Standard unit price', 0, 100000000, true);
  perform private.cfg_number(p, 'minimum_unit_price_cents', 'Minimum unit price', 0, 100000000, true);
  if (p ->> 'minimum_unit_price_cents')::bigint > (p ->> 'standard_unit_price_cents')::bigint then
    raise exception 'The minimum unit price cannot exceed the standard price.' using errcode = '22023';
  end if;
  perform private.cfg_number(p, 'max_auto_discount_bps', 'Maximum automatic discount', 0, 5000, true);
  perform private.cfg_number(p, 'min_contribution_margin_bps', 'Minimum contribution margin', 0, 9000, true);
  perform private.cfg_number(p, 'minimum_order_cents', 'Minimum order value', 0, 1000000000, true);
  perform private.cfg_number(p, 'quote_validity_days', 'Quote validity', 1, 90, true);
  perform private.cfg_number(p, 'payment_terms_days', 'Payment terms', 1, 90, true);
  perform private.cfg_number(p, 'gst_rate_bps', 'GST rate', 0, 5000, true);
  if jsonb_typeof(p -> 'gst_registered') <> 'boolean' then
    raise exception 'Say whether the business is registered for GST.' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(coalesce(p -> 'industry_overrides', '{}'::jsonb)) loop
    if not exists (select 1 from public.industries i where i.key = k) then
      raise exception 'Unknown industry "%".', k using errcode = '22023';
    end if;
    perform private.cfg_number(p -> 'industry_overrides', k, 'Price for ' || k, 0, 100000000, true);
  end loop;
  for v in select e from jsonb_array_elements(coalesce(p -> 'volume_tiers', '[]'::jsonb)) e loop
    perform private.cfg_number(v, 'min_qty', 'Tier quantity', 2, 1000, true);
    perform private.cfg_number(v, 'discount_bps', 'Tier discount', 1, 5000, true);
  end loop;
  for v in select e from jsonb_array_elements(coalesce(p -> 'packages', '[]'::jsonb)) e loop
    if coalesce(v ->> 'key', '') !~ '^[a-z][a-z0-9_]{1,29}$' or coalesce(char_length(v ->> 'name'), 0) not between 2 and 80 then
      raise exception 'Each package needs a key (lower case) and a name.' using errcode = '22023';
    end if;
    perform private.cfg_number(v, 'qty', 'Package quantity', 1, 1000, true);
    perform private.cfg_number(v, 'price_cents', 'Package price', 0, 1000000000, true);
  end loop;
end;
$$;

create function private.active_pricing_version(p_organisation_id uuid)
returns public.pricing_versions language sql stable security definer set search_path = '' as $$
  select * from public.pricing_versions v where v.organisation_id = p_organisation_id and v.status = 'active';
$$;

-- Seeded so simulation has prices. Assumptions until the owner sets real ones.
create function private.seed_pricing(p_organisation_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if exists (select 1 from public.pricing_versions v where v.organisation_id = p_organisation_id) then
    return;
  end if;
  insert into public.pricing_versions (
    organisation_id, version, name, standard_unit_price_cents, minimum_unit_price_cents, max_auto_discount_bps,
    min_contribution_margin_bps, minimum_order_cents, quote_validity_days, payment_terms_days, volume_tiers, notes
  ) values (
    p_organisation_id, 1, 'Seeded defaults', 25000, 18000, 1000, 2000, 25000, 14, 14,
    '[{"min_qty": 3, "discount_bps": 500}, {"min_qty": 5, "discount_bps": 1000}]'::jsonb,
    'Seeded placeholder prices for simulation. Review before any real quote.'
  ) returning id into v_id;
  update public.pricing_versions set status = 'active', activated_at = now() where id = v_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. Terms versions, AI settings and service facts
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'terms_version',
  'Service terms. Approved only with a legal review reference; agreements keep the version they were accepted under.',
  array['draft'], array['retired'],
  array[['draft', 'approved'], ['draft', 'retired'], ['approved', 'retired']]
);

create table public.terms_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  version int not null check (version >= 1),
  title text not null check (char_length(title) between 3 and 200),
  body text not null check (char_length(body) between 20 and 100000),
  status text not null default 'draft',
  legal_review_reference text check (legal_review_reference is null or char_length(legal_review_reference) between 5 and 300),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid references public.profiles (id) on delete set null,
  approved_by uuid references public.profiles (id) on delete set null,
  approved_at timestamptz,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organisation_id, version),
  check (status <> 'approved' or legal_review_reference is not null)
);
create trigger terms_versions_state_machine before insert or update of status on public.terms_versions
  for each row execute function private.enforce_state_machine('terms_version');
create function private.protect_terms_version()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (new.title is distinct from old.title or new.body is distinct from old.body) then
    raise exception 'Only draft terms change. Create a new version instead.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger terms_versions_protect before update on public.terms_versions
  for each row execute function private.protect_terms_version();

create table public.ai_settings (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  autonomy_mode text not null default 'manual' check (autonomy_mode in ('manual', 'supervised', 'controlled')),
  -- Intents that may send without approval in supervised mode.
  unattended_intents text[] not null default array['answer_question', 'explain_process']::text[],
  confidence_threshold numeric(3, 2) not null default 0.80 check (confidence_threshold between 0 and 1),
  model text not null default 'claude-opus-5-5' check (char_length(model) between 3 and 60),
  effort text not null default 'high' check (effort in ('low', 'medium', 'high', 'xhigh', 'max')),
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now()
);

create table public.service_facts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  title text not null check (char_length(title) between 3 and 200),
  body text not null check (char_length(body) between 5 and 2000),
  status text not null default 'active' check (status in ('active', 'retired')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);
create unique index service_facts_active_key_idx on public.service_facts (organisation_id, key) where status = 'active';
create function private.protect_service_fact()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.key is distinct from old.key or new.title is distinct from old.title or new.body is distinct from old.body then
    raise exception 'Service facts are kept as written; retire it and add a new one.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger service_facts_protect before update on public.service_facts
  for each row execute function private.protect_service_fact();

-- -----------------------------------------------------------------------------
-- 4. Negotiations, AI decisions, quotations, agreements, clients
-- -----------------------------------------------------------------------------
select private.define_state_machine(
  'negotiation',
  'A commercial conversation with one business. Accepted means an agreement was accepted through the secure link.',
  array['active'], array['accepted', 'declined'],
  array[
    ['active', 'quote_sent'], ['active', 'escalated'], ['active', 'declined'],
    ['quote_sent', 'counter_offer'], ['quote_sent', 'accepted'], ['quote_sent', 'declined'], ['quote_sent', 'expired'],
    ['quote_sent', 'escalated'],
    ['counter_offer', 'quote_sent'], ['counter_offer', 'escalated'], ['counter_offer', 'declined'],
    ['escalated', 'active'], ['escalated', 'quote_sent'], ['escalated', 'declined'],
    ['expired', 'active'], ['expired', 'quote_sent'], ['expired', 'declined'],
    -- An agreement accepted through the secure link closes the negotiation from any open state.
    ['active', 'accepted'], ['counter_offer', 'accepted'], ['escalated', 'accepted'], ['expired', 'accepted']
  ]
);

create table public.negotiations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  opportunity_id uuid references public.opportunities (id) on delete set null,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  status text not null default 'active',
  escalation_reason text check (escalation_reason is null or char_length(escalation_reason) <= 300),
  started_by uuid references public.profiles (id) on delete set null,
  closed_reason text check (closed_reason is null or char_length(closed_reason) <= 500),
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index negotiations_one_open_idx on public.negotiations (conversation_id)
  where status not in ('accepted', 'declined');
create index negotiations_org_idx on public.negotiations (organisation_id, updated_at desc);
create trigger negotiations_state_machine before insert or update of status on public.negotiations
  for each row execute function private.enforce_state_machine('negotiation');
create trigger negotiations_set_updated_at before update on public.negotiations
  for each row execute function private.set_updated_at();

create table public.ai_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete cascade,
  negotiation_id uuid references public.negotiations (id) on delete cascade,
  inbound_email_id uuid references public.inbound_emails (id) on delete set null,
  kind text not null check (kind in ('classification', 'reply')),
  model_key text not null check (model_key in ('simulated', 'anthropic')),
  model_name text not null check (char_length(model_name) <= 80),
  prompt_version text not null check (prompt_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  input_sha256 text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  -- The model's structured output exactly as returned (never edited).
  output jsonb not null check (jsonb_typeof(output) = 'object'),
  -- {ok, failures[], derived{}} from the deterministic validator.
  validation jsonb not null default '{}'::jsonb check (jsonb_typeof(validation) = 'object'),
  status text not null check (status in ('recorded', 'draft', 'pending_approval', 'sent', 'rejected', 'escalated', 'blocked')),
  proposed_option jsonb,
  quotation_id uuid,
  message_id uuid references public.email_messages (id) on delete set null,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or char_length(decision_note) <= 1000),
  input_tokens int not null default 0 check (input_tokens >= 0),
  output_tokens int not null default 0 check (output_tokens >= 0),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now()
);
create index ai_decisions_negotiation_idx on public.ai_decisions (negotiation_id, created_at desc);
create index ai_decisions_pending_idx on public.ai_decisions (organisation_id, created_at desc)
  where status in ('draft', 'pending_approval', 'escalated', 'blocked');

create function private.protect_ai_decision()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_mutable text[] := array['status', 'quotation_id', 'message_id', 'decided_by', 'decided_at', 'decision_note'];
begin
  if (to_jsonb(new) - v_mutable) is distinct from (to_jsonb(old) - v_mutable) then
    raise exception 'AI outputs are kept exactly as returned.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger ai_decisions_protect before update on public.ai_decisions
  for each row execute function private.protect_ai_decision();

select private.define_state_machine(
  'quotation',
  'Quotes are immutable once sent; a revised offer is a new quote and supersedes the previous one.',
  array['draft', 'sent'], array['accepted', 'declined', 'expired', 'superseded'],
  array[
    ['draft', 'sent'], ['draft', 'superseded'],
    ['sent', 'accepted'], ['sent', 'declined'], ['sent', 'expired'], ['sent', 'superseded']
  ]
);

create table public.quotations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  quote_number int not null check (quote_number >= 1),
  negotiation_id uuid not null references public.negotiations (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  pricing_version_id uuid not null references public.pricing_versions (id) on delete restrict,
  option_id text not null check (char_length(option_id) between 1 and 40),
  quantity int not null check (quantity between 1 and 1000),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  discount_bps int not null check (discount_bps between 0 and 10000),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  gst_rate_bps int not null check (gst_rate_bps between 0 and 5000),
  gst_cents bigint not null check (gst_cents >= 0),
  total_cents bigint not null,
  -- [{assessment_id, review_id}] human-confirmed potential violations covered.
  case_references jsonb not null default '[]'::jsonb check (jsonb_typeof(case_references) = 'array'),
  valid_until timestamptz not null,
  status text not null default 'sent',
  source text not null check (source in ('ai', 'staff')),
  special_price boolean not null default false,
  special_reason text check (special_reason is null or char_length(special_reason) between 10 and 1000),
  special_approved_by uuid references public.profiles (id) on delete set null,
  ai_decision_id uuid references public.ai_decisions (id) on delete set null,
  message_id uuid references public.email_messages (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organisation_id, quote_number),
  check (total_cents = subtotal_cents + gst_cents),
  check (subtotal_cents = unit_price_cents * quantity or option_id like 'pkg_%'),
  check (not special_price or (special_reason is not null and special_approved_by is not null))
);
create trigger quotations_state_machine before insert or update of status on public.quotations
  for each row execute function private.enforce_state_machine('quotation');
create function private.protect_quotation()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['status', 'state_entered_at', 'message_id']) is distinct from
     (to_jsonb(old) - array['status', 'state_entered_at', 'message_id']) then
    raise exception 'Quotes are immutable; make a new quote instead.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger quotations_protect before update on public.quotations
  for each row execute function private.protect_quotation();
alter table public.ai_decisions add constraint ai_decisions_quotation_fk
  foreign key (quotation_id) references public.quotations (id) on delete set null;

select private.define_state_machine(
  'agreement',
  'Customer agreements. Accepted only through the secure link; active once authority to act is verified.',
  array['draft'], array['completed', 'terminated', 'expired', 'declined'],
  array[
    ['draft', 'sent'], ['draft', 'terminated'],
    ['sent', 'accepted'], ['sent', 'expired'], ['sent', 'declined'], ['sent', 'terminated'],
    ['accepted', 'active'], ['accepted', 'terminated'],
    ['active', 'completed'], ['active', 'terminated']
  ]
);

create table public.agreements (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  agreement_number int not null check (agreement_number >= 1),
  negotiation_id uuid not null references public.negotiations (id) on delete cascade,
  quotation_id uuid not null references public.quotations (id) on delete restrict,
  business_id uuid not null references public.businesses (id) on delete cascade,
  contact_id uuid references public.business_contacts (id) on delete set null,
  terms_version_id uuid not null references public.terms_versions (id) on delete restrict,
  status text not null default 'draft',
  -- Everything the customer agrees to (spec §15), fixed when the link is sent.
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  token_hash text unique check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  token_expires_at timestamptz,
  accepted_at timestamptz,
  accepted_name text check (accepted_name is null or char_length(accepted_name) between 2 and 200),
  accepted_ip text check (accepted_ip is null or char_length(accepted_ip) <= 100),
  accepted_user_agent text check (accepted_user_agent is null or char_length(accepted_user_agent) <= 500),
  -- Immutable once written: content plus acceptance, with its hash.
  accepted_snapshot jsonb,
  accepted_snapshot_sha256 text check (accepted_snapshot_sha256 is null or accepted_snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  authority_status text not null default 'pending' check (authority_status in ('pending', 'verified', 'rejected')),
  authority_note text check (authority_note is null or char_length(authority_note) <= 1000),
  authority_verified_by uuid references public.profiles (id) on delete set null,
  authority_verified_at timestamptz,
  status_reason text check (status_reason is null or char_length(status_reason) <= 1000),
  sent_message_id uuid references public.email_messages (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  is_synthetic boolean not null default false,
  state_entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, agreement_number),
  check ((status in ('accepted', 'active', 'completed')) <= (accepted_snapshot is not null))
);
create trigger agreements_state_machine before insert or update of status on public.agreements
  for each row execute function private.enforce_state_machine('agreement');
create trigger agreements_set_updated_at before update on public.agreements
  for each row execute function private.set_updated_at();
create function private.protect_agreement()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (new.content is distinct from old.content or new.content_sha256 is distinct from old.content_sha256
     or new.terms_version_id is distinct from old.terms_version_id or new.quotation_id is distinct from old.quotation_id) then
    raise exception 'A sent agreement cannot change; make a new one.' using errcode = '42501';
  end if;
  if old.accepted_snapshot is not null and (new.accepted_snapshot is distinct from old.accepted_snapshot
     or new.accepted_snapshot_sha256 is distinct from old.accepted_snapshot_sha256 or new.accepted_at is distinct from old.accepted_at) then
    raise exception 'An accepted agreement snapshot never changes.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger agreements_protect before update on public.agreements
  for each row execute function private.protect_agreement();

create table public.agreement_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  agreement_id uuid not null references public.agreements (id) on delete cascade,
  assessment_id uuid references public.review_assessments (id) on delete set null,
  review_id uuid references public.review_cache (id) on delete set null,
  provider_review_id text,
  description text not null check (char_length(description) between 3 and 500),
  unit_price_cents bigint not null check (unit_price_cents >= 0)
);
create index agreement_items_agreement_idx on public.agreement_items (agreement_id);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  business_id uuid not null unique references public.businesses (id) on delete cascade,
  first_agreement_id uuid references public.agreements (id) on delete set null,
  status text not null default 'active' check (status in ('active', 'inactive')),
  is_synthetic boolean not null default false,
  created_at timestamptz not null default now()
);

-- Outbound mail written by the AI or composed by the system.
alter table public.email_messages
  add column origin text not null default 'staff' check (origin in ('staff', 'ai', 'system')),
  add column ai_decision_id uuid references public.ai_decisions (id) on delete set null;

-- -----------------------------------------------------------------------------
-- 5. Events, handlers, settings
-- -----------------------------------------------------------------------------
insert into public.event_types (event_type, current_version, entity_type, description, broadcast) values
  ('pricing.version_changed', 1, 'pricing_version', 'A pricing version was created, changed or activated.', true),
  ('terms.version_changed', 1, 'terms_version', 'A terms version was created, approved or retired.', true),
  ('ai.settings_changed', 1, 'organisation', 'The AI autonomy mode or service facts changed.', true),
  ('negotiation.started', 1, 'negotiation', 'A negotiation started; marketing sequences for the business stopped.', true),
  ('negotiation.changed', 1, 'negotiation', 'A negotiation changed status (quote sent, counter-offer, escalated, accepted, declined, expired).', true),
  ('negotiation.reply_requested', 1, 'negotiation', 'A customer message in a negotiation needs a reply (AI draft requested).', false),
  ('ai.decision_recorded', 1, 'ai_decision', 'An AI classification or reply proposal was recorded with its validation result.', true),
  ('quote.generated', 1, 'quotation', 'A quotation was generated and sent.', true),
  ('agreement.sent', 1, 'agreement', 'An agreement link was sent for acceptance.', true),
  ('agreement.confirmed', 1, 'agreement', 'A customer accepted an agreement through the secure link.', true),
  ('authorisation.verified', 1, 'agreement', 'A customer''s authority to act for the business was verified or rejected.', true),
  ('client.created', 1, 'client', 'A business became a client (accepted agreement with verified authority).', true);

insert into public.job_handlers (
  key, description, category, queue_name, max_attempts, backoff_base_seconds,
  backoff_max_seconds, lease_seconds, control_keys, dependency_key
) values
  ('ai.classify_inbound', 'Classifies a reply that the rules could not (AI, structured output) and starts or updates negotiations.',
   'business', 'jobs_default', 5, 15, 900, 90, '{all_automation}', null),
  ('negotiation.respond', 'Drafts a negotiation reply with the AI, validates it deterministically and routes it by autonomy mode.',
   'business', 'jobs_default', 5, 15, 900, 90, '{all_automation,ai_replies}', null);

insert into public.event_subscriptions (event_type, handler_key) values
  ('email.replied', 'ai.classify_inbound'),
  ('negotiation.reply_requested', 'negotiation.respond');

-- -----------------------------------------------------------------------------
-- 6. Internals
-- -----------------------------------------------------------------------------
create function private.format_aud(p_cents bigint)
returns text language sql immutable set search_path = '' as $$
  select 'A$' || to_char(p_cents / 100.0, 'FM999,999,999,990.00');
$$;

create function private.negotiation_changed(p_negotiation_id uuid, p_from text, p_actor_type text, p_actor text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  perform private.publish_event(
    v_n.organisation_id, 'negotiation.changed', 'negotiation', v_n.id,
    jsonb_build_object('business_id', v_n.business_id, 'from', p_from, 'to', v_n.status, 'reason', left(p_reason, 200)),
    'negotiation.changed:' || v_n.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    p_actor_type, p_actor, 'negotiation', null, null, null, null, v_n.is_synthetic
  );
end;
$$;

create function private.set_negotiation_status(p_negotiation_id uuid, p_status text, p_reason text, p_actor_type text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id for update;
  if not found or v_n.status = p_status then
    return;
  end if;
  update public.negotiations set status = p_status,
    escalation_reason = case when p_status = 'escalated' then left(p_reason, 300) else escalation_reason end,
    closed_reason = case when p_status in ('accepted', 'declined') then left(p_reason, 500) else closed_reason end
  where id = v_n.id;
  perform private.negotiation_changed(v_n.id, v_n.status, p_actor_type, p_actor, p_reason);
end;
$$;

-- Starts (or returns) the open negotiation for a conversation. Marketing sequences stop.
create function private.start_negotiation(p_conversation_id uuid, p_actor_type text, p_actor text, p_started_by uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_c public.conversations%rowtype;
  v_id uuid;
  v_opp uuid;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id;
  select n.id into v_id from public.negotiations n
  where n.conversation_id = v_c.id and n.status not in ('accepted', 'declined');
  if v_id is not null then
    return v_id;
  end if;
  select o.id into v_opp from public.opportunities o where o.business_id = v_c.business_id;
  insert into public.negotiations (organisation_id, business_id, opportunity_id, conversation_id, started_by, is_synthetic)
  values (v_c.organisation_id, v_c.business_id, v_opp, v_c.id, p_started_by, v_c.is_synthetic)
  returning id into v_id;
  perform private.stop_business_outreach(v_c.business_id, 'negotiation_started', p_actor_type, p_actor);
  perform private.publish_event(
    v_c.organisation_id, 'negotiation.started', 'negotiation', v_id,
    jsonb_build_object('business_id', v_c.business_id, 'conversation_id', v_c.id),
    'negotiation.started:' || v_id::text, p_actor_type, p_actor, 'negotiation', null, null, null, null, v_c.is_synthetic
  );
  return v_id;
end;
$$;

create function private.request_negotiation_reply(p_negotiation_id uuid, p_key text, p_actor_type text, p_actor text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  return private.publish_event(
    v_n.organisation_id, 'negotiation.reply_requested', 'negotiation', v_n.id,
    jsonb_build_object('business_id', v_n.business_id),
    'negotiation.reply_requested:' || v_n.id::text || ':' || p_key, p_actor_type, p_actor, 'negotiation',
    null, null, null, null, v_n.is_synthetic
  );
end;
$$;

-- Human-confirmed potential violations of the business, the cases a quote and agreement can cover.
create function private.confirmed_cases(p_business_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'assessment_id', a.id, 'review_id', c.id, 'provider_review_id', c.provider_review_id,
    'classification', a.verified_classification, 'rating', c.rating, 'published_at', c.published_at
  ) order by c.published_at desc), '[]'::jsonb)
  from public.review_cache c join public.review_assessments a on a.id = c.current_assessment_id
  where c.business_id = p_business_id and c.retain_until > now()
    and a.verification_status <> 'unverified' and a.verified_eligibility = 'potentially_eligible';
$$;

create function private.negotiation_ladder(p_negotiation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_b public.businesses%rowtype;
  v_v public.pricing_versions%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  select * into v_b from public.businesses b where b.id = v_n.business_id;
  v_v := private.active_pricing_version(v_n.organisation_id);
  if v_v.id is null then
    return '[]'::jsonb;
  end if;
  return private.price_ladder(v_v, greatest(1, jsonb_array_length(private.confirmed_cases(v_b.id))), v_b.industry_key);
end;
$$;

create function private.quote_block(p_q public.quotations)
returns text language sql immutable set search_path = '' as $$
  select concat_ws(E'\n',
    '',
    'Quotation Q-' || lpad(p_q.quote_number::text, 5, '0') || ' (valid until ' || to_char(p_q.valid_until at time zone 'Australia/Sydney', 'FMDD Month YYYY') || ')',
    'Reviews covered: ' || p_q.quantity::text || ' review(s) we assessed as potential policy violations.',
    'Price per review whose removal is verified: ' || private.format_aud(p_q.unit_price_cents) || ' excluding GST.',
    'Estimated subtotal: ' || private.format_aud(p_q.subtotal_cents) || ' excluding GST.',
    case when p_q.gst_cents > 0 then 'GST: ' || private.format_aud(p_q.gst_cents) || '.' end,
    'Estimated total: ' || private.format_aud(p_q.total_cents) || case when p_q.gst_cents > 0 then ' including GST.' else '.' end,
    'You pay only for reviews whose removal is verified. No removal is guaranteed: Google decides.'
  );
$$;

-- Creates a sent quote from a ladder option (or a special price) and supersedes earlier ones.
create function private.create_quote(
  p_negotiation_id uuid, p_option jsonb, p_source text, p_actor uuid, p_ai_decision_id uuid,
  p_special_reason text, p_special_approved_by uuid
)
returns public.quotations language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_v public.pricing_versions%rowtype;
  v_q public.quotations%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id for update;
  select * into v_v from public.pricing_versions v where v.id = (p_option ->> 'pricing_version_id')::uuid;
  update public.quotations set status = 'superseded' where negotiation_id = v_n.id and status = 'sent';
  insert into public.quotations (
    organisation_id, quote_number, negotiation_id, business_id, pricing_version_id, option_id, quantity, unit_price_cents,
    discount_bps, subtotal_cents, gst_rate_bps, gst_cents, total_cents, case_references, valid_until, status, source,
    special_price, special_reason, special_approved_by, ai_decision_id, created_by, is_synthetic
  ) values (
    v_n.organisation_id,
    coalesce((select max(q.quote_number) + 1 from public.quotations q where q.organisation_id = v_n.organisation_id), 1),
    v_n.id, v_n.business_id, v_v.id, p_option ->> 'id', (p_option ->> 'quantity')::int,
    (p_option ->> 'unit_price_cents')::bigint, (p_option ->> 'discount_bps')::int, (p_option ->> 'subtotal_cents')::bigint,
    (p_option ->> 'gst_rate_bps')::int, (p_option ->> 'gst_cents')::bigint, (p_option ->> 'total_cents')::bigint,
    private.confirmed_cases(v_n.business_id), now() + make_interval(days => v_v.quote_validity_days), 'sent', p_source,
    p_special_reason is not null, p_special_reason, p_special_approved_by, p_ai_decision_id, p_actor, v_n.is_synthetic
  )
  returning * into v_q;
  if v_n.status in ('active', 'counter_offer', 'escalated', 'expired') then
    perform private.set_negotiation_status(v_n.id, 'quote_sent', 'Quote Q-' || v_q.quote_number::text || ' sent.',
      case when p_actor is null then 'automation' else 'user' end, coalesce(p_actor::text, 'ai'));
  end if;
  perform private.publish_event(
    v_n.organisation_id, 'quote.generated', 'quotation', v_q.id,
    jsonb_build_object('negotiation_id', v_n.id, 'business_id', v_n.business_id, 'pricing_version_id', v_v.id,
                       'option_id', v_q.option_id, 'quantity', v_q.quantity, 'total_cents', v_q.total_cents,
                       'source', p_source, 'special_price', v_q.special_price),
    'quote.generated:' || v_q.id::text, case when p_actor is null then 'automation' else 'user' end,
    coalesce(p_actor::text, 'ai'), 'negotiation', null, null, null, null, v_n.is_synthetic
  );
  return v_q;
end;
$$;

-- Queues a reply in the negotiation's conversation (AI-written or staff-approved), with an optional quote.
create function private.send_negotiation_reply(
  p_negotiation_id uuid, p_text text, p_option jsonb, p_origin text, p_actor uuid, p_ai_decision_id uuid,
  p_special_reason text, p_special_approved_by uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_c public.conversations%rowtype;
  v_identity uuid;
  v_q public.quotations%rowtype;
  v_body text := btrim(p_text);
  v_msg uuid;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  select * into v_c from public.conversations c where c.id = v_n.conversation_id;
  if (private.suppression_for(v_c.organisation_id, v_c.contact_address)).id is not null then
    raise exception 'The address is suppressed, so no email can be sent to it.' using errcode = '23514';
  end if;
  select m.sending_identity_id into v_identity from public.email_messages m
  join public.sending_identities s on s.id = m.sending_identity_id and s.status = 'approved'
  where m.conversation_id = v_c.id and m.sent_at is not null order by m.sent_at desc limit 1;
  if v_identity is null then
    raise exception 'No approved sending identity has written to this contact.' using errcode = '23514';
  end if;
  if v_body is null or char_length(v_body) > 15000 then
    raise exception 'The reply must be 1 to 15,000 characters.' using errcode = '22023';
  end if;
  if v_body ~* '\mBSB\M|account\s+(number|no\.?)\s*:?\s*[0-9]' then
    raise exception 'Replies may not contain bank details; they are sent only on invoices from the banking settings.' using errcode = '23514';
  end if;
  if p_option is not null then
    v_q := private.create_quote(v_n.id, p_option, case when p_origin = 'ai' then 'ai' else 'staff' end, p_actor,
                                p_ai_decision_id, p_special_reason, p_special_approved_by);
    v_body := v_body || E'\n' || private.quote_block(v_q);
  end if;
  insert into public.email_messages (
    organisation_id, kind, conversation_id, business_id, contact_id, sending_identity_id, to_address, staff_body,
    idempotency_key, created_by, origin, ai_decision_id, is_synthetic
  ) values (
    v_c.organisation_id, 'reply', v_c.id, v_c.business_id, v_c.contact_id, v_identity, v_c.contact_address, v_body,
    'negotiation:' || v_n.id::text || ':' || coalesce(p_ai_decision_id::text, md5(v_body)) || ':' || floor(extract(epoch from now()) / 60)::bigint::text,
    p_actor, p_origin, p_ai_decision_id, v_c.is_synthetic
  )
  returning id into v_msg;
  if v_q.id is not null then
    update public.quotations set message_id = v_msg where id = v_q.id;
  end if;
  update public.conversations set awaiting = 'customer', unread_count = 0,
    status = case when status = 'needs_attention' then 'open' else status end
  where id = v_c.id;
  perform private.enqueue_email_send(v_msg, 'negotiation');
  return jsonb_build_object('message_id', v_msg, 'quotation_id', v_q.id);
end;
$$;

-- Expires quotes and agreement links (hourly).
create function private.expire_commercial()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_q record;
  v_a record;
  v_quotes int := 0;
  v_links int := 0;
begin
  for v_q in select q.id, q.negotiation_id from public.quotations q where q.status = 'sent' and q.valid_until < now() limit 500 loop
    update public.quotations set status = 'expired' where id = v_q.id;
    if not exists (select 1 from public.quotations q where q.negotiation_id = v_q.negotiation_id and q.status = 'sent') then
      perform private.set_negotiation_status(v_q.negotiation_id, 'expired', 'The quote expired.', 'system', null)
      from public.negotiations n where n.id = v_q.negotiation_id and n.status = 'quote_sent';
    end if;
    v_quotes := v_quotes + 1;
  end loop;
  for v_a in select a.id from public.agreements a where a.status = 'sent' and a.token_expires_at < now() limit 500 loop
    update public.agreements set status = 'expired', status_reason = 'The acceptance link expired.' where id = v_a.id;
    v_links := v_links + 1;
  end loop;
  return jsonb_build_object('quotes_expired', v_quotes, 'agreements_expired', v_links);
end;
$$;

select cron.schedule('riq-commercial-hourly', '41 * * * *', 'select private.expire_commercial()');

-- Seed pricing for existing and new organisations (defaults keep the earlier seeding).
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
  return new;
end;
$$;
select private.seed_pricing(o.id) from public.organisations o;

-- Phase 5: the send gate also holds AI-written replies on conversations a person took over.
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
  -- Phase 5: AI-written replies are automated mail too.
  if (v_m.kind = 'campaign' or v_m.origin = 'ai') and v_cv.automation_paused then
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
-- -----------------------------------------------------------------------------
-- 7. Worker RPCs: AI classification and negotiation replies
-- -----------------------------------------------------------------------------
create function public.ai_classify_begin(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_i public.inbound_emails%rowtype;
  v_negotiation uuid;
begin
  select * into v_i from public.inbound_emails i where i.id = p_inbound_id and i.organisation_id = v_job.organisation_id;
  if not found or v_i.conversation_id is null then
    return jsonb_build_object('action', 'skip', 'reason', 'not_matched');
  end if;
  if exists (select 1 from public.ai_decisions d where d.inbound_email_id = v_i.id and d.kind = 'classification') then
    return jsonb_build_object('action', 'skip', 'reason', 'already_classified');
  end if;
  select n.id into v_negotiation from public.negotiations n
  where n.conversation_id = v_i.conversation_id and n.status not in ('accepted', 'declined');
  return jsonb_build_object('action', 'classify', 'category', v_i.category, 'subject', v_i.subject, 'text', v_i.text_body,
    'in_negotiation', v_negotiation is not null, 'is_synthetic', v_i.is_synthetic,
    'model', coalesce((select s.model from public.ai_settings s where s.organisation_id = v_i.organisation_id), 'claude-opus-5-5'),
    'effort', coalesce((select s.effort from public.ai_settings s where s.organisation_id = v_i.organisation_id), 'high'));
end;
$$;

-- Records a classification (rules or AI) and applies its commercial effect.
create function public.ai_classify_record(p_inbound_id uuid, p_job_id uuid, p_lease_token uuid, p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_i public.inbound_emails%rowtype;
  v_c public.conversations%rowtype;
  v_o public.opportunities%rowtype;
  v_category text := p_result ->> 'category';
  v_source text := p_result ->> 'model_key';
  v_neg uuid;
  v_n public.negotiations%rowtype;
  v_decision uuid;
  v_commercial boolean;
begin
  select * into v_i from public.inbound_emails i where i.id = p_inbound_id and i.organisation_id = v_job.organisation_id for update;
  if not found or v_i.conversation_id is null then
    return jsonb_build_object('outcome', 'skipped');
  end if;
  if v_category is null or not (v_category = any (private.inbound_categories())) or v_source not in ('rules', 'simulated', 'anthropic') then
    raise exception 'The classification is not valid.' using errcode = '22023';
  end if;
  select * into v_c from public.conversations c where c.id = v_i.conversation_id for update;
  select * into v_o from public.opportunities o where o.business_id = v_c.business_id;
  select * into v_n from public.negotiations n where n.conversation_id = v_c.id and n.status not in ('accepted', 'declined');

  if v_source <> 'rules' then
    if exists (select 1 from public.ai_decisions d where d.inbound_email_id = v_i.id and d.kind = 'classification') then
      return jsonb_build_object('outcome', 'duplicate');
    end if;
    insert into public.ai_decisions (
      organisation_id, conversation_id, negotiation_id, inbound_email_id, kind, model_key, model_name, prompt_version,
      input_sha256, output, validation, status, input_tokens, output_tokens, cost_micros, is_synthetic
    ) values (
      v_i.organisation_id, v_c.id, v_n.id, v_i.id, 'classification', v_source, coalesce(p_result ->> 'model_name', v_source),
      coalesce(p_result ->> 'prompt_version', '1.0.0'), coalesce(p_result ->> 'input_sha256', v_i.body_sha256),
      coalesce(p_result -> 'output', jsonb_build_object('category', v_category)), jsonb_build_object('ok', true), 'recorded',
      coalesce((p_result #>> '{usage,input_tokens}')::int, 0), coalesce((p_result #>> '{usage,output_tokens}')::int, 0),
      coalesce((p_result #>> '{usage,cost_micros}')::bigint, 0), v_i.is_synthetic
    ) returning id into v_decision;
    if coalesce((p_result #>> '{usage,cost_micros}')::bigint, 0) > 0 then
      perform public.record_cost_event(v_i.organisation_id, 'ai_input_tokens', (p_result #>> '{usage,cost_micros}')::bigint,
        'AUD', 1, 'ai_decision:' || v_decision::text, coalesce((p_result #>> '{usage,input_tokens}')::int, 0), 'token',
        v_source, p_job_id, null, 'ai_decision', v_decision, v_job.correlation_id, true, v_i.is_synthetic);
    end if;
    update public.inbound_emails set category = v_category,
      classification_reasons = coalesce(p_result -> 'reasons', classification_reasons)
    where id = v_i.id and category = 'unknown';
    update public.conversations set last_category = v_category where id = v_c.id;
    perform private.publish_event(
      v_i.organisation_id, 'ai.decision_recorded', 'ai_decision', v_decision,
      jsonb_build_object('kind', 'classification', 'status', 'recorded', 'model_key', v_source, 'conversation_id', v_c.id),
      'ai.decision_recorded:' || v_decision::text, 'ai', v_source, 'negotiation', v_job.correlation_id, v_job.event_id,
      null, null, v_i.is_synthetic
    );
    -- AI-detected unsubscribe, complaint or payment-detail change: the same fail-safe effects as the rules.
    if v_category = 'unsubscribe' then
      perform private.apply_unsubscribe(v_i.organisation_id, v_c.contact_address, v_c.contact_id, null, 'reply', v_i.is_synthetic);
    elsif v_category = 'complaint' then
      perform private.add_suppression(v_i.organisation_id, 'address', v_c.contact_address, 'complaint', v_c.contact_id, v_i.id,
                                      'The recipient complained by reply (AI-classified).', null, v_i.is_synthetic);
    elsif v_category = 'potential_security_threat' then
      update public.conversations set automation_paused = true, paused_at = now(),
        pause_reason = 'Possible payment-detail fraud: automation paused.' where id = v_c.id;
      perform private.raise_exception_record(
        v_i.organisation_id, 'email.security_threat', 'critical', 'Possible payment-detail fraud in a reply',
        'A reply asked to change bank or payment details. Nothing was changed. Verify by phone using known details.',
        jsonb_build_object('inbound_id', v_i.id, 'conversation_id', v_c.id), 'conversation', v_c.id,
        'security_threat:' || v_i.id::text, null);
    elsif v_category = 'payment_confirmation' then
      perform private.raise_exception_record(
        v_i.organisation_id, 'payment.claimed_by_email', 'info', 'A customer says they have paid',
        'Check the bank reconciliation. An invoice is never marked paid because of an email.',
        jsonb_build_object('inbound_id', v_i.id, 'conversation_id', v_c.id), 'conversation', v_c.id,
        'payment_claim:' || v_i.id::text, null);
    end if;
  end if;

  -- Negotiation effects.
  v_commercial := v_category in ('interested', 'asking_for_price', 'requesting_information', 'ready_to_proceed', 'negotiating', 'counteroffer');
  if v_category in ('unsubscribe', 'complaint', 'not_interested') and v_n.id is not null then
    perform private.set_negotiation_status(v_n.id, 'declined', 'The customer ' || replace(v_category, '_', ' ') || '.', 'automation', 'ai');
  elsif v_commercial then
    if v_n.id is null and v_o.status = 'qualified' and v_o.compliance_status = 'eligible' then
      v_neg := private.start_negotiation(v_c.id, 'automation', 'ai', null);
    else
      v_neg := v_n.id;
    end if;
    if v_neg is not null then
      if v_category = 'counteroffer' then
        perform private.set_negotiation_status(v_neg, 'counter_offer', 'The customer made a counter-offer.', 'automation', 'ai')
        from public.negotiations n where n.id = v_neg and n.status = 'quote_sent';
      end if;
      perform private.request_negotiation_reply(v_neg, 'inbound:' || v_i.id::text, 'automation', 'ai');
    end if;
  end if;
  return jsonb_build_object('outcome', 'recorded', 'category', v_category, 'negotiation_id', coalesce(v_neg, v_n.id));
end;
$$;

-- Everything the model may see, computed here. The minimum price is never included.
create function public.negotiation_respond_begin(p_negotiation_id uuid, p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_n public.negotiations%rowtype;
  v_c public.conversations%rowtype;
  v_b public.businesses%rowtype;
  v_s public.ai_settings%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id and n.organisation_id = v_job.organisation_id;
  if not found or v_n.status in ('accepted', 'declined') then
    return jsonb_build_object('action', 'skip', 'reason', 'not_open');
  end if;
  select * into v_c from public.conversations c where c.id = v_n.conversation_id;
  select * into v_b from public.businesses b where b.id = v_n.business_id;
  select * into v_s from public.ai_settings s where s.organisation_id = v_n.organisation_id;
  return jsonb_build_object(
    'action', 'propose',
    'negotiation', jsonb_build_object('id', v_n.id, 'status', v_n.status),
    'business', jsonb_build_object('name', v_b.display_name, 'industry_key', v_b.industry_key,
                                   'location', concat_ws(' ', v_b.suburb, v_b.state)),
    'cases', private.confirmed_cases(v_b.id),
    'ladder', private.negotiation_ladder(v_n.id),
    'facts', (select coalesce(jsonb_agg(jsonb_build_object('id', f.key, 'title', f.title, 'body', f.body) order by f.key), '[]'::jsonb)
              from public.service_facts f where f.organisation_id = v_n.organisation_id and f.status = 'active'),
    'quotes', (select coalesce(jsonb_agg(jsonb_build_object('quote_number', q.quote_number, 'option_id', q.option_id,
                 'unit_price_cents', q.unit_price_cents, 'total_cents', q.total_cents, 'status', q.status) order by q.created_at), '[]'::jsonb)
               from public.quotations q where q.negotiation_id = v_n.id),
    'history', (select coalesce(jsonb_agg(h.item order by h.at), '[]'::jsonb) from (
      select m.created_at as at, jsonb_build_object('from', 'us', 'text', left(coalesce(m.text_body, m.staff_body), 4000)) as item
      from public.email_messages m where m.conversation_id = v_c.id and m.status not in ('cancelled', 'blocked')
      union all
      select i.received_at, jsonb_build_object('from', 'customer', 'text', left(i.text_body, 4000))
      from public.inbound_emails i where i.conversation_id = v_c.id and i.duplicate_of is null
      order by 1 desc limit 20) h),
    'settings', jsonb_build_object('model', coalesce(v_s.model, 'claude-opus-5-5'), 'effort', coalesce(v_s.effort, 'high')),
    'is_synthetic', v_n.is_synthetic or v_c.is_synthetic
  );
end;
$$;

-- Records the proposal and decides what happens: blocked, escalated, draft, approval, or sent.
create function public.negotiation_respond_record(p_negotiation_id uuid, p_job_id uuid, p_lease_token uuid, p_decision jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.background_jobs%rowtype := private.require_job_lease(p_job_id, p_lease_token);
  v_n public.negotiations%rowtype;
  v_c public.conversations%rowtype;
  v_s public.ai_settings%rowtype;
  v_out jsonb := p_decision -> 'output';
  v_valid boolean := coalesce((p_decision #>> '{validation,ok}')::boolean, false);
  v_intent text := v_out ->> 'reply_intent';
  v_escalation text := coalesce(v_out ->> 'escalation_reason', p_decision #>> '{validation,derived,escalation}');
  v_option jsonb;
  v_option_id text := v_out ->> 'proposed_option_id';
  v_mode text;
  v_status text;
  v_id uuid;
  v_blocked text;
  v_sent jsonb;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id and n.organisation_id = v_job.organisation_id for update;
  if not found then
    raise exception 'Negotiation not found.' using errcode = 'P0002';
  end if;
  if coalesce(p_decision ->> 'model_key', '') not in ('simulated', 'anthropic') or jsonb_typeof(v_out) <> 'object' then
    raise exception 'The decision is not valid.' using errcode = '22023';
  end if;
  select * into v_c from public.conversations c where c.id = v_n.conversation_id;
  select * into v_s from public.ai_settings s where s.organisation_id = v_n.organisation_id;
  v_mode := coalesce(v_s.autonomy_mode, 'manual');
  -- The option must be one this database computes now; the model never supplies a price.
  if v_option_id is not null then
    select o into v_option from jsonb_array_elements(private.negotiation_ladder(v_n.id)) o where o ->> 'id' = v_option_id;
    if v_option is null then
      v_valid := false;
    end if;
  end if;

  if not v_valid then
    v_status := 'blocked';
  elsif v_escalation is not null or v_intent = 'escalate' then
    v_status := 'escalated';
  elsif v_mode = 'manual' then
    v_status := 'draft';
  else
    v_status := 'pending_approval';
    if not coalesce((v_out ->> 'approval_required')::boolean, true)
       and ((v_mode = 'supervised' and v_intent = any (coalesce(v_s.unattended_intents, array['answer_question', 'explain_process'])))
            or (v_mode = 'controlled' and coalesce((v_out ->> 'confidence')::numeric, 0) >= coalesce(v_s.confidence_threshold, 0.8))) then
      v_blocked := case
        when v_c.automation_paused then 'The conversation is taken over.'
        when cardinality(private.blocking_controls(v_n.organisation_id, array['all_automation', 'ai_replies', 'outbound_email'])) > 0
          then 'AI replies or outbound email are paused.'
        when (private.suppression_for(v_n.organisation_id, v_c.contact_address)).id is not null then 'The address is suppressed.'
      end;
      if v_blocked is null then
        v_status := 'sent';
      end if;
    end if;
  end if;

  insert into public.ai_decisions (
    organisation_id, conversation_id, negotiation_id, kind, model_key, model_name, prompt_version, input_sha256, output,
    validation, status, proposed_option, input_tokens, output_tokens, cost_micros, decision_note, is_synthetic
  ) values (
    v_n.organisation_id, v_c.id, v_n.id, 'reply', p_decision ->> 'model_key', coalesce(p_decision ->> 'model_name', 'unknown'),
    coalesce(p_decision ->> 'prompt_version', '1.0.0'), coalesce(p_decision ->> 'input_sha256', repeat('0', 64)), v_out,
    coalesce(p_decision -> 'validation', '{}'::jsonb), case when v_status = 'sent' then 'pending_approval' else v_status end,
    v_option, coalesce((p_decision #>> '{usage,input_tokens}')::int, 0), coalesce((p_decision #>> '{usage,output_tokens}')::int, 0),
    coalesce((p_decision #>> '{usage,cost_micros}')::bigint, 0), v_blocked, v_n.is_synthetic or v_c.is_synthetic
  ) returning id into v_id;
  if coalesce((p_decision #>> '{usage,cost_micros}')::bigint, 0) > 0 then
    perform public.record_cost_event(v_n.organisation_id, 'ai_output_tokens', (p_decision #>> '{usage,cost_micros}')::bigint,
      'AUD', 1, 'ai_decision:' || v_id::text, coalesce((p_decision #>> '{usage,output_tokens}')::int, 0), 'token',
      p_decision ->> 'model_key', p_job_id, null, 'ai_decision', v_id, v_job.correlation_id, true, v_n.is_synthetic);
  end if;

  if v_status = 'sent' then
    v_sent := private.send_negotiation_reply(v_n.id, v_out ->> 'recommended_response',
      case when v_intent in ('send_quote', 'offer_discount') then v_option end, 'ai', null, v_id, null, null);
    update public.ai_decisions set status = 'sent', message_id = (v_sent ->> 'message_id')::uuid,
      quotation_id = (v_sent ->> 'quotation_id')::uuid, decided_at = now() where id = v_id;
  elsif v_status = 'escalated' then
    perform private.set_negotiation_status(v_n.id, 'escalated', coalesce(v_escalation, 'escalate'), 'automation', 'ai');
    update public.conversations set status = 'needs_attention' where id = v_c.id and status <> 'needs_attention';
    perform private.raise_exception_record(
      v_n.organisation_id, 'negotiation.escalated', 'warning', 'A negotiation needs a person',
      'Reason: ' || replace(coalesce(v_escalation, 'escalate'), '_', ' ') || '.',
      jsonb_build_object('negotiation_id', v_n.id, 'decision_id', v_id), 'negotiation', v_n.id,
      'negotiation_escalated:' || v_id::text, v_job.correlation_id);
  elsif v_status in ('blocked', 'draft', 'pending_approval') then
    update public.conversations set status = 'needs_attention' where id = v_c.id and status <> 'needs_attention';
  end if;
  perform private.publish_event(
    v_n.organisation_id, 'ai.decision_recorded', 'ai_decision', v_id,
    jsonb_build_object('kind', 'reply', 'status', v_status, 'model_key', p_decision ->> 'model_key', 'conversation_id', v_c.id),
    'ai.decision_recorded:' || v_id::text, 'ai', p_decision ->> 'model_key', 'negotiation', v_job.correlation_id,
    v_job.event_id, null, null, v_n.is_synthetic
  );
  return jsonb_build_object('decision_id', v_id, 'status', v_status);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Staff RPCs: pricing, terms, AI settings
-- -----------------------------------------------------------------------------
create function public.upsert_pricing_version(p_organisation_id uuid, p_version_id uuid, p_config jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'pricing.manage');
  v_id uuid;
begin
  perform private.validate_pricing_config(p_config);
  if p_version_id is null then
    insert into public.pricing_versions (
      organisation_id, version, name, standard_unit_price_cents, minimum_unit_price_cents, max_auto_discount_bps,
      min_contribution_margin_bps, minimum_order_cents, quote_validity_days, payment_terms_days, industry_overrides,
      volume_tiers, packages, gst_registered, gst_rate_bps, notes, created_by
    ) values (
      p_organisation_id,
      coalesce((select max(v.version) + 1 from public.pricing_versions v where v.organisation_id = p_organisation_id), 1),
      coalesce(private.cfg_text(p_config, 'name', 'Name', 120, false), 'Pricing'),
      (p_config ->> 'standard_unit_price_cents')::bigint, (p_config ->> 'minimum_unit_price_cents')::bigint,
      (p_config ->> 'max_auto_discount_bps')::int, (p_config ->> 'min_contribution_margin_bps')::int,
      (p_config ->> 'minimum_order_cents')::bigint, (p_config ->> 'quote_validity_days')::int,
      (p_config ->> 'payment_terms_days')::int, coalesce(p_config -> 'industry_overrides', '{}'::jsonb),
      coalesce(p_config -> 'volume_tiers', '[]'::jsonb), coalesce(p_config -> 'packages', '[]'::jsonb),
      (p_config ->> 'gst_registered')::boolean, (p_config ->> 'gst_rate_bps')::int,
      private.cfg_text(p_config, 'notes', 'Notes', 1000, false), v_user
    ) returning id into v_id;
  else
    update public.pricing_versions set
      name = coalesce(private.cfg_text(p_config, 'name', 'Name', 120, false), name),
      standard_unit_price_cents = (p_config ->> 'standard_unit_price_cents')::bigint,
      minimum_unit_price_cents = (p_config ->> 'minimum_unit_price_cents')::bigint,
      max_auto_discount_bps = (p_config ->> 'max_auto_discount_bps')::int,
      min_contribution_margin_bps = (p_config ->> 'min_contribution_margin_bps')::int,
      minimum_order_cents = (p_config ->> 'minimum_order_cents')::bigint,
      quote_validity_days = (p_config ->> 'quote_validity_days')::int,
      payment_terms_days = (p_config ->> 'payment_terms_days')::int,
      industry_overrides = coalesce(p_config -> 'industry_overrides', '{}'::jsonb),
      volume_tiers = coalesce(p_config -> 'volume_tiers', '[]'::jsonb),
      packages = coalesce(p_config -> 'packages', '[]'::jsonb),
      gst_registered = (p_config ->> 'gst_registered')::boolean, gst_rate_bps = (p_config ->> 'gst_rate_bps')::int,
      notes = private.cfg_text(p_config, 'notes', 'Notes', 1000, false)
    where id = p_version_id and organisation_id = p_organisation_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Pricing version not found.' using errcode = 'P0002';
    end if;
  end if;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'pricing.version_saved', 'pricing_version', v_id::text,
                              null, null, p_config, null, 'pricing');
  perform private.publish_event(p_organisation_id, 'pricing.version_changed', 'pricing_version', v_id,
    jsonb_build_object('change', case when p_version_id is null then 'created' else 'updated' end, 'status', 'draft'),
    'pricing.version_changed:' || v_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'pricing', null, null, null, null, false);
  return v_id;
end;
$$;

create function public.activate_pricing_version(p_version_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_v public.pricing_versions%rowtype;
  v_user uuid;
begin
  select * into v_v from public.pricing_versions v where v.id = p_version_id for update;
  if not found then
    raise exception 'Pricing version not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_v.organisation_id, 'pricing.manage');
  if coalesce(char_length(btrim(p_reason)), 0) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  if v_v.status <> 'draft' then
    raise exception 'Only a draft can be activated.' using errcode = '23514';
  end if;
  update public.pricing_versions set status = 'retired' where organisation_id = v_v.organisation_id and status = 'active';
  update public.pricing_versions set status = 'active', activated_by = v_user, activated_at = now() where id = v_v.id;
  perform private.write_audit(v_v.organisation_id, 'user', v_user::text, 'pricing.version_activated', 'pricing_version',
                              v_v.id::text, left(p_reason, 500), null, jsonb_build_object('version', v_v.version), null, 'pricing');
  perform private.publish_event(v_v.organisation_id, 'pricing.version_changed', 'pricing_version', v_v.id,
    jsonb_build_object('change', 'activated', 'status', 'active'), 'pricing.version_changed:' || v_v.id::text || ':active',
    'user', v_user::text, 'pricing', null, null, null, null, false);
end;
$$;

create function public.save_terms_version(p_organisation_id uuid, p_terms_id uuid, p_title text, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'terms.manage');
  v_id uuid;
begin
  if coalesce(char_length(btrim(p_title)), 0) < 3 or coalesce(char_length(p_body), 0) < 20 then
    raise exception 'Terms need a title and at least 20 characters of text.' using errcode = '22023';
  end if;
  if p_terms_id is null then
    insert into public.terms_versions (organisation_id, version, title, body, content_sha256, created_by)
    values (p_organisation_id,
            coalesce((select max(t.version) + 1 from public.terms_versions t where t.organisation_id = p_organisation_id), 1),
            btrim(p_title), p_body, encode(sha256(convert_to(btrim(p_title) || chr(30) || p_body, 'UTF8')), 'hex'), v_user)
    returning id into v_id;
  else
    update public.terms_versions set title = btrim(p_title), body = p_body,
      content_sha256 = encode(sha256(convert_to(btrim(p_title) || chr(30) || p_body, 'UTF8')), 'hex')
    where id = p_terms_id and organisation_id = p_organisation_id returning id into v_id;
    if v_id is null then
      raise exception 'Terms version not found.' using errcode = 'P0002';
    end if;
  end if;
  perform private.publish_event(p_organisation_id, 'terms.version_changed', 'terms_version', v_id,
    jsonb_build_object('change', case when p_terms_id is null then 'created' else 'updated' end, 'status', 'draft'),
    'terms.version_changed:' || v_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'agreements', null, null, null, null, false);
  return v_id;
end;
$$;

-- Approval needs a legal review reference (spec §43: terms reviewed by qualified professionals).
create function public.set_terms_version_status(p_terms_id uuid, p_action text, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_t public.terms_versions%rowtype;
  v_user uuid;
  v_ref text := nullif(btrim(p_reference), '');
begin
  select * into v_t from public.terms_versions t where t.id = p_terms_id for update;
  if not found then
    raise exception 'Terms version not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_t.organisation_id, 'terms.manage');
  if p_action = 'approve' then
    if v_ref is null or char_length(v_ref) < 5 then
      raise exception 'Reference the legal review of these terms (at least 5 characters).' using errcode = '22023';
    end if;
    if v_t.body ~* 'PLACEHOLDER' then
      raise exception 'Replace the placeholder text before approving.' using errcode = '23514';
    end if;
    update public.terms_versions set status = 'approved', legal_review_reference = v_ref, approved_by = v_user,
      approved_at = now() where id = v_t.id;
  elsif p_action = 'retire' then
    update public.terms_versions set status = 'retired' where id = v_t.id;
  else
    raise exception 'Unknown terms action.' using errcode = '22023';
  end if;
  perform private.write_audit(v_t.organisation_id, 'user', v_user::text, 'terms.' || p_action, 'terms_version', v_t.id::text,
                              v_ref, null, jsonb_build_object('version', v_t.version, 'content_sha256', v_t.content_sha256), null, 'agreements');
  perform private.publish_event(v_t.organisation_id, 'terms.version_changed', 'terms_version', v_t.id,
    jsonb_build_object('change', case when p_action = 'approve' then 'approved' else 'retired' end,
                       'status', case when p_action = 'approve' then 'approved' else 'retired' end),
    'terms.version_changed:' || v_t.id::text || ':' || p_action, 'user', v_user::text, 'agreements', null, null, null, null, false);
end;
$$;

create function public.set_ai_settings(p_organisation_id uuid, p_settings jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'ai.configure');
  v_mode text := p_settings ->> 'autonomy_mode';
  v_before public.ai_settings%rowtype;
begin
  if v_mode not in ('manual', 'supervised', 'controlled')
     or coalesce(p_settings ->> 'effort', 'high') not in ('low', 'medium', 'high', 'xhigh', 'max')
     or coalesce((p_settings ->> 'confidence_threshold')::numeric, 0.8) not between 0.5 and 1
     or exists (select 1 from jsonb_array_elements_text(coalesce(p_settings -> 'unattended_intents', '[]'::jsonb)) x
                where x not in ('answer_question', 'explain_process', 'provide_assessment', 'respond_to_objection',
                                'request_evidence', 'send_quote', 'offer_discount', 'request_agreement', 'request_authorisation')) then
    raise exception 'The AI settings are not valid.' using errcode = '22023';
  end if;
  if coalesce(char_length(btrim(p_settings ->> 'reason')), 0) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  select * into v_before from public.ai_settings s where s.organisation_id = p_organisation_id;
  insert into public.ai_settings (organisation_id, autonomy_mode, unattended_intents, confidence_threshold, effort, changed_by, changed_at)
  values (p_organisation_id, v_mode,
          coalesce((select array_agg(x) from jsonb_array_elements_text(p_settings -> 'unattended_intents') x),
                   array['answer_question', 'explain_process']),
          coalesce((p_settings ->> 'confidence_threshold')::numeric, 0.8), coalesce(p_settings ->> 'effort', 'high'), v_user, now())
  on conflict (organisation_id) do update set autonomy_mode = excluded.autonomy_mode,
    unattended_intents = excluded.unattended_intents, confidence_threshold = excluded.confidence_threshold,
    effort = excluded.effort, changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'ai.settings_changed', 'organisation',
    p_organisation_id::text, p_settings ->> 'reason', to_jsonb(v_before) - 'organisation_id', p_settings, null, 'ai');
  perform private.publish_event(p_organisation_id, 'ai.settings_changed', 'organisation', p_organisation_id,
    jsonb_build_object('change', 'autonomy', 'autonomy_mode', v_mode),
    'ai.settings_changed:' || p_organisation_id::text || ':' || (extract(epoch from clock_timestamp()) * 1000000)::bigint::text,
    'user', v_user::text, 'ai', null, null, null, null, false);
end;
$$;

create function public.save_service_fact(p_organisation_id uuid, p_key text, p_title text, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_permission(p_organisation_id, 'ai.configure');
  v_id uuid;
begin
  update public.service_facts set status = 'retired', retired_at = now()
  where organisation_id = p_organisation_id and key = p_key and status = 'active';
  begin
    insert into public.service_facts (organisation_id, key, title, body, created_by)
    values (p_organisation_id, p_key, btrim(p_title), btrim(p_body), v_user) returning id into v_id;
  exception when check_violation then
    raise exception 'A fact needs a key (lower case, underscores), a title and 5–2000 characters of text.' using errcode = '22023';
  end;
  perform private.write_audit(p_organisation_id, 'user', v_user::text, 'ai.fact_saved', 'service_fact', v_id::text, null, null,
                              jsonb_build_object('key', p_key, 'title', p_title), null, 'ai');
  perform private.publish_event(p_organisation_id, 'ai.settings_changed', 'organisation', p_organisation_id,
    jsonb_build_object('change', 'facts', 'autonomy_mode', coalesce((select s.autonomy_mode from public.ai_settings s where s.organisation_id = p_organisation_id), 'manual')),
    'ai.settings_changed:fact:' || v_id::text, 'user', v_user::text, 'ai', null, null, null, null, false);
  return v_id;
end;
$$;

create function public.retire_service_fact(p_fact_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_f public.service_facts%rowtype;
  v_user uuid;
begin
  select * into v_f from public.service_facts f where f.id = p_fact_id;
  if not found then
    raise exception 'Fact not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_f.organisation_id, 'ai.configure');
  update public.service_facts set status = 'retired', retired_at = now() where id = v_f.id and status = 'active';
  perform private.write_audit(v_f.organisation_id, 'user', v_user::text, 'ai.fact_retired', 'service_fact', v_f.id::text,
                              null, null, null, null, 'ai');
end;
$$;

-- -----------------------------------------------------------------------------
-- 9. Staff RPCs: negotiations and quotes
-- -----------------------------------------------------------------------------
create function public.start_negotiation_for_conversation(p_conversation_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_c public.conversations%rowtype;
  v_user uuid;
  v_o public.opportunities%rowtype;
  v_id uuid;
begin
  select * into v_c from public.conversations c where c.id = p_conversation_id;
  if not found then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_c.organisation_id, 'negotiations.manage');
  select * into v_o from public.opportunities o where o.business_id = v_c.business_id;
  if v_o.id is null or v_o.status <> 'qualified' or v_o.compliance_status <> 'eligible' then
    raise exception 'Only qualified, compliance-eligible leads can be negotiated with.' using errcode = '23514';
  end if;
  v_id := private.start_negotiation(v_c.id, 'user', v_user::text, v_user);
  perform private.write_audit(v_c.organisation_id, 'user', v_user::text, 'negotiation.started', 'negotiation', v_id::text,
                              null, null, jsonb_build_object('conversation_id', v_c.id), null, 'negotiation');
  return v_id;
end;
$$;

create function public.request_ai_draft(p_negotiation_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_user uuid;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  if not found then
    raise exception 'Negotiation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_n.organisation_id, 'negotiations.manage');
  if v_n.status in ('accepted', 'declined') then
    raise exception 'This negotiation is closed.' using errcode = '23514';
  end if;
  return private.request_negotiation_reply(v_n.id, 'staff:' || floor(extract(epoch from now()) / 60)::bigint::text, 'user', v_user::text);
end;
$$;

-- Staff send an AI draft (optionally edited). Edited text is checked again in the Server Action and here.
create function public.approve_ai_decision(p_decision_id uuid, p_text text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_d public.ai_decisions%rowtype;
  v_user uuid;
  v_sent jsonb;
  v_intent text;
  v_option jsonb;
begin
  select * into v_d from public.ai_decisions d where d.id = p_decision_id for update;
  if not found or v_d.kind <> 'reply' then
    raise exception 'AI draft not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_d.organisation_id, 'negotiations.manage');
  if v_d.status not in ('draft', 'pending_approval') then
    raise exception 'Only drafts and proposals awaiting approval can be sent.' using errcode = '23514';
  end if;
  v_intent := v_d.output ->> 'reply_intent';
  if v_d.proposed_option is not null then
    -- Re-check the option against today's prices; a changed price needs a new draft.
    select o into v_option from jsonb_array_elements(private.negotiation_ladder(v_d.negotiation_id)) o
    where o ->> 'id' = v_d.proposed_option ->> 'id' and (o ->> 'total_cents') = (v_d.proposed_option ->> 'total_cents');
    if v_option is null then
      raise exception 'Prices changed since this draft. Request a new draft.' using errcode = '23514';
    end if;
  end if;
  v_sent := private.send_negotiation_reply(v_d.negotiation_id, coalesce(nullif(btrim(p_text), ''), v_d.output ->> 'recommended_response'),
    case when v_intent in ('send_quote', 'offer_discount') then v_option end, 'ai', v_user, v_d.id, null, null);
  update public.ai_decisions set status = 'sent', decided_by = v_user, decided_at = now(),
    decision_note = case when nullif(btrim(p_text), '') is not null and btrim(p_text) <> v_d.output ->> 'recommended_response'
                         then 'Edited by staff before sending.' end,
    message_id = (v_sent ->> 'message_id')::uuid, quotation_id = (v_sent ->> 'quotation_id')::uuid
  where id = v_d.id;
  perform private.write_audit(v_d.organisation_id, 'user', v_user::text, 'ai.decision_approved', 'ai_decision', v_d.id::text,
                              null, null, v_sent, null, 'negotiation');
  return v_sent;
end;
$$;

create function public.reject_ai_decision(p_decision_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_d public.ai_decisions%rowtype;
  v_user uuid;
begin
  select * into v_d from public.ai_decisions d where d.id = p_decision_id for update;
  if not found or v_d.kind <> 'reply' then
    raise exception 'AI draft not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_d.organisation_id, 'negotiations.manage');
  if v_d.status not in ('draft', 'pending_approval', 'escalated', 'blocked') then
    raise exception 'This decision is already final.' using errcode = '23514';
  end if;
  if coalesce(char_length(btrim(p_reason)), 0) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  update public.ai_decisions set status = 'rejected', decided_by = v_user, decided_at = now(), decision_note = left(btrim(p_reason), 1000)
  where id = v_d.id;
  perform private.write_audit(v_d.organisation_id, 'user', v_user::text, 'ai.decision_rejected', 'ai_decision', v_d.id::text,
                              p_reason, null, null, null, 'negotiation');
end;
$$;

-- A staff quote from the ladder, or a special price (pricing.approve_special) with a reason.
create function public.create_staff_quote(p_negotiation_id uuid, p_option_id text, p_special jsonb, p_message text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_user uuid;
  v_option jsonb;
  v_v public.pricing_versions%rowtype;
  v_b public.businesses%rowtype;
  v_reason text;
  v_sent jsonb;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  if not found then
    raise exception 'Negotiation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_n.organisation_id, 'negotiations.manage');
  if v_n.status in ('accepted', 'declined') then
    raise exception 'This negotiation is closed.' using errcode = '23514';
  end if;
  if p_special is null then
    select o into v_option from jsonb_array_elements(private.negotiation_ladder(v_n.id)) o where o ->> 'id' = p_option_id;
    if v_option is null then
      raise exception 'Choose one of the current price options.' using errcode = '22023';
    end if;
  else
    perform private.require_permission(v_n.organisation_id, 'pricing.approve_special');
    v_reason := nullif(btrim(p_special ->> 'reason'), '');
    if v_reason is null or char_length(v_reason) < 10 then
      raise exception 'Explain the special price in at least 10 characters.' using errcode = '22023';
    end if;
    v_v := private.active_pricing_version(v_n.organisation_id);
    select * into v_b from public.businesses b where b.id = v_n.business_id;
    if (p_special ->> 'quantity')::int not between 1 and 1000 or (p_special ->> 'unit_price_cents')::bigint < 0 then
      raise exception 'Enter a quantity (1–1000) and a unit price.' using errcode = '22023';
    end if;
    v_option := private.price_option(v_v, (p_special ->> 'quantity')::int, v_b.industry_key, 0);
    v_option := v_option || jsonb_build_object(
      'id', 'special', 'unit_price_cents', (p_special ->> 'unit_price_cents')::bigint,
      'discount_bps', greatest(0, least(10000, ((v_option ->> 'base_unit_price_cents')::bigint - (p_special ->> 'unit_price_cents')::bigint) * 10000
                                         / greatest(1, (v_option ->> 'base_unit_price_cents')::bigint)))::int,
      'subtotal_cents', (p_special ->> 'unit_price_cents')::bigint * (p_special ->> 'quantity')::int);
    v_option := v_option || jsonb_build_object(
      'gst_cents', case when v_v.gst_registered then private.bps_of((v_option ->> 'subtotal_cents')::bigint, v_v.gst_rate_bps) else 0 end);
    v_option := v_option || jsonb_build_object('total_cents', (v_option ->> 'subtotal_cents')::bigint + (v_option ->> 'gst_cents')::bigint);
  end if;
  v_sent := private.send_negotiation_reply(v_n.id, coalesce(nullif(btrim(p_message), ''), 'Thank you. Here is our quotation.'),
    v_option, 'staff', v_user, null, v_reason, case when v_reason is not null then v_user end);
  update public.conversations set automation_paused = true, paused_by = coalesce(paused_by, v_user), paused_at = coalesce(paused_at, now()),
    pause_reason = coalesce(pause_reason, 'A person replied.')
  where id = v_n.conversation_id;
  perform private.write_audit(v_n.organisation_id, 'user', v_user::text, 'quote.created', 'negotiation', v_n.id::text,
                              v_reason, null, v_sent || jsonb_build_object('option', v_option), null, 'negotiation');
  return v_sent;
end;
$$;

create function public.update_negotiation(p_negotiation_id uuid, p_action text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
  v_user uuid;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  if not found then
    raise exception 'Negotiation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_n.organisation_id, 'negotiations.manage');
  if coalesce(char_length(btrim(p_reason)), 0) < 5 then
    raise exception 'Give a reason of at least 5 characters.' using errcode = '22023';
  end if;
  if p_action = 'resolve' and v_n.status = 'escalated' then
    perform private.set_negotiation_status(v_n.id, 'active', p_reason, 'user', v_user::text);
  elsif p_action = 'decline' and v_n.status not in ('accepted', 'declined') then
    perform private.set_negotiation_status(v_n.id, 'declined', p_reason, 'user', v_user::text);
  elsif p_action = 'reopen' and v_n.status = 'expired' then
    perform private.set_negotiation_status(v_n.id, 'active', p_reason, 'user', v_user::text);
  else
    raise exception 'That action is not available for a % negotiation.', v_n.status using errcode = '23514';
  end if;
  perform private.write_audit(v_n.organisation_id, 'user', v_user::text, 'negotiation.' || p_action, 'negotiation', v_n.id::text,
                              p_reason, jsonb_build_object('status', v_n.status), null, null, 'negotiation');
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Agreements: prepare, send, accept through the secure link, verify authority
-- -----------------------------------------------------------------------------
create function public.create_agreement(p_quotation_id uuid, p_contact_id uuid, p_details jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_q public.quotations%rowtype;
  v_user uuid;
  v_t public.terms_versions%rowtype;
  v_c public.business_contacts%rowtype;
  v_b public.businesses%rowtype;
  v_le public.legal_entities%rowtype;
  v_v public.pricing_versions%rowtype;
  v_content jsonb;
  v_id uuid;
  v_case jsonb;
begin
  select * into v_q from public.quotations q where q.id = p_quotation_id;
  if not found then
    raise exception 'Quotation not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_q.organisation_id, 'agreements.manage');
  if v_q.status <> 'sent' or v_q.valid_until < now() then
    raise exception 'Agreements are made from a current quote that has not expired.' using errcode = '23514';
  end if;
  select * into v_t from public.terms_versions t where t.organisation_id = v_q.organisation_id and t.status = 'approved'
  order by t.version desc limit 1;
  if v_t.id is null then
    raise exception 'Approve a terms version (after legal review) before sending agreements.' using errcode = '23514';
  end if;
  select * into v_c from public.business_contacts c where c.id = p_contact_id and c.business_id = v_q.business_id and c.kind = 'email';
  if v_c.id is null then
    raise exception 'Choose an email contact of this business.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_q.case_references) = 0 then
    raise exception 'The quote covers no human-confirmed reviews.' using errcode = '23514';
  end if;
  select * into v_b from public.businesses b where b.id = v_q.business_id;
  select * into v_le from public.legal_entities l where l.id = v_b.legal_entity_id;
  select * into v_v from public.pricing_versions v where v.id = v_q.pricing_version_id;
  v_content := jsonb_build_object(
    'customer', jsonb_build_object('business_name', v_b.display_name, 'legal_name', v_le.legal_name, 'abn', v_le.abn,
                                   'address', concat_ws(', ', v_b.street, v_b.suburb, v_b.state, v_b.postcode)),
    'representative', jsonb_build_object('name', v_c.display_name, 'email', v_c.value, 'role', v_c.role_title),
    'locations', coalesce(p_details -> 'locations', jsonb_build_array(concat_ws(', ', v_b.street, v_b.suburb, v_b.state, v_b.postcode))),
    'reviews', v_q.case_references,
    'scope', coalesce(nullif(btrim(p_details ->> 'scope'), ''),
      'Assessment and reporting, through Google''s official channels, of the listed reviews we assessed as potential policy violations.'),
    'unit_price_cents', v_q.unit_price_cents, 'quantity', v_q.quantity, 'estimated_subtotal_cents', v_q.subtotal_cents,
    'gst_rate_bps', v_q.gst_rate_bps, 'estimated_gst_cents', v_q.gst_cents, 'estimated_total_cents', v_q.total_cents,
    'billing_conditions', 'You are charged the unit price only for each listed review whose removal is verified. Reviews that are not removed cost nothing. No removal is guaranteed.',
    'success_criteria', 'A listed review counts as removed only when our monitoring finds it absent at two checks at least 7 days apart and a person confirms it. A missing review is never assumed removed.',
    'payment_terms_days', v_v.payment_terms_days,
    'payment_deadline', 'Within ' || v_v.payment_terms_days || ' days of the invoice for verified removals.',
    'terms', jsonb_build_object('version_id', v_t.id, 'version', v_t.version, 'title', v_t.title, 'content_sha256', v_t.content_sha256),
    'quotation', jsonb_build_object('id', v_q.id, 'number', v_q.quote_number, 'pricing_version_id', v_q.pricing_version_id)
  );
  insert into public.agreements (organisation_id, agreement_number, negotiation_id, quotation_id, business_id, contact_id,
                                 terms_version_id, content, content_sha256, created_by, is_synthetic)
  values (v_q.organisation_id,
          coalesce((select max(a.agreement_number) + 1 from public.agreements a where a.organisation_id = v_q.organisation_id), 1),
          v_q.negotiation_id, v_q.id, v_q.business_id, v_c.id, v_t.id, v_content,
          encode(sha256(convert_to(v_content::text, 'UTF8')), 'hex'), v_user, v_q.is_synthetic)
  returning id into v_id;
  for v_case in select e from jsonb_array_elements(v_q.case_references) e loop
    insert into public.agreement_items (organisation_id, agreement_id, assessment_id, review_id, provider_review_id, description, unit_price_cents)
    values (v_q.organisation_id, v_id, (v_case ->> 'assessment_id')::uuid, (v_case ->> 'review_id')::uuid, v_case ->> 'provider_review_id',
            left('Review of ' || coalesce(v_case ->> 'rating', '?') || ' star(s), ' || replace(coalesce(v_case ->> 'classification', 'potential violation'), '_', ' '), 500),
            v_q.unit_price_cents);
  end loop;
  perform private.write_audit(v_q.organisation_id, 'user', v_user::text, 'agreement.created', 'agreement', v_id::text, null, null,
                              jsonb_build_object('quotation_id', v_q.id, 'terms_version_id', v_t.id), null, 'agreements');
  return v_id;
end;
$$;

-- Generates the single-use acceptance link (only its hash is stored) and emails it. Returns the token once.
create function public.send_agreement(p_agreement_id uuid, p_base_url text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_user uuid;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_n public.negotiations%rowtype;
  v_sent jsonb;
  v_expires timestamptz;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  if not found then
    raise exception 'Agreement not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_a.organisation_id, 'agreements.manage');
  if v_a.status <> 'draft' then
    raise exception 'Only a draft agreement can be sent.' using errcode = '23514';
  end if;
  if coalesce(p_base_url, '') !~ '^https?://[^/\s]+$' then
    raise exception 'The app''s public address (APP_BASE_URL) is not configured.' using errcode = '23514';
  end if;
  v_expires := least(now() + interval '14 days', (select q.valid_until from public.quotations q where q.id = v_a.quotation_id));
  update public.agreements set status = 'sent', token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
    token_expires_at = v_expires where id = v_a.id;
  select * into v_n from public.negotiations n where n.id = v_a.negotiation_id;
  v_sent := private.send_negotiation_reply(v_n.id,
    'Please review the agreement and, if you are authorised to act for the business, accept it here:' || E'\n'
    || p_base_url || '/agree/' || v_token || E'\n\n'
    || 'The link is for you only and expires on ' || to_char(v_expires at time zone 'Australia/Sydney', 'FMDD Month YYYY') || '. '
    || 'A reply to this email is not an acceptance.', null, 'system', v_user, null, null, null);
  update public.agreements set sent_message_id = (v_sent ->> 'message_id')::uuid where id = v_a.id;
  perform private.write_audit(v_a.organisation_id, 'user', v_user::text, 'agreement.sent', 'agreement', v_a.id::text, null, null,
                              jsonb_build_object('expires_at', v_expires), null, 'agreements');
  perform private.publish_event(v_a.organisation_id, 'agreement.sent', 'agreement', v_a.id,
    jsonb_build_object('business_id', v_a.business_id, 'negotiation_id', v_a.negotiation_id),
    'agreement.sent:' || v_a.id::text, 'user', v_user::text, 'agreements', null, null, null, null, v_a.is_synthetic);
  return v_token;
end;
$$;

-- Public page (service role): what the customer sees for a token.
create function public.get_agreement_by_token(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_t public.terms_versions%rowtype;
begin
  if coalesce(char_length(p_token), 0) not between 32 and 128 then
    return null;
  end if;
  select * into v_a from public.agreements a where a.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then
    return null;
  end if;
  select * into v_t from public.terms_versions t where t.id = v_a.terms_version_id;
  return jsonb_build_object('status', v_a.status, 'expired', v_a.token_expires_at < now(), 'number', v_a.agreement_number,
    'content', v_a.content, 'terms', jsonb_build_object('title', v_t.title, 'body', v_t.body, 'version', v_t.version),
    'accepted_at', v_a.accepted_at, 'is_synthetic', v_a.is_synthetic);
end;
$$;

-- Explicit acceptance through the secure link. Authority is verified automatically only when the
-- representative's email domain matches the business's website; otherwise a person verifies it.
create function public.accept_agreement(
  p_token text, p_name text, p_confirms_authority boolean, p_authorises_action boolean, p_ip text, p_user_agent text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_b public.businesses%rowtype;
  v_snapshot jsonb;
  v_auto boolean;
begin
  select * into v_a from public.agreements a where a.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') for update;
  if not found then
    raise exception 'This link is not valid.' using errcode = 'P0002';
  end if;
  if v_a.status <> 'sent' or v_a.token_expires_at < now() then
    raise exception 'This agreement can no longer be accepted.' using errcode = '23514';
  end if;
  if coalesce(char_length(btrim(p_name)), 0) < 2 or not coalesce(p_confirms_authority, false) or not coalesce(p_authorises_action, false) then
    raise exception 'Type your full name and confirm both statements to accept.' using errcode = '22023';
  end if;
  select * into v_b from public.businesses b where b.id = v_a.business_id;
  v_auto := v_b.website_domain is not null
    and private.email_domain(v_a.content #>> '{representative,email}') in (v_b.website_domain, 'www.' || v_b.website_domain);
  v_snapshot := v_a.content || jsonb_build_object('acceptance', jsonb_build_object(
    'name', btrim(p_name), 'confirms_authority', true, 'authorises_action', true, 'accepted_at', now(),
    'ip', left(p_ip, 100), 'user_agent', left(p_user_agent, 500), 'content_sha256', v_a.content_sha256));
  update public.agreements set
    status = 'accepted', accepted_at = now(), accepted_name = left(btrim(p_name), 200), accepted_ip = left(p_ip, 100),
    accepted_user_agent = left(p_user_agent, 500), accepted_snapshot = v_snapshot,
    accepted_snapshot_sha256 = encode(sha256(convert_to(v_snapshot::text, 'UTF8')), 'hex'), token_hash = null,
    authority_status = case when v_auto then 'verified' else 'pending' end,
    authority_note = case when v_auto then 'The representative''s email domain matches the business website.' else null end,
    authority_verified_at = case when v_auto then now() end
  where id = v_a.id;
  update public.quotations set status = 'accepted' where id = v_a.quotation_id and status = 'sent';
  perform private.set_negotiation_status(v_a.negotiation_id, 'accepted', 'Agreement ' || v_a.agreement_number || ' accepted.', 'webhook', 'agreement_link');
  perform private.publish_event(v_a.organisation_id, 'agreement.confirmed', 'agreement', v_a.id,
    jsonb_build_object('business_id', v_a.business_id, 'authority_status', case when v_auto then 'verified' else 'pending' end),
    'agreement.confirmed:' || v_a.id::text, 'webhook', 'agreement_link', 'agreements', null, null, null, null, v_a.is_synthetic);
  if v_auto then
    perform private.activate_agreement(v_a.id, null);
  else
    perform private.raise_exception_record(v_a.organisation_id, 'agreement.authority_unverified', 'warning',
      'Verify authority to act for ' || v_b.display_name,
      'The agreement was accepted, but the representative''s email does not match the business website. Verify before any work starts.',
      jsonb_build_object('agreement_id', v_a.id), 'agreement', v_a.id, 'authority:' || v_a.id::text, null);
  end if;
  return jsonb_build_object('ok', true, 'authority_status', case when v_auto then 'verified' else 'pending' end);
end;
$$;

create function private.activate_agreement(p_agreement_id uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_client uuid;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  update public.agreements set status = 'active' where id = v_a.id and status = 'accepted';
  perform private.publish_event(v_a.organisation_id, 'authorisation.verified', 'agreement', v_a.id,
    jsonb_build_object('business_id', v_a.business_id, 'decision', 'verified', 'automatic', p_actor is null),
    'authorisation.verified:' || v_a.id::text, case when p_actor is null then 'system' else 'user' end, p_actor::text,
    'agreements', null, null, null, null, v_a.is_synthetic);
  insert into public.clients (organisation_id, business_id, first_agreement_id, is_synthetic)
  values (v_a.organisation_id, v_a.business_id, v_a.id, v_a.is_synthetic)
  on conflict (business_id) do nothing returning id into v_client;
  if v_client is not null then
    perform private.publish_event(v_a.organisation_id, 'client.created', 'client', v_client,
      jsonb_build_object('business_id', v_a.business_id, 'agreement_id', v_a.id), 'client.created:' || v_client::text,
      'system', null, 'agreements', null, null, null, null, v_a.is_synthetic);
  end if;
end;
$$;

create function public.verify_agreement_authority(p_agreement_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_user uuid;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  if not found then
    raise exception 'Agreement not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_a.organisation_id, 'agreements.verify');
  if v_a.status <> 'accepted' or v_a.authority_status <> 'pending' then
    raise exception 'Only accepted agreements awaiting verification can be verified.' using errcode = '23514';
  end if;
  if coalesce(char_length(btrim(p_note)), 0) < 10 or p_decision not in ('verified', 'rejected') then
    raise exception 'Choose verified or rejected and describe the check in at least 10 characters.' using errcode = '22023';
  end if;
  update public.agreements set authority_status = p_decision, authority_note = left(btrim(p_note), 1000),
    authority_verified_by = v_user, authority_verified_at = now(),
    status = case when p_decision = 'rejected' then 'terminated' else status end,
    status_reason = case when p_decision = 'rejected' then 'Authority to act was not verified.' else status_reason end
  where id = v_a.id;
  perform private.write_audit(v_a.organisation_id, 'user', v_user::text, 'agreement.authority_' || p_decision, 'agreement',
                              v_a.id::text, p_note, null, null, null, 'agreements');
  if p_decision = 'verified' then
    perform private.activate_agreement(v_a.id, v_user);
  else
    perform private.publish_event(v_a.organisation_id, 'authorisation.verified', 'agreement', v_a.id,
      jsonb_build_object('business_id', v_a.business_id, 'decision', 'rejected', 'automatic', false),
      'authorisation.verified:' || v_a.id::text, 'user', v_user::text, 'agreements', null, null, null, null, v_a.is_synthetic);
  end if;
end;
$$;

create function public.terminate_agreement(p_agreement_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
  v_user uuid;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id for update;
  if not found then
    raise exception 'Agreement not found.' using errcode = 'P0002';
  end if;
  v_user := private.require_permission(v_a.organisation_id, 'agreements.manage');
  if coalesce(char_length(btrim(p_reason)), 0) < 10 then
    raise exception 'Give a reason of at least 10 characters.' using errcode = '22023';
  end if;
  if v_a.status not in ('draft', 'sent', 'accepted', 'active') then
    raise exception 'This agreement is already closed.' using errcode = '23514';
  end if;
  update public.agreements set status = 'terminated', status_reason = left(btrim(p_reason), 1000), token_hash = null where id = v_a.id;
  perform private.write_audit(v_a.organisation_id, 'user', v_user::text, 'agreement.terminated', 'agreement', v_a.id::text,
                              p_reason, jsonb_build_object('status', v_a.status), null, null, 'agreements');
end;
$$;

-- -----------------------------------------------------------------------------
-- 11. Read RPCs
-- -----------------------------------------------------------------------------
create function public.get_negotiation(p_negotiation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_n public.negotiations%rowtype;
begin
  select * into v_n from public.negotiations n where n.id = p_negotiation_id;
  if not found then
    raise exception 'Negotiation not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_n.organisation_id, 'negotiations.read');
  return jsonb_build_object(
    'negotiation', to_jsonb(v_n) - 'organisation_id',
    'business', private.business_summary(v_n.business_id),
    'conversation', (select jsonb_build_object('id', c.id, 'contact_address', c.contact_address, 'contact_id', c.contact_id,
                       'automation_paused', c.automation_paused, 'status', c.status)
                     from public.conversations c where c.id = v_n.conversation_id),
    'cases', private.confirmed_cases(v_n.business_id),
    'ladder', private.negotiation_ladder(v_n.id),
    'quotes', (select coalesce(jsonb_agg(to_jsonb(q) - 'organisation_id' order by q.created_at desc), '[]'::jsonb)
               from public.quotations q where q.negotiation_id = v_n.id),
    'decisions', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'status', d.status,
                    'model_key', d.model_key, 'model_name', d.model_name, 'output', d.output, 'validation', d.validation,
                    'proposed_option', d.proposed_option, 'decided_by', d.decided_by, 'decided_at', d.decided_at,
                    'decision_note', d.decision_note, 'created_at', d.created_at, 'message_id', d.message_id)
                    order by d.created_at desc), '[]'::jsonb)
                  from public.ai_decisions d where d.negotiation_id = v_n.id),
    'agreements', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'number', a.agreement_number, 'status', a.status,
                     'authority_status', a.authority_status, 'quotation_id', a.quotation_id, 'created_at', a.created_at,
                     'accepted_at', a.accepted_at) order by a.created_at desc), '[]'::jsonb)
                   from public.agreements a where a.negotiation_id = v_n.id),
    'contacts', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'value', c.value, 'display_name', c.display_name)), '[]'::jsonb)
                 from public.business_contacts c where c.business_id = v_n.business_id and c.kind = 'email' and c.status = 'active')
  );
end;
$$;

create function public.list_negotiations(p_organisation_id uuid, p_view text default 'open', p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_permission(p_organisation_id, 'negotiations.read');
  if p_view not in ('open', 'escalated', 'closed', 'all') then
    raise exception 'Unknown negotiation filter.' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(r order by r ->> 'updated_at' desc), '[]'::jsonb) from (
    select jsonb_build_object('id', n.id, 'status', n.status, 'escalation_reason', n.escalation_reason,
      'business', private.business_summary(n.business_id), 'conversation_id', n.conversation_id,
      'pending_drafts', (select count(*) from public.ai_decisions d where d.negotiation_id = n.id and d.status in ('draft', 'pending_approval')),
      'latest_quote_total_cents', (select q.total_cents from public.quotations q where q.negotiation_id = n.id order by q.created_at desc limit 1),
      'is_synthetic', n.is_synthetic, 'created_at', n.created_at, 'updated_at', n.updated_at) as r
    from public.negotiations n
    where n.organisation_id = p_organisation_id
      and (p_view = 'all' or (p_view = 'open' and n.status not in ('accepted', 'declined'))
           or (p_view = 'escalated' and n.status = 'escalated') or (p_view = 'closed' and n.status in ('accepted', 'declined')))
    order by n.updated_at desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) x);
end;
$$;

create function public.list_ai_decisions(p_organisation_id uuid, p_view text default 'needs_action', p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_permission(p_organisation_id, 'negotiations.read');
  if p_view not in ('needs_action', 'all') then
    raise exception 'Unknown AI decision filter.' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(r order by r ->> 'created_at' desc), '[]'::jsonb) from (
    select jsonb_build_object('id', d.id, 'kind', d.kind, 'status', d.status, 'model_key', d.model_key,
      'intent', coalesce(d.output ->> 'reply_intent', d.output ->> 'category'), 'confidence', d.output -> 'confidence',
      'escalation_reason', d.output ->> 'escalation_reason', 'failures', d.validation -> 'failures',
      'negotiation_id', d.negotiation_id, 'conversation_id', d.conversation_id,
      'business', (select private.business_summary(c.business_id) from public.conversations c where c.id = d.conversation_id),
      'is_synthetic', d.is_synthetic, 'created_at', d.created_at) as r
    from public.ai_decisions d
    where d.organisation_id = p_organisation_id
      and (p_view = 'all' or d.status in ('draft', 'pending_approval', 'escalated', 'blocked'))
    order by d.created_at desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) x);
end;
$$;

create function public.get_agreement(p_agreement_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_a public.agreements%rowtype;
begin
  select * into v_a from public.agreements a where a.id = p_agreement_id;
  if not found then
    raise exception 'Agreement not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_a.organisation_id, 'agreements.read');
  return jsonb_build_object(
    'agreement', to_jsonb(v_a) - 'organisation_id' - 'token_hash',
    'business', private.business_summary(v_a.business_id),
    'items', (select coalesce(jsonb_agg(to_jsonb(i) - 'organisation_id'), '[]'::jsonb) from public.agreement_items i where i.agreement_id = v_a.id),
    'terms', (select jsonb_build_object('id', t.id, 'version', t.version, 'title', t.title, 'status', t.status,
                                        'legal_review_reference', t.legal_review_reference)
              from public.terms_versions t where t.id = v_a.terms_version_id)
  );
end;
$$;

create function public.get_sales_pipeline(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_permission(p_organisation_id, 'negotiations.read');
  return jsonb_build_object(
    'qualified_leads', (select count(*) from public.opportunities o where o.organisation_id = p_organisation_id and o.status = 'qualified'),
    'in_sequence', (select count(*) from public.campaign_enrolments e where e.organisation_id = p_organisation_id and e.status = 'active'),
    'negotiations', (select coalesce(jsonb_object_agg(s, c), '{}'::jsonb) from (
                      select n.status as s, count(*) as c from public.negotiations n where n.organisation_id = p_organisation_id group by n.status) x),
    'agreements', (select coalesce(jsonb_object_agg(s, c), '{}'::jsonb) from (
                     select a.status as s, count(*) as c from public.agreements a where a.organisation_id = p_organisation_id group by a.status) x),
    'clients', (select count(*) from public.clients c where c.organisation_id = p_organisation_id and c.status = 'active'),
    'open_quote_value_cents', (select coalesce(sum(q.total_cents), 0) from public.quotations q
                               where q.organisation_id = p_organisation_id and q.status = 'sent')
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 12. RLS and grants
-- -----------------------------------------------------------------------------
alter table public.pricing_versions enable row level security;
alter table public.terms_versions enable row level security;
alter table public.ai_settings enable row level security;
alter table public.service_facts enable row level security;
alter table public.negotiations enable row level security;
alter table public.ai_decisions enable row level security;
alter table public.quotations enable row level security;
alter table public.agreements enable row level security;
alter table public.agreement_items enable row level security;
alter table public.clients enable row level security;

create policy pricing_versions_read on public.pricing_versions for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('pricing.read')));
create policy terms_versions_read on public.terms_versions for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('agreements.read')));
create policy ai_settings_read on public.ai_settings for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('negotiations.read')));
create policy service_facts_read on public.service_facts for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('negotiations.read')));
create policy negotiations_read on public.negotiations for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('negotiations.read')));
create policy ai_decisions_read on public.ai_decisions for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('negotiations.read')));
create policy quotations_read on public.quotations for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('pricing.read')));
create policy agreements_read on public.agreements for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('agreements.read')));
create policy agreement_items_read on public.agreement_items for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('agreements.read')));
create policy clients_read on public.clients for select to authenticated
  using (organisation_id in (select private.permitted_org_ids('agreements.read')));

grant select on public.pricing_versions, public.terms_versions, public.ai_settings, public.service_facts, public.negotiations,
  public.ai_decisions, public.quotations, public.agreement_items, public.clients to authenticated;
-- The acceptance token hash is never readable by signed-in users.
grant select (id, organisation_id, agreement_number, negotiation_id, quotation_id, business_id, contact_id, terms_version_id,
              status, content, content_sha256, token_expires_at, accepted_at, accepted_name, accepted_ip, accepted_user_agent,
              accepted_snapshot, accepted_snapshot_sha256, authority_status, authority_note, authority_verified_by,
              authority_verified_at, status_reason, sent_message_id, created_by, is_synthetic, state_entered_at, created_at,
              updated_at)
  on public.agreements to authenticated;
grant all on public.pricing_versions, public.terms_versions, public.ai_settings, public.service_facts, public.negotiations,
  public.ai_decisions, public.quotations, public.agreements, public.agreement_items, public.clients to service_role;

revoke execute on function
  public.ai_classify_begin(uuid, uuid, uuid), public.ai_classify_record(uuid, uuid, uuid, jsonb),
  public.negotiation_respond_begin(uuid, uuid, uuid), public.negotiation_respond_record(uuid, uuid, uuid, jsonb),
  public.upsert_pricing_version(uuid, uuid, jsonb), public.activate_pricing_version(uuid, text),
  public.save_terms_version(uuid, uuid, text, text), public.set_terms_version_status(uuid, text, text),
  public.set_ai_settings(uuid, jsonb), public.save_service_fact(uuid, text, text, text), public.retire_service_fact(uuid),
  public.start_negotiation_for_conversation(uuid), public.request_ai_draft(uuid), public.approve_ai_decision(uuid, text),
  public.reject_ai_decision(uuid, text), public.create_staff_quote(uuid, text, jsonb, text), public.update_negotiation(uuid, text, text),
  public.create_agreement(uuid, uuid, jsonb), public.send_agreement(uuid, text), public.get_agreement_by_token(text),
  public.accept_agreement(text, text, boolean, boolean, text, text), public.verify_agreement_authority(uuid, text, text),
  public.terminate_agreement(uuid, text), public.get_negotiation(uuid), public.list_negotiations(uuid, text, int),
  public.list_ai_decisions(uuid, text, int), public.get_agreement(uuid), public.get_sales_pipeline(uuid)
from public, anon;

grant execute on function
  public.upsert_pricing_version(uuid, uuid, jsonb), public.activate_pricing_version(uuid, text),
  public.save_terms_version(uuid, uuid, text, text), public.set_terms_version_status(uuid, text, text),
  public.set_ai_settings(uuid, jsonb), public.save_service_fact(uuid, text, text, text), public.retire_service_fact(uuid),
  public.start_negotiation_for_conversation(uuid), public.request_ai_draft(uuid), public.approve_ai_decision(uuid, text),
  public.reject_ai_decision(uuid, text), public.create_staff_quote(uuid, text, jsonb, text), public.update_negotiation(uuid, text, text),
  public.create_agreement(uuid, uuid, jsonb), public.send_agreement(uuid, text), public.verify_agreement_authority(uuid, text, text),
  public.terminate_agreement(uuid, text), public.get_negotiation(uuid), public.list_negotiations(uuid, text, int),
  public.list_ai_decisions(uuid, text, int), public.get_agreement(uuid), public.get_sales_pipeline(uuid)
to authenticated;

grant execute on function
  public.ai_classify_begin(uuid, uuid, uuid), public.ai_classify_record(uuid, uuid, uuid, jsonb),
  public.negotiation_respond_begin(uuid, uuid, uuid), public.negotiation_respond_record(uuid, uuid, uuid, jsonb),
  public.get_agreement_by_token(text), public.accept_agreement(text, text, boolean, boolean, text, text)
to service_role;
