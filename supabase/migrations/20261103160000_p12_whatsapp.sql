-- P12 WhatsApp Cloud API adapter on top of P10 messaging, the P13 channel jobs and the P11
-- channel_accounts mapping.
--
--   * WhatsApp accounts reuse public.channel_accounts (P11, S4): channel 'whatsapp', provider
--     'whatsapp', account_ref = the Cloud API phone-number ID (non-secret). Inbound webhooks are
--     routed ONLY through this mapping; a payload never chooses its property. Secrets (access
--     token, app secret, verify token) stay in server environment variables.
--   * public.whatsapp_templates: templates the owner has had approved by Meta, registered so
--     staff can pick one when the customer-service window is closed. A row does not prove Meta
--     approved it; the provider still rejects an unapproved/renamed template (terminal failure).
--   * public.messaging_send_whatsapp: the explicit staff send for a WhatsApp thread. In ONE
--     transaction it validates the draft, applies the window/template rule, records the attempt,
--     creates the outbound message (delivery_state 'queued', channel_job_id set) and enqueues the
--     P13 outbound job. Nothing reaches the provider here; the worker delivers later.
--     Explicit non-send outcomes (always audited, draft kept): channel_unavailable,
--     recipient_unknown, template_required.
--   * private.messaging_sync_whatsapp_delivery (trigger on channel_jobs): maps the WhatsApp job
--     state onto its message row (accepted -> 'sent' with the provider message ID; terminal
--     failure -> 'failed'), never downgrading a state already advanced by a status webhook.
--   * private.whatsapp_apply_status: idempotent webhook status update (sent/delivered/read/
--     failed) called by the worker's inbound handler.
--
-- Provider rules encoded here are ASSUMED, not verified against current Meta documentation
-- (see docs/reports/P12.md "Verified vs assumed"): a 24-hour customer-service window measured
-- from the guest's last inbound message; free-form text allowed only inside it; template
-- messages allowed at any time; a 4096-character text body limit; single-line template
-- parameters.
--
-- LOCK ORDER (P13 caller rule): messaging_send_whatsapp takes business locks first (request
-- advisory lock, draft row, thread row), then exactly ONE unscoped private.channel_enqueue; no
-- scoped job, so private.channel_lock_scopes is not needed. The delivery trigger locks an
-- outbound WhatsApp message row AFTER a channel_jobs row, the same order and the same
-- cycle-freedom argument as P11's e-mail trigger: the send creates the message and the job in
-- one transaction, and whatsapp_apply_status locks only the message row (it reads channel_jobs
-- without a lock), so no path holds a message row while waiting for a channel_jobs row.
-- Error contract as P10: PT401/PT403/PT404/PT409 message=code; PT422 detail=reason.

-- ---------------------------------------------------------------------------
-- Approved-template registry
-- ---------------------------------------------------------------------------
create table public.whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  name text not null check (name ~ '^[a-z0-9_]+$' and length(name) <= 512),
  language_code text not null check (language_code ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  -- Staff-visible copy of the approved body with {{1}}..{{n}} placeholders.
  body_preview text not null check (length(btrim(body_preview)) between 1 and 1024),
  param_count integer not null default 0 check (param_count between 0 and 10),
  status text not null default 'approved' check (status in ('approved', 'disabled')),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, name, language_code)
);
alter table public.whatsapp_templates enable row level security;
revoke all on public.whatsapp_templates from public, anon, authenticated;
grant select on public.whatsapp_templates to authenticated;
create policy whatsapp_templates_select on public.whatsapp_templates for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));

-- Owner registration (integrations.manage, audited). No settings UI yet (docs/reports/P12.md).
create function public.whatsapp_template_register(
  p_property_id uuid, p_name text, p_language_code text, p_body_preview text, p_param_count integer,
  p_status text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.whatsapp_templates;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  begin
    insert into public.whatsapp_templates (property_id, name, language_code, body_preview, param_count,
        status, created_by)
      values (p_property_id, p_name, p_language_code, btrim(p_body_preview), coalesce(p_param_count, 0),
        coalesce(p_status, 'approved'), auth.uid())
      on conflict (property_id, name, language_code) do update set body_preview = excluded.body_preview,
        param_count = excluded.param_count, status = excluded.status, updated_at = now()
      returning * into v_row;
  exception when check_violation or not_null_violation then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'template_invalid';
  end;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'integrations.register_template', 'whatsapp_template', v_row.id,
      jsonb_build_object('name', v_row.name, 'language', v_row.language_code, 'status', v_row.status));
  return jsonb_build_object('template_id', v_row.id, 'status', v_row.status);
end;
$$;

-- ---------------------------------------------------------------------------
-- Send attempts: explicit WhatsApp non-send outcomes (never a delivery claim)
-- ---------------------------------------------------------------------------
alter table public.message_send_attempts drop constraint message_send_attempts_outcome_check;
alter table public.message_send_attempts add constraint message_send_attempts_outcome_check
  check ((outcome in ('channel_unavailable', 'template_required', 'recipient_unknown') and message_id is null)
    or (outcome = 'queued' and message_id is not null));
alter table public.message_send_attempts
  add column template_name text check (template_name is null or length(template_name) <= 512);

-- ---------------------------------------------------------------------------
-- Staff send boundary for WhatsApp threads
-- ---------------------------------------------------------------------------
-- Payload: {draft_id, expected_revision, dispatch?: {account_ref, mode},
--           template?: {template_id, params: [text]}}
--   dispatch is supplied by the server only when its WhatsApp sender is configured; it is
--   honoured only when this property has that enabled WhatsApp account. A forged dispatch can
--   at most queue a job that the worker refuses (mode mismatch) or parks (unconfigured).
-- Result:  {thread_id, draft_id, channel, outcome, attempt_id, mode?, message_id?,
--           last_inbound_at?, window_expires_at?, replayed}
create function public.messaging_send_whatsapp(
  p_property_id uuid, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_request public.messaging_requests%rowtype; v_result jsonb;
  v_draft public.message_drafts%rowtype; v_thread public.message_threads%rowtype;
  v_account public.channel_accounts%rowtype; v_template public.whatsapp_templates%rowtype;
  v_expected integer; v_last_inbound timestamptz; v_window_expires timestamptz; v_open boolean;
  v_outcome text; v_attempt bigint; v_message uuid; v_body text; v_params jsonb; v_param text;
  v_normalized jsonb; v_enqueue jsonb; v_template_id uuid; v_dispatch jsonb; v_mode text;
  v_job_id uuid;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'messages.send') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid'; end if;

  v_hash := md5(jsonb_build_object('action', 'whatsapp_send', 'payload', p_payload)::text);
  perform pg_advisory_xact_lock(hashtextextended('messaging-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.messaging_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;

  begin
    v_expected := (p_payload->>'expected_revision')::integer;
    v_template_id := nullif(p_payload#>>'{template,template_id}', '')::uuid;
    select * into v_draft from public.message_drafts
      where id = (p_payload->>'draft_id')::uuid and property_id = p_property_id for update;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
  end;
  if v_draft.id is null then raise exception using errcode = 'PT404', message = 'draft_not_found'; end if;
  if v_draft.status = 'sent' then
    raise exception using errcode = 'PT409', message = 'draft_sent'; end if;
  if v_draft.status <> 'active' then
    raise exception using errcode = 'PT409', message = 'draft_discarded'; end if;
  if v_expected is null or v_expected <> v_draft.revision then
    raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  select * into v_thread from public.message_threads where id = v_draft.thread_id for update;
  if v_thread.channel <> 'whatsapp' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_mismatch'; end if;

  v_dispatch := p_payload->'dispatch';
  if jsonb_typeof(v_dispatch) = 'object' then
    v_mode := v_dispatch->>'mode';
    if v_mode is null or v_mode not in ('local', 'sandbox', 'live') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'dispatch_invalid'; end if;
    select * into v_account from public.channel_accounts a
      where a.property_id = p_property_id and a.channel = 'whatsapp' and a.provider = 'whatsapp'
        and a.account_ref = v_dispatch->>'account_ref' and a.enabled;
  end if;
  -- The guest's last message as the provider timestamped it, never later than when we recorded
  -- it (a provider timestamp cannot extend the window into the future).
  select max(least(coalesce(m.provider_occurred_at, m.recorded_at), m.recorded_at)) into v_last_inbound
    from public.messages m where m.thread_id = v_thread.id and m.direction = 'inbound';
  v_window_expires := v_last_inbound + interval '24 hours';
  v_open := v_window_expires is not null and v_window_expires > now();

  if v_account.id is null then
    v_outcome := 'channel_unavailable';
  elsif v_thread.external_conversation_id is null or v_thread.external_conversation_id !~ '^[0-9]{5,32}$' then
    v_outcome := 'recipient_unknown';
  elsif v_template_id is null and not v_open then
    v_outcome := 'template_required';
  else
    v_outcome := 'queued';
  end if;

  if v_outcome = 'queued' then
    if v_template_id is not null then
      select * into v_template from public.whatsapp_templates
        where id = v_template_id and property_id = p_property_id and status = 'approved';
      if v_template.id is null then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'template_invalid'; end if;
      v_params := coalesce(p_payload#>'{template,params}', '[]'::jsonb);
      if jsonb_typeof(v_params) <> 'array' or jsonb_array_length(v_params) <> v_template.param_count then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'template_params_invalid'; end if;
      v_body := v_template.body_preview;
      for i in 1 .. v_template.param_count loop
        if jsonb_typeof(v_params->(i - 1)) <> 'string' then
          raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'template_params_invalid'; end if;
        v_param := btrim(v_params->>(i - 1));
        -- ASSUMED provider rule: parameters are non-empty, single-line, bounded.
        if length(v_param) not between 1 and 1000 or v_param ~ '[\n\r\t]' then
          raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'template_params_invalid'; end if;
        v_body := replace(v_body, '{{' || i || '}}', v_param);
      end loop;
      v_normalized := jsonb_build_object('type', 'template', 'template', jsonb_build_object(
        'name', v_template.name, 'language', v_template.language_code,
        'params', (select coalesce(jsonb_agg(btrim(e.value #>> '{}') order by e.ordinality), '[]'::jsonb)
                     from jsonb_array_elements(v_params) with ordinality as e(value, ordinality))));
    else
      v_body := v_draft.body;
      -- ASSUMED provider limit for a text body.
      if length(v_body) > 4096 then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'body_too_long_for_channel'; end if;
      v_normalized := jsonb_build_object('type', 'text', 'text', v_body,
        'window_expires_at', to_jsonb(v_window_expires));
    end if;

    v_message := gen_random_uuid();
    insert into public.messages (id, property_id, thread_id, channel, direction, body, attachments,
        source_event_key, source_event_hash, delivery_state, sent_by)
      values (v_message, p_property_id, v_thread.id, 'whatsapp', 'outbound', v_body, '[]'::jsonb,
        'outbox:whatsapp:' || v_message::text,
        md5(jsonb_build_object('draft', v_draft.id, 'revision', v_draft.revision)::text), 'queued', auth.uid());
    v_normalized := v_normalized || jsonb_build_object('message_id', v_message, 'thread_id', v_thread.id,
      'to', v_thread.external_conversation_id, 'mode', v_mode);
    -- Exactly one unscoped job, after all business locks (P13 caller lock-order rule).
    v_enqueue := private.channel_enqueue(jsonb_build_object(
      'property_id', p_property_id, 'direction', 'outbound', 'provider', 'whatsapp',
      'account_ref', v_account.account_ref, 'kind', 'message.send',
      'dedupe_key', 'outbox:v1:whatsapp:' || v_account.account_ref || ':message-' || v_message::text,
      'payload_version', 1,
      'payload_hash', encode(sha256(convert_to(v_normalized::text, 'UTF8')), 'hex'),
      'normalized', v_normalized, 'correlation_id', v_message::text, 'causation_id', v_draft.id::text,
      -- No provider idempotency key is known for the Cloud API send endpoint: an unknown outcome
      -- goes to reconciliation, never a blind resend.
      'retry_safety', 'reconcile_first', 'max_attempts', 8));
    if v_enqueue->>'status' <> 'inserted' then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    v_job_id := (v_enqueue->>'job_id')::uuid;
    update public.messages set channel_job_id = v_job_id where id = v_message;
    update public.message_drafts set status = 'sent', revision = revision + 1, updated_by = auth.uid(),
      updated_at = now() where id = v_draft.id returning * into v_draft;
    update public.message_threads set last_message_at = greatest(coalesce(last_message_at, '-infinity'), now()),
      updated_at = now() where id = v_thread.id;
  end if;

  insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel,
      outcome, actor_id, message_id, template_name)
    values (p_property_id, v_thread.id, v_draft.id, v_expected, 'whatsapp', v_outcome, auth.uid(),
      v_message, v_template.name)
    returning id into v_attempt;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(),
      case v_outcome when 'queued' then 'messaging.send_queued' when 'channel_unavailable' then 'messaging.send_unavailable'
        else 'messaging.send_' || v_outcome end,
      'message_draft', v_draft.id,
      jsonb_strip_nulls(jsonb_build_object('thread_id', v_thread.id, 'channel', 'whatsapp', 'attempt_id', v_attempt,
        'message_id', v_message, 'channel_job_id', v_job_id, 'template', v_template.name, 'mode', v_mode)));
  v_result := jsonb_strip_nulls(jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id,
    'revision', v_draft.revision, 'channel', 'whatsapp', 'outcome', v_outcome, 'attempt_id', v_attempt,
    'message_id', v_message, 'mode', case when v_outcome = 'queued' then v_mode end,
    'last_inbound_at', v_last_inbound, 'window_expires_at', v_window_expires));
  insert into public.messaging_requests (property_id, idempotency_key, request_hash, result, actor_id)
    values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;

-- ---------------------------------------------------------------------------
-- Delivery state: job outcome and webhook statuses
-- ---------------------------------------------------------------------------
create function private.whatsapp_delivery_rank(p_state text) returns integer
language sql immutable set search_path = '' as $$
  select case p_state when 'queued' then 0 when 'sent' then 1 when 'delivered' then 2
    when 'read' then 3 else -1 end;
$$;

-- Job state -> message state (see LOCK ORDER). Accepted ('succeeded') = 'sent' with the
-- provider message ID; failed/exhausted = 'failed'. Parked/needs_reconciliation keep 'queued'
-- with the job's code visible. Never moves a message that a status webhook already advanced.
create function private.messaging_sync_whatsapp_delivery() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.messages m set
    delivery_state = case
      when new.state = 'succeeded' and m.delivery_state = 'queued' then 'sent'
      when new.state in ('failed', 'exhausted') and m.delivery_state = 'queued' then 'failed'
      else m.delivery_state end,
    external_message_id = case when new.state = 'succeeded'
      then coalesce(m.external_message_id, new.external_ref) else m.external_message_id end,
    error_code = case
      when m.delivery_state <> 'queued' then m.error_code
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(coalesce(new.last_error_code, new.park_reason, new.state), 100) end,
    error_detail = case
      when m.delivery_state <> 'queued' then m.error_detail
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(new.last_error_message, 1000) end
  where m.channel_job_id = new.id and m.direction = 'outbound';
  return null;
end;
$$;
create trigger channel_jobs_whatsapp_delivery after update of state on public.channel_jobs
  for each row when (new.provider = 'whatsapp' and new.kind = 'message.send' and old.state is distinct from new.state)
  execute function private.messaging_sync_whatsapp_delivery();

-- Webhook status update (worker inbound handler; trusted callers only). Finds the outbound
-- message by provider message ID, or through its job's external_ref when the acceptance has not
-- been written back yet. Statuses can arrive out of order or twice: a state only moves forward
-- (queued < sent < delivered < read); 'failed' applies only while queued or sent.
create function private.whatsapp_apply_status(
  p_property_id uuid, p_external_message_id text, p_status text,
  p_error_code text default null, p_error_detail text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_msg public.messages;
begin
  if p_external_message_id is null or length(p_external_message_id) not between 1 and 300 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'external_message_id_invalid'; end if;
  if p_status is null or p_status not in ('sent', 'delivered', 'read', 'failed') then
    return jsonb_build_object('found', false, 'applied', false, 'ignored', 'status_unsupported'); end if;
  select m.* into v_msg from public.messages m
    where m.property_id = p_property_id and m.channel = 'whatsapp' and m.direction = 'outbound'
      and m.external_message_id = p_external_message_id
    for update;
  if v_msg.id is null then
    select m.* into v_msg from public.messages m
      join public.channel_jobs j on j.id = m.channel_job_id
      where m.property_id = p_property_id and m.channel = 'whatsapp' and m.direction = 'outbound'
        and j.provider = 'whatsapp' and j.external_ref = p_external_message_id
      for update of m;
  end if;
  if v_msg.id is null then return jsonb_build_object('found', false, 'applied', false); end if;
  if (p_status = 'failed' and v_msg.delivery_state in ('queued', 'sent'))
      or (p_status <> 'failed' and v_msg.delivery_state <> 'failed'
          and private.whatsapp_delivery_rank(p_status) > private.whatsapp_delivery_rank(v_msg.delivery_state)) then
    update public.messages set delivery_state = p_status,
        external_message_id = coalesce(external_message_id, p_external_message_id),
        error_code = case when p_status = 'failed' then left(coalesce(p_error_code, 'whatsapp_failed'), 100) end,
        error_detail = case when p_status = 'failed' then left(p_error_detail, 1000) end
      where id = v_msg.id;
    return jsonb_build_object('found', true, 'applied', true, 'message_id', v_msg.id);
  end if;
  if v_msg.external_message_id is null then
    update public.messages set external_message_id = p_external_message_id where id = v_msg.id;
  end if;
  return jsonb_build_object('found', true, 'applied', false, 'message_id', v_msg.id);
end;
$$;

revoke all on function public.messaging_send_whatsapp(uuid, text, jsonb),
  public.whatsapp_template_register(uuid, text, text, text, integer, text)
  from public, anon;
grant execute on function public.messaging_send_whatsapp(uuid, text, jsonb),
  public.whatsapp_template_register(uuid, text, text, text, integer, text)
  to authenticated;
revoke all on function private.whatsapp_delivery_rank(text),
  private.messaging_sync_whatsapp_delivery(),
  private.whatsapp_apply_status(uuid, text, text, text, text)
  from public, anon, authenticated;
