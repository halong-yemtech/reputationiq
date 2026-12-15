-- =============================================================================
-- MailerSend as the live email provider (owner decision, 2026-12-15).
--
-- This adds the provider key and the one webhook event the existing ingestion
-- does not cover. It sends nothing: an identity on MailerSend needs its
-- domain's SPF, DKIM and DMARC verified before approval, the organisation must
-- be in live mode, the deployment must set LIVE_SIDE_EFFECTS_ENABLED, and the
-- outbound_email kill switch must be resumed. In simulation every message to a
-- MailerSend identity goes to the simulated provider instead.
-- =============================================================================

alter table public.sending_identities drop constraint sending_identities_provider_key_check;
alter table public.sending_identities add constraint sending_identities_provider_key_check
  check (provider_key in ('simulated', 'resend', 'mailersend'));

-- A provider-side unsubscribe (activity.unsubscribed) is stored like the
-- other delivery events, so a retried webhook is recognised.
alter table public.email_delivery_events drop constraint email_delivery_events_event_type_check;
alter table public.email_delivery_events add constraint email_delivery_events_event_type_check
  check (event_type in ('delivered', 'bounced', 'complained', 'unsubscribed'));

-- Called by the webhook route after it verified the provider's signature. An
-- unsubscribe recorded by the provider suppresses the address and stops
-- outreach exactly like our own unsubscribe link.
create function public.ingest_provider_unsubscribe(
  p_provider text, p_event_id text, p_provider_message_id text, p_occurred_at timestamptz default null,
  p_is_synthetic boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.email_messages%rowtype;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'Unknown email provider.' using errcode = '22023';
  end if;
  if p_event_id is null or char_length(p_event_id) not between 1 and 300
     or p_provider_message_id is null or char_length(p_provider_message_id) not between 1 and 300 then
    raise exception 'The event needs an id and a message id.' using errcode = '22023';
  end if;
  select * into v_m from public.email_messages m
  where m.provider_key = p_provider and m.provider_message_id = p_provider_message_id for update;
  if not found then
    return jsonb_build_object('stored', false, 'reason', 'unknown_message');
  end if;
  if exists (select 1 from public.email_delivery_events e where e.provider_key = p_provider and e.provider_event_id = p_event_id) then
    return jsonb_build_object('stored', false, 'duplicate', true);
  end if;
  perform private.apply_unsubscribe(v_m.organisation_id, v_m.to_address, v_m.contact_id, v_m.id, 'provider', v_m.is_synthetic);
  insert into public.email_delivery_events (organisation_id, provider_key, provider_event_id, message_id, event_type,
                                            occurred_at, applied, is_synthetic)
  values (v_m.organisation_id, p_provider, p_event_id, v_m.id, 'unsubscribed', coalesce(p_occurred_at, now()), true,
          coalesce(p_is_synthetic, false) or v_m.is_synthetic);
  return jsonb_build_object('stored', true, 'applied', true, 'message_id', v_m.id);
end;
$$;

revoke execute on function public.ingest_provider_unsubscribe(text, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.ingest_provider_unsubscribe(text, text, text, timestamptz, boolean) to service_role;
update public.event_types set description = 'A recipient unsubscribed (link, one-click, reply or the email provider).' where event_type = 'contact.unsubscribed';
