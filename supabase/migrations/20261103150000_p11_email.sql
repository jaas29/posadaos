-- P11: provider-neutral e-mail send/receive on top of P10 messaging and the P13 channel jobs.
--
--   * channel_accounts: trusted integration configuration (ARCHITECTURE S4): which provider
--     account serves which property and channel, plus its non-secret sender address. No
--     credential is stored here; transport secrets stay in the server environment. Clients
--     may read rows of their own property (messages.view) and never write them; an owner
--     configures accounts through a coordinator-approved path (seed/SQL for now).
--   * request_send (public.messaging_mutate) now has two honest outcomes:
--       - 'channel_unavailable' (unchanged P10 behaviour) when the thread's channel has no
--         enabled account matching the server's dispatch configuration;
--       - 'queued' for e-mail with an enabled account: in ONE transaction the draft becomes
--         'sent', an outbound message row is created with delivery_state 'queued' and its own
--         RFC 5322 Message-ID, and private.channel_enqueue stores a durable 'message.send' job
--         (retry_safety reconcile_first: SMTP has no provider-side idempotency key).
--     No path records 'sent'/'delivered' at send time; only the worker's confirmed job outcome
--     moves the message forward.
--   * private.messaging_sync_email_delivery (trigger on channel_jobs): maps the e-mail job
--     state onto its message row in the same transaction as the job transition.
--     LOCK ORDER: this is the only place a channel routine touches a business row. It locks an
--     outbound e-mail message row AFTER a channel_jobs row. That is cycle-free because the only
--     other writer of outbound message rows is request_send, which creates the row and the job
--     in the same transaction (no other session can lock either before commit); no business
--     path locks an existing outbound message row and then waits on a channel_jobs row.
--   * private.messaging_ingest_email: idempotent intake of one verified, normalized inbound
--     e-mail (called by the worker's inbound handler with the job's idempotency key). Thread
--     matching, all within one property and the e-mail channel:
--       1. the message's own Message-ID, In-Reply-To or References equals a known message's
--          external_message_id (outbound Message-IDs are stored at queue time);
--       2. one of them equals a thread's external_conversation_id;
--       3. fallback: the newest e-mail thread active within 30 days that already holds an
--          inbound message from the same sender address, or that we e-mailed and whose linked
--          guest has that address;
--       4. otherwise a new UNLINKED thread keyed by the References root (or its own Message-ID).
--     Matching never links a guest (P10 rule) and never crosses properties. Delivery is then
--     delegated to private.ingest_message_event, so duplicate deliveries (same event key, or
--     the same Message-ID under a new event key) store one message.
-- Content is untrusted: the application stores plain text only (HTML is converted to text
-- before intake; no remote content is fetched).

create table public.channel_accounts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  channel text not null check (channel in ('email', 'whatsapp', 'booking', 'expedia')),
  provider text not null check (length(provider) between 1 and 64),
  account_ref text not null check (account_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  -- Non-secret channel identity (e-mail sender address). Required for e-mail.
  address text check (address is null or (length(address) <= 320
    and address ~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$')),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, account_ref),
  check (channel <> 'email' or address is not null)
);
create unique index channel_accounts_one_enabled on public.channel_accounts (property_id, channel)
  where enabled;
alter table public.channel_accounts enable row level security;
revoke all on public.channel_accounts from public, anon, authenticated;
grant select on public.channel_accounts to authenticated;
create policy channel_accounts_select on public.channel_accounts for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));

-- Drafts: 'sent' once a send was queued (the draft text became the outbound message).
alter table public.message_drafts drop constraint message_drafts_status_check;
alter table public.message_drafts add constraint message_drafts_status_check
  check (status in ('active', 'discarded', 'sent'));

-- The outbound job that delivers an outbound message (null for provider-sourced messages).
alter table public.messages add column channel_job_id uuid references public.channel_jobs (id);
create unique index messages_channel_job on public.messages (channel_job_id) where channel_job_id is not null;
alter table public.messages add constraint messages_channel_job_outbound
  check (channel_job_id is null or direction = 'outbound');

-- Send attempts: 'queued' (with its message) besides P10's 'channel_unavailable'. There is
-- still no 'sent'/'delivered' attempt outcome.
alter table public.message_send_attempts drop constraint message_send_attempts_outcome_check;
alter table public.message_send_attempts add column message_id uuid references public.messages (id);
alter table public.message_send_attempts add constraint message_send_attempts_outcome_check
  check ((outcome = 'channel_unavailable' and message_id is null)
    or (outcome = 'queued' and message_id is not null));

-- Actions (all require messages.send and an idempotency key):
--   create_thread  {channel, guest_id, reservation_id?, subject?}
--   link_thread    {thread_id, expected_revision, guest_id?, reservation_id?}
--   save_draft     {thread_id, body, draft_id?, expected_revision?}   (no draft_id = new draft)
--   discard_draft  {draft_id, expected_revision}
--   request_send   {draft_id, expected_revision, dispatch?: {account_ref, mode}}
--     dispatch is supplied by the server only when its e-mail transport is configured. It is
--     honoured only for an e-mail thread whose property has that enabled account; otherwise
--     the outcome is 'channel_unavailable' exactly as in P10. A forged dispatch can at most
--     queue a job that the worker parks as provider_unconfigured (the worker resolves its own
--     configuration and refuses a job queued for another mode).
create or replace function public.messaging_mutate(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_request public.messaging_requests%rowtype; v_result jsonb;
  v_thread public.message_threads%rowtype; v_draft public.message_drafts%rowtype;
  v_guest uuid; v_reservation uuid; v_body text; v_subject text; v_channel text;
  v_expected integer; v_attempt bigint;
  -- P11 e-mail dispatch
  v_dispatch jsonb; v_mode text; v_account public.channel_accounts%rowtype; v_property_name text;
  v_recipient text; v_in_reply_to text; v_references jsonb; v_header text; v_message uuid;
  v_normalized jsonb; v_job jsonb; v_job_id uuid; v_reply_subject text;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'messages.send') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  if p_action is null or p_action not in ('create_thread', 'link_thread', 'save_draft', 'discard_draft', 'request_send')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid'; end if;

  v_hash := md5(jsonb_build_object('action', p_action, 'payload', p_payload)::text);
  perform pg_advisory_xact_lock(hashtextextended('messaging-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.messaging_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;

  begin
    v_guest := nullif(p_payload->>'guest_id', '')::uuid;
    v_reservation := nullif(p_payload->>'reservation_id', '')::uuid;
    v_expected := (p_payload->>'expected_revision')::integer;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
  end;

  if p_action in ('link_thread', 'save_draft') then
    begin
      select * into v_thread from public.message_threads
        where id = (p_payload->>'thread_id')::uuid and property_id = p_property_id for update;
    exception when invalid_text_representation then
      raise exception using errcode = 'PT404', message = 'thread_not_found';
    end;
    if not found then raise exception using errcode = 'PT404', message = 'thread_not_found'; end if;
  end if;
  if p_action in ('discard_draft', 'request_send') or (p_action = 'save_draft' and p_payload ? 'draft_id'
      and p_payload->>'draft_id' is not null) then
    begin
      select * into v_draft from public.message_drafts
        where id = (p_payload->>'draft_id')::uuid and property_id = p_property_id for update;
    exception when invalid_text_representation then
      raise exception using errcode = 'PT404', message = 'draft_not_found';
    end;
    if not found or (p_action = 'save_draft' and v_draft.thread_id <> v_thread.id) then
      raise exception using errcode = 'PT404', message = 'draft_not_found'; end if;
    if v_draft.status = 'sent' then
      raise exception using errcode = 'PT409', message = 'draft_sent'; end if;
    if v_draft.status <> 'active' then
      raise exception using errcode = 'PT409', message = 'draft_discarded'; end if;
    if v_expected is null or v_expected <> v_draft.revision then
      raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  end if;

  if p_action = 'create_thread' then
    v_channel := p_payload->>'channel';
    if v_channel is null or v_channel not in ('email', 'whatsapp', 'booking', 'expedia') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_invalid'; end if;
    if v_guest is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_required'; end if;
    v_subject := nullif(btrim(p_payload->>'subject'), '');
    if v_subject is not null and length(v_subject) > 200 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'subject_too_long'; end if;
    perform private.validate_thread_link(p_property_id, v_guest, v_reservation);
    insert into public.message_threads (property_id, channel, guest_id, reservation_id, subject, created_by)
      values (p_property_id, v_channel, v_guest, v_reservation, v_subject, auth.uid())
      returning * into v_thread;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.create_thread', 'message_thread', v_thread.id,
        jsonb_build_object('channel', v_channel, 'guest_id', v_guest, 'reservation_id', v_reservation));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'revision', v_thread.revision);

  elsif p_action = 'link_thread' then
    if v_expected is null or v_expected <> v_thread.revision then
      raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
    perform private.validate_thread_link(p_property_id, v_guest, v_reservation);
    update public.message_threads set guest_id = v_guest, reservation_id = v_reservation,
      revision = revision + 1, updated_at = now() where id = v_thread.id returning * into v_thread;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.link_thread', 'message_thread', v_thread.id,
        jsonb_build_object('guest_id', v_guest, 'reservation_id', v_reservation));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'revision', v_thread.revision);

  elsif p_action = 'save_draft' then
    v_body := btrim(coalesce(p_payload->>'body', ''));
    if length(v_body) = 0 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'body_required'; end if;
    if length(v_body) > 10000 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'body_too_long'; end if;
    if v_draft.id is null then
      if exists (select 1 from public.message_drafts d where d.thread_id = v_thread.id and d.status = 'active') then
        raise exception using errcode = 'PT409', message = 'draft_exists'; end if;
      begin
        insert into public.message_drafts (property_id, thread_id, body, created_by, updated_by)
          values (p_property_id, v_thread.id, v_body, auth.uid(), auth.uid()) returning * into v_draft;
      exception when unique_violation then
        -- A concurrent first draft won the race at message_drafts_one_active.
        raise exception using errcode = 'PT409', message = 'draft_exists';
      end;
    else
      update public.message_drafts set body = v_body, revision = revision + 1, updated_by = auth.uid(),
        updated_at = now() where id = v_draft.id returning * into v_draft;
    end if;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.save_draft', 'message_draft', v_draft.id,
        jsonb_build_object('thread_id', v_thread.id, 'revision', v_draft.revision));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision);

  elsif p_action = 'discard_draft' then
    update public.message_drafts set status = 'discarded', revision = revision + 1, updated_by = auth.uid(),
      updated_at = now() where id = v_draft.id returning * into v_draft;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.discard_draft', 'message_draft', v_draft.id, '{}'::jsonb);
    v_result := jsonb_build_object('thread_id', v_draft.thread_id, 'draft_id', v_draft.id, 'revision', v_draft.revision);

  else -- request_send
    select * into v_thread from public.message_threads where id = v_draft.thread_id for update;
    v_dispatch := p_payload->'dispatch';
    if v_thread.channel = 'email' and jsonb_typeof(v_dispatch) = 'object' then
      v_mode := v_dispatch->>'mode';
      if v_mode is null or v_mode not in ('local', 'sandbox', 'live') then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'dispatch_invalid'; end if;
      select * into v_account from public.channel_accounts a
        where a.property_id = p_property_id and a.channel = 'email' and a.provider = 'email'
          and a.account_ref = v_dispatch->>'account_ref' and a.enabled;
    end if;

    if v_account.id is null then
      -- No configured channel for this thread: honest unavailable outcome, nothing queued.
      insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome, actor_id)
        values (p_property_id, v_thread.id, v_draft.id, v_draft.revision, v_thread.channel, 'channel_unavailable', auth.uid())
        returning id into v_attempt;
      insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
        values (p_property_id, auth.uid(), 'messaging.send_unavailable', 'message_draft', v_draft.id,
          jsonb_build_object('thread_id', v_thread.id, 'channel', v_thread.channel, 'attempt_id', v_attempt));
      v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision,
        'outcome', 'channel_unavailable', 'channel', v_thread.channel, 'attempt_id', v_attempt);
    else
      -- P11: staff-approved e-mail send. The message row, the draft transition and the durable
      -- outbound job are one transaction; the worker delivers later and the job state drives
      -- the message delivery state (private.messaging_sync_email_delivery). Business locks
      -- (request advisory lock, draft row, thread row) are taken before the single unscoped
      -- private.channel_enqueue call, as the P13 lock order requires.
      -- Recipient: the latest inbound sender on this thread, else the linked guest's e-mail.
      select m.sender_address, m.external_message_id into v_recipient, v_in_reply_to
        from public.messages m
        where m.thread_id = v_thread.id and m.direction = 'inbound' and m.sender_address is not null
        order by coalesce(m.provider_occurred_at, m.recorded_at) desc, m.id desc limit 1;
      if v_recipient is null and v_thread.guest_id is not null then
        select g.email into v_recipient from public.guests g
          where g.id = v_thread.guest_id and g.property_id = p_property_id;
      end if;
      v_recipient := lower(btrim(v_recipient));
      if v_recipient is null or v_recipient !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$' or length(v_recipient) > 320 then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'recipient_missing'; end if;
      -- Threading: In-Reply-To = the latest inbound Message-ID; References = the thread's
      -- known Message-IDs (root first, at most 20, most recent kept).
      select coalesce(jsonb_agg(x.id order by x.ord), '[]'::jsonb) into v_references from (
        select r.id, min(r.ord) as ord from (
          select v_thread.external_conversation_id as id, '-infinity'::timestamptz as ord
            where v_thread.external_conversation_id like '<%@%>'
          union all
          select m.external_message_id, coalesce(m.provider_occurred_at, m.recorded_at)
            from public.messages m
            where m.thread_id = v_thread.id and m.external_message_id like '<%@%>'
        ) r group by r.id order by min(r.ord) desc limit 20) x;
      select p.name into v_property_name from public.properties p where p.id = p_property_id;
      v_message := gen_random_uuid();
      v_header := '<' || v_message::text || '@' || split_part(v_account.address, '@', 2) || '>';
      v_reply_subject := coalesce(v_thread.subject, 'Mensaje de ' || v_property_name);
      if v_in_reply_to is not null and v_reply_subject !~* '^re:' then
        v_reply_subject := left('Re: ' || v_reply_subject, 200); end if;

      insert into public.messages (id, property_id, thread_id, channel, direction, body, sender_display,
          sender_address, external_message_id, source_event_key, source_event_hash, delivery_state, sent_by)
        values (v_message, p_property_id, v_thread.id, 'email', 'outbound', v_draft.body, left(v_property_name, 200),
          v_account.address, v_header, 'outbox:email:' || v_message::text,
          md5(jsonb_build_object('draft', v_draft.id, 'revision', v_draft.revision)::text), 'queued', auth.uid());

      v_normalized := jsonb_build_object(
        'message_id', v_message, 'thread_id', v_thread.id, 'mode', v_mode,
        'from', jsonb_build_object('address', v_account.address, 'name', v_property_name),
        'to', v_recipient, 'subject', v_reply_subject, 'text', v_draft.body,
        'message_id_header', v_header, 'in_reply_to', v_in_reply_to, 'references', v_references);
      v_job := private.channel_enqueue(jsonb_build_object(
        'property_id', p_property_id, 'direction', 'outbound', 'provider', 'email',
        'account_ref', v_account.account_ref, 'kind', 'message.send',
        'dedupe_key', 'outbox:v1:email:' || v_account.account_ref || ':message:' || v_message::text,
        'payload_version', 1,
        'payload_hash', encode(sha256(convert_to(v_normalized::text, 'UTF8')), 'hex'),
        'normalized', v_normalized, 'correlation_id', v_message::text, 'causation_id', v_draft.id::text,
        -- SMTP has no provider-side idempotency key: an unknown outcome must be reconciled.
        'retry_safety', 'reconcile_first', 'max_attempts', 8));
      if v_job->>'status' <> 'inserted' then
        raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
      v_job_id := (v_job->>'job_id')::uuid;
      update public.messages set channel_job_id = v_job_id where id = v_message;

      update public.message_drafts set status = 'sent', revision = revision + 1, updated_by = auth.uid(),
        updated_at = now() where id = v_draft.id returning * into v_draft;
      update public.message_threads
        set external_conversation_id = coalesce(external_conversation_id, v_header),
            last_message_at = greatest(coalesce(last_message_at, '-infinity'), now()), updated_at = now()
        where id = v_thread.id;
      insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome,
          actor_id, message_id)
        values (p_property_id, v_thread.id, v_draft.id, v_draft.revision - 1, 'email', 'queued', auth.uid(), v_message)
        returning id into v_attempt;
      insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
        values (p_property_id, auth.uid(), 'messaging.send_queued', 'message', v_message,
          jsonb_build_object('thread_id', v_thread.id, 'channel', 'email', 'attempt_id', v_attempt,
            'draft_id', v_draft.id, 'channel_job_id', v_job_id, 'mode', v_mode));
      v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision,
        'outcome', 'queued', 'channel', 'email', 'attempt_id', v_attempt, 'message_id', v_message,
        'mode', v_mode);
    end if;
  end if;

  insert into public.messaging_requests (property_id, idempotency_key, request_hash, result, actor_id)
    values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;

-- Job state -> message delivery state (see LOCK ORDER above).
create function private.messaging_sync_email_delivery() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.messages m set
    delivery_state = case
      when new.state = 'succeeded' then 'sent'
      when new.state in ('failed', 'exhausted') then 'failed'
      else 'queued' end,
    error_code = case
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(coalesce(new.last_error_code, new.park_reason, new.state), 100) end,
    error_detail = case
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(new.last_error_message, 1000) end,
    provider_occurred_at = case when new.state = 'succeeded' then coalesce(new.completed_at, now())
      else m.provider_occurred_at end
  where m.channel_job_id = new.id and m.direction = 'outbound';
  return null;
end;
$$;
create trigger channel_jobs_email_delivery after update of state on public.channel_jobs
  for each row when (new.provider = 'email' and new.kind = 'message.send' and old.state is distinct from new.state)
  execute function private.messaging_sync_email_delivery();

-- Idempotent e-mail intake (worker inbound handler; trusted callers only).
-- p_email: {message_id, in_reply_to?, references?: text[], from_address?, from_name?,
--           subject?, text, attachments?, occurred_at?}
create function private.messaging_ingest_email(p_property_id uuid, p_source_event_key text, p_email jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_message_id text := nullif(btrim(p_email->>'message_id'), '');
  v_from text := lower(nullif(btrim(p_email->>'from_address'), ''));
  v_subject text := left(nullif(btrim(p_email->>'subject'), ''), 200);
  v_ids text[]; v_root text; v_thread public.message_threads%rowtype; v_conv text; v_result jsonb;
begin
  if jsonb_typeof(p_email) is distinct from 'object' or v_message_id is null
    or length(v_message_id) > 300 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid'; end if;
  if p_email ? 'references' and jsonb_typeof(p_email->'references') <> 'array' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid'; end if;
  -- Serialize concurrent deliveries of the same provider message (e.g. a redelivery under a
  -- new event key processed in parallel), so the second one finds the first and replays.
  perform pg_advisory_xact_lock(hashtextextended('messaging-email:' || p_property_id::text || ':' || v_message_id, 0));
  -- Candidate identifiers: own Message-ID, In-Reply-To, then References (bounded).
  select coalesce(array_agg(x.v order by x.n), '{}') into v_ids from (
    select distinct on (v) v, n from (
      select v_message_id as v, 0 as n
      union all select nullif(btrim(p_email->>'in_reply_to'), ''), 1
      union all select btrim(r.value), 1 + r.ordinality::int
        from jsonb_array_elements_text(coalesce(p_email->'references', '[]'::jsonb))
          with ordinality as r(value, ordinality)
    ) c where v is not null and length(v) between 3 and 300 order by v, n) x
    where x.n <= 51;
  v_root := coalesce(
    (select btrim(value) from jsonb_array_elements_text(coalesce(p_email->'references', '[]'::jsonb))
       where length(btrim(value)) between 3 and 300 limit 1),
    nullif(btrim(p_email->>'in_reply_to'), ''), v_message_id);

  -- 1. a known message (inbound or our outbound Message-ID).
  select t.* into v_thread from public.messages m
    join public.message_threads t on t.id = m.thread_id
    where m.property_id = p_property_id and m.channel = 'email' and m.external_message_id = any(v_ids)
    order by (m.external_message_id = v_message_id) desc, m.recorded_at desc limit 1;
  -- 2. a thread conversation root.
  if v_thread.id is null then
    select t.* into v_thread from public.message_threads t
      where t.property_id = p_property_id and t.channel = 'email' and t.external_conversation_id = any(v_ids)
      order by t.created_at desc limit 1;
  end if;
  -- 3. sender + open conversation.
  if v_thread.id is null and v_from is not null then
    select t.* into v_thread from public.message_threads t
      where t.property_id = p_property_id and t.channel = 'email'
        and coalesce(t.last_message_at, t.created_at) > now() - interval '30 days'
        and t.external_conversation_id is not null
        and (exists (select 1 from public.messages m where m.thread_id = t.id and m.direction = 'inbound'
                       and lower(m.sender_address) = v_from)
          or (exists (select 1 from public.messages m where m.thread_id = t.id and m.direction = 'outbound')
              and exists (select 1 from public.guests g where g.id = t.guest_id
                            and g.property_id = p_property_id and lower(g.email) = v_from)))
      order by coalesce(t.last_message_at, t.created_at) desc, t.id limit 1;
  end if;

  if v_thread.id is not null then
    v_conv := v_thread.external_conversation_id;
    if v_conv is null then
      update public.message_threads set external_conversation_id = v_root, updated_at = now()
        where id = v_thread.id and external_conversation_id is null;
      v_conv := v_root;
    end if;
  else
    v_conv := v_root;
  end if;

  v_result := private.ingest_message_event(p_property_id, 'email', p_source_event_key, v_conv, v_message_id,
    p_email->>'text', p_email->>'from_name', v_from, coalesce(p_email->'attachments', '[]'::jsonb),
    (p_email->>'occurred_at')::timestamptz);
  if v_subject is not null then
    update public.message_threads set subject = v_subject
      where id = (v_result->>'thread_id')::uuid and subject is null;
  end if;
  return v_result || jsonb_build_object('matched', case
    when v_thread.id is null then 'new_thread' else 'existing_thread' end);
end;
$$;

revoke all on function private.messaging_sync_email_delivery() from public, anon, authenticated;
revoke all on function private.messaging_ingest_email(uuid, text, jsonb) from public, anon, authenticated;
