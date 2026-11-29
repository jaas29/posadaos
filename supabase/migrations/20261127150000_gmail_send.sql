-- Sender identity is public-to-staff metadata. Credentials remain in the server runtime.
alter table public.channel_accounts add column sender_name text
  check (sender_name is null or (
    length(btrim(sender_name)) between 1 and 120 and sender_name !~ '[[:cntrl:]]'));

create function private.require_email_owner(p_property_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception using errcode = 'PT401', message = 'not_authenticated';
  end if;
  if not private.has_permission(p_property_id, 'integrations.manage') or not exists (
    select 1 from public.memberships
    where property_id = p_property_id and user_id = auth.uid() and active and role = 'owner'
  ) then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
end;
$$;

-- Keep the existing account validation, save and audit operation in one transaction.
alter function public.property_configure(uuid, text, jsonb) set schema private;
revoke all on function private.property_configure(uuid, text, jsonb) from authenticated;

create function public.property_configure(p_property_id uuid, p_action text, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_sender_name text;
begin
  if p_action = 'save_channel_account' and (
    p_payload->>'channel' = 'email' or exists (
      select 1 from public.channel_accounts
      where property_id = p_property_id and channel = 'email' and id::text = p_payload->>'id'
    )
  ) then
    perform private.require_email_owner(p_property_id);
    if p_payload ? 'sender_name' then
      v_sender_name := nullif(btrim(p_payload->>'sender_name'), '');
      if length(v_sender_name) > 120 or v_sender_name ~ '[[:cntrl:]]' then
        raise exception using errcode = 'PT422', message = 'validation_failed',
          detail = 'sender_name_invalid';
      end if;
    end if;
  end if;

  v_result := private.property_configure(p_property_id, p_action, p_payload);
  if p_action = 'save_channel_account' and p_payload ? 'sender_name' then
    update public.channel_accounts set sender_name = v_sender_name
      where property_id = p_property_id and channel = 'email' and id = (v_result->>'id')::uuid;
  end if;
  return v_result;
end;
$$;
revoke all on function public.property_configure(uuid, text, jsonb) from public, anon;
grant execute on function public.property_configure(uuid, text, jsonb) to authenticated;

-- Pending, parked and unresolved jobs hold their slots. Terminal jobs keep theirs for
-- another 24 hours, so even delayed deliveries and recovered backlogs respect the cap.
create index channel_email_jobs_by_property on public.channel_jobs (property_id, created_at desc)
  where direction = 'outbound' and provider = 'email' and kind = 'message.send';

create function private.guard_email_daily_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('email-quota:' || new.property_id::text, 0));

  if tg_op = 'INSERT' and exists (
    select 1 from public.channel_jobs where direction = new.direction and dedupe_key = new.dedupe_key
  ) then
    return new;
  end if;

  if (select count(*) from public.channel_jobs j
      where j.property_id = new.property_id and j.direction = 'outbound'
        and j.provider = 'email' and j.kind = 'message.send' and j.id <> new.id
        and (j.state in ('pending', 'leased', 'parked', 'needs_reconciliation')
          or j.updated_at > clock_timestamp() - interval '24 hours')) >= 100 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'email_daily_cap';
  end if;
  return new;
end;
$$;

create trigger channel_email_cap_insert before insert on public.channel_jobs
  for each row when (new.direction = 'outbound' and new.provider = 'email' and new.kind = 'message.send')
  execute function private.guard_email_daily_cap();

create trigger channel_email_cap_retry before update of state on public.channel_jobs
  for each row when (new.direction = 'outbound' and new.provider = 'email' and new.kind = 'message.send'
    and new.state = 'pending' and old.state in ('failed', 'exhausted', 'superseded'))
  execute function private.guard_email_daily_cap();

-- Snapshot the sender name in the SMTP payload for regular guest sends and owner tests.
alter function private.channel_enqueue(jsonb) rename to channel_enqueue_job;
revoke all on function private.channel_enqueue_job(jsonb) from posada_runtime;

create function private.channel_enqueue(p_job jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_sender_name text;
  v_normalized jsonb;
begin
  if p_job->>'direction' = 'outbound' and p_job->>'provider' = 'email'
    and p_job->>'kind' = 'message.send' then
    select sender_name into v_sender_name from public.channel_accounts
      where property_id = (p_job->>'property_id')::uuid and channel = 'email' and provider = 'email'
        and account_ref = p_job->>'account_ref' and enabled;
    if v_sender_name is not null then
      v_normalized := jsonb_set(p_job->'normalized', '{from,name}', to_jsonb(v_sender_name));
      p_job := p_job || jsonb_build_object('normalized', v_normalized,
        'payload_hash', encode(sha256(convert_to(v_normalized::text, 'UTF8')), 'hex'));
    end if;
  end if;

  return private.channel_enqueue_job(p_job);
end;
$$;
revoke all on function private.channel_enqueue(jsonb) from public, anon, authenticated;
grant execute on function private.channel_enqueue(jsonb) to posada_runtime;

-- A test is an ordinary SMTP outbox job without a guest, thread or draft.
create function public.queue_email_test(
  p_property_id uuid, p_account_ref text, p_mode text, p_recipient text, p_request_id uuid
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_account public.channel_accounts%rowtype;
  v_recipient text;
  v_dedupe text;
  v_job_id uuid;
  v_payload jsonb;
begin
  perform private.require_email_owner(p_property_id);
  if p_request_id is null or p_mode is null or p_mode not in ('local', 'sandbox', 'live') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'dispatch_invalid';
  end if;

  v_dedupe := 'outbox:v1:email:test:' || p_property_id::text || ':' || p_request_id::text;
  perform pg_advisory_xact_lock(hashtextextended(v_dedupe, 0));
  select id into v_job_id from public.channel_jobs where direction = 'outbound' and dedupe_key = v_dedupe;
  if found then return v_job_id; end if;

  select * into v_account from public.channel_accounts where property_id = p_property_id
    and provider = 'email' and channel = 'email' and account_ref = p_account_ref and enabled
    for share;
  if not found then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'email_account_unavailable';
  end if;

  v_recipient := coalesce(nullif(btrim(p_recipient), ''), v_account.address);
  if length(v_recipient) > 320 or v_recipient !~ '^[^@[:space:]<>",;]+@[^@[:space:]<>",;]+\.[^@[:space:]<>",;]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'email_test_recipient_invalid';
  end if;

  v_payload := jsonb_build_object(
    'message_id', p_request_id, 'mode', p_mode,
    'from', jsonb_build_object('address', v_account.address, 'name',
      (select left(name, 200) from public.properties where id = p_property_id)),
    'to', v_recipient, 'subject', 'Prueba de correo de PosadaOS',
    'text', 'Este es un correo de prueba de PosadaOS para comprobar la configuración de envío.',
    'message_id_header', '<posada-test-' || p_request_id::text || '@' || split_part(v_account.address, '@', 2) || '>',
    'in_reply_to', null, 'references', '[]'::jsonb);
  v_job_id := (private.channel_enqueue(jsonb_build_object(
    'property_id', p_property_id, 'direction', 'outbound', 'provider', 'email',
    'account_ref', v_account.account_ref, 'kind', 'message.send', 'dedupe_key', v_dedupe,
    'payload_version', 1, 'payload_hash', encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex'),
    'normalized', v_payload, 'correlation_id', p_request_id::text, 'causation_id', 'email-test',
    'retry_safety', 'reconcile_first', 'max_attempts', 8))->>'job_id')::uuid;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'email.test_queued', 'channel_job', v_job_id,
      jsonb_build_object('mode', p_mode));
  return v_job_id;
end;
$$;
revoke all on function public.queue_email_test(uuid, text, text, text, uuid) from public, anon;
grant execute on function public.queue_email_test(uuid, text, text, text, uuid) to authenticated;
revoke all on function private.require_email_owner(uuid), private.guard_email_daily_cap()
  from public, anon, authenticated;
