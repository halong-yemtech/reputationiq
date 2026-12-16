-- =============================================================================
-- Email preview (owner request, 2026-12-15).
--
-- Staff can see an email exactly as the recipient would receive it: a template
-- version rendered with a real business's values, and any queued or sent
-- message rendered as the pre-send gate would render it. Read-only: nothing
-- here changes a record, sends email or creates an unsubscribe token.
--
-- 1. private.template_variables_for: the template values for a business,
--    contact, sending identity and invoice. private.email_render_variables
--    (the send path) now calls it, so a preview and a send resolve the same
--    values from the same sources (EMAIL_ENGINE.md §2.2).
-- 2. public.get_email_preview_context: a business's values for a template
--    preview, the contact a campaign would email and why it is or is not
--    eligible, and the sending identity used.
-- 3. public.get_email_message_preview: what email_send_begin hands to the
--    composer for one message, without its side effects.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. One source for template values
-- -----------------------------------------------------------------------------

create or replace function private.template_variables_for(
  p_business_id uuid,
  p_contact_id uuid,
  p_identity_id uuid,
  p_invoice_id uuid
)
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
    'business_category', (select ind.name from public.industries ind where ind.key = b.industry_key),
    'eligible_review_count', (select nullif(x.confirmed_count, 0)::text from public.business_review_indicators x
                              where x.business_id = b.id),
    'verified_review_reference', null, 'review_assessment', null,
    'quoted_price', null,
    'agreed_price', (select private.format_aud(l.unit_price_cents) from public.invoice_lines l
                     where l.invoice_id = i.id order by l.created_at limit 1),
    'successful_review_count', (select count(*)::text from public.invoice_lines l where l.invoice_id = i.id),
    'invoice_number', i.number_label,
    'invoice_amount', case when i.id is null then null else private.format_aud(i.total_cents - i.paid_cents) end,
    'payment_due_date', to_char(i.due_date, 'FMDD FMMonth YYYY'),
    'bank_name', i.bank_details ->> 'bank_name',
    'account_name', i.bank_details ->> 'account_name',
    'bsb', case when i.bank_details ? 'bsb'
                then left(i.bank_details ->> 'bsb', 3) || '-' || right(i.bank_details ->> 'bsb', 3) end,
    'account_number', i.bank_details ->> 'account_number',
    'payment_reference', i.payment_reference,
    'company_name', si.company_name,
    'sender_name', si.from_name
  )
  from (select 1) as one
  left join public.businesses b on b.id = p_business_id
  left join public.business_contacts c on c.id = p_contact_id
  left join public.invoices i on i.id = p_invoice_id
  left join public.sending_identities si on si.id = p_identity_id;
$$;

-- Same result as before for every message: the values now come from the shared
-- function. A message without its sending identity still resolves to null.
create or replace function private.email_render_variables(p_message_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.template_variables_for(m.business_id, m.contact_id, m.sending_identity_id, m.invoice_id)
  from public.email_messages m
  join public.sending_identities si on si.id = m.sending_identity_id
  where m.id = p_message_id;
$$;

-- -----------------------------------------------------------------------------
-- 2. Template preview with a business's values
-- -----------------------------------------------------------------------------

create or replace function public.get_email_preview_context(
  p_organisation_id uuid,
  p_business_id uuid,
  p_identity_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_b public.businesses%rowtype;
  v_si public.sending_identities%rowtype;
  v_c public.business_contacts%rowtype;
  v_eligibility jsonb;
begin
  perform private.require_permission(p_organisation_id, 'templates.read');
  perform private.require_permission(p_organisation_id, 'businesses.read');
  perform private.require_permission(p_organisation_id, 'contacts.read');

  select * into v_b from public.businesses b where b.id = p_business_id and b.organisation_id = p_organisation_id;
  if not found then
    raise exception 'Business not found.' using errcode = 'P0002';
  end if;

  if p_identity_id is not null then
    select * into v_si from public.sending_identities s where s.id = p_identity_id and s.organisation_id = p_organisation_id;
    if not found then
      raise exception 'Sending identity not found.' using errcode = 'P0002';
    end if;
  else
    -- An approved identity if there is one, as a campaign would need.
    select * into v_si from public.sending_identities s
    where s.organisation_id = p_organisation_id and s.status <> 'retired'
    order by (s.status = 'approved') desc, s.created_at, s.id
    limit 1;
  end if;

  -- The address a campaign would email: the first eligible one, as in campaign
  -- enrolment. Without one, the first address, with the reasons it is not eligible.
  select * into v_c from public.business_contacts c
  where c.business_id = v_b.id and c.kind = 'email'
    and private.marketing_eligibility(c.id) ->> 'status' = 'eligible'
  order by c.created_at, c.id
  limit 1;
  if not found then
    select * into v_c from public.business_contacts c
    where c.business_id = v_b.id and c.kind = 'email'
    order by c.created_at, c.id
    limit 1;
  end if;
  if v_c.id is not null then
    v_eligibility := private.marketing_eligibility(v_c.id);
  end if;

  return jsonb_build_object(
    'business', jsonb_build_object(
      'id', v_b.id, 'name', v_b.display_name, 'location', nullif(concat_ws(' ', v_b.suburb, v_b.state), ''),
      'status', v_b.status, 'is_synthetic', v_b.is_synthetic),
    'contact', case when v_c.id is null then null else jsonb_build_object(
      'id', v_c.id, 'address', v_c.value, 'name', v_c.display_name,
      'status', coalesce(v_eligibility ->> 'status', 'ineligible'),
      'reasons', coalesce(v_eligibility -> 'reasons', '[]'::jsonb)) end,
    'identity', case when v_si.id is null then null else jsonb_build_object(
      'id', v_si.id, 'label', v_si.label, 'status', v_si.status, 'provider_key', v_si.provider_key,
      'from_name', v_si.from_name, 'from_address', v_si.from_address, 'reply_domain', v_si.reply_domain,
      'company_name', v_si.company_name, 'company_abn', v_si.company_abn, 'postal_address', v_si.postal_address,
      'is_synthetic', v_si.is_synthetic) end,
    'variables', private.template_variables_for(v_b.id, v_c.id, v_si.id, null)
  );
end;
$$;

revoke execute on function public.get_email_preview_context(uuid, uuid, uuid) from public, anon;
grant execute on function public.get_email_preview_context(uuid, uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Message preview: what the pre-send gate would hand to the composer
-- -----------------------------------------------------------------------------

create or replace function public.get_email_message_preview(p_message_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
  v_si public.sending_identities%rowtype;
  v_v public.email_template_versions%rowtype;
  v_t public.email_templates%rowtype;
  v_cv public.conversations%rowtype;
begin
  select * into v_m from public.email_messages m where m.id = p_message_id;
  if not found then
    raise exception 'Email not found.' using errcode = 'P0002';
  end if;
  perform private.require_permission(v_m.organisation_id, 'campaigns.read');

  select * into v_si from public.sending_identities s where s.id = v_m.sending_identity_id;
  if v_m.template_version_id is not null then
    select * into v_v from public.email_template_versions v where v.id = v_m.template_version_id;
    select * into v_t from public.email_templates t where t.id = v_v.template_id;
  end if;
  if v_m.conversation_id is not null then
    select * into v_cv from public.conversations c where c.id = v_m.conversation_id;
  end if;

  return jsonb_build_object(
    'message', jsonb_build_object(
      'id', v_m.id, 'kind', v_m.kind, 'status', v_m.status, 'organisation_id', v_m.organisation_id,
      'contact_id', v_m.contact_id, 'to_address', v_m.to_address, 'to_name', v_m.to_name,
      'staff_body', v_m.staff_body, 'conversation_subject', v_cv.subject,
      'is_synthetic', v_m.is_synthetic or coalesce(v_si.is_synthetic, false),
      'sent_at', v_m.sent_at),
    'identity', jsonb_build_object(
      'id', v_si.id, 'label', v_si.label, 'status', v_si.status, 'provider_key', v_si.provider_key,
      'from_name', v_si.from_name, 'from_address', v_si.from_address, 'reply_domain', v_si.reply_domain,
      'company_name', v_si.company_name, 'company_abn', v_si.company_abn, 'postal_address', v_si.postal_address,
      'is_synthetic', v_si.is_synthetic),
    'has_reply_address', v_cv.reply_token is not null,
    'template', case when v_v.id is null then null else jsonb_build_object(
      'version_id', v_v.id, 'version', v_v.version, 'template_id', v_t.id, 'template_name', v_t.name,
      'status', v_v.status, 'subject', v_v.subject, 'text_body', v_v.text_body, 'html_body', v_v.html_body,
      'variables', v_v.variables, 'is_commercial', v_t.is_commercial) end,
    'variables', private.email_render_variables(v_m.id),
    'is_commercial', case when v_m.kind = 'test' then coalesce(v_t.is_commercial, true)
                          when v_m.kind = 'reply' then true else v_t.is_commercial end
  );
end;
$$;

revoke execute on function public.get_email_message_preview(uuid) from public, anon;
grant execute on function public.get_email_message_preview(uuid) to authenticated;
