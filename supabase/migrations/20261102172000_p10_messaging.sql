-- P10 canonical migration: common conversation module and staff inbox.
-- Canonicalized by the coordinator from approved rehearsal proposal commit 95aea04.
--
-- Scope (docs/dispatch/P10.md, docs/decisions/P10-messaging-boundary.md):
--   * message_threads: one conversation on one channel (email | whatsapp | booking | expedia),
--     scoped to one property, optionally linked to a guest of that property and, when a guest
--     is linked, optionally to a reservation (stay) that the guest actively belongs to.
--   * messages: provider-sourced messages with external IDs, direction, provider/recorded
--     instants, delivery/error state and the source event identity used for deduplication.
--     P10 never inserts an outbound message: there is no adapter, so nothing is sent.
--   * message_drafts: staff drafts (one active draft per thread). A draft is never a message.
--   * message_send_attempts: audit of explicit staff send attempts. In P10 the only possible
--     outcome is 'channel_unavailable'; no delivery is recorded and the draft stays a draft.
--   * private.ingest_message_event: PROPOSED idempotent intake seam for future provider
--     adapters/the P13 durable inbox. Not granted to anon/authenticated; no callback exists.
--     Dedupe is namespaced by channel: (property, channel, source_event_key). The same event
--     key on two channels is two independent events.
--
-- Inbound limits (validated at the ingest boundary; each violation is PT422 with detail):
--   body                 <= 20000 chars; may be empty only when attachments exist  body_too_long | body_required
--   sender_display       <= 200 chars after trim (blank -> null)                   sender_display_invalid
--   sender_address       <= 320 chars after trim (blank -> null)                   sender_address_invalid
--   external_message_id  1..300 chars when present                                 external_message_id_invalid
--   source_event_key     8..300 chars; external_conversation_id 1..300 chars       event_invalid
--   attachments          JSON array of <= 20 objects, metadata only. Each object is
--                        normalized to {name (1..200, required), content_type (<= 100),
--                        size_bytes (integer 0..2^53-1), provider_ref (<= 300)}; other
--                        keys are dropped; any other shape is refused                attachments_invalid
--
-- Draft concurrency: one active draft per thread (unique partial index). Creating a first
-- draft when one exists, including a concurrent creation that loses the race at the unique
-- index, is PT409 message=draft_exists; the UI reloads the existing draft.
--
-- Permissions: messages.view reads (RLS select only); messages.send for thread creation,
-- linking, drafts and send attempts. All writes go through public.messaging_mutate.
-- Guests/reservations/reservation_guests are only READ for referential validation; P10
-- never writes guest, reservation, stay, folio or provider tables.
-- Error contract as P01/P02/P06: PT401/PT403/PT404/PT409 message=code; PT422 detail=reason.
-- Message bodies, sender labels and attachment metadata are untrusted guest content.

create table public.message_threads (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  channel text not null check (channel in ('email', 'whatsapp', 'booking', 'expedia')),
  guest_id uuid,
  reservation_id uuid,
  -- Provider conversation identity (email thread/Message-ID root, WhatsApp contact/thread,
  -- OTA conversation ID). Null for a staff-created thread no provider has seen yet.
  external_conversation_id text
    check (external_conversation_id is null or length(external_conversation_id) between 1 and 300),
  subject text check (subject is null or length(subject) <= 200),
  revision integer not null default 1 check (revision >= 1),
  last_message_at timestamptz,
  -- Null when the thread was opened by provider intake rather than by staff.
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, property_id),
  unique (id, property_id, channel),
  unique (property_id, channel, external_conversation_id),
  foreign key (guest_id, property_id) references public.guests (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  check (reservation_id is null or guest_id is not null)
);
create index message_threads_inbox on public.message_threads
  (property_id, (coalesce(last_message_at, created_at)) desc);
create index message_threads_guest on public.message_threads (guest_id) where guest_id is not null;
create index message_threads_reservation on public.message_threads (reservation_id)
  where reservation_id is not null;

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  thread_id uuid not null,
  -- Copy of the thread channel (enforced by the composite FK) so dedupe is per channel.
  channel text not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  body text not null check (length(body) <= 20000),
  sender_display text check (sender_display is null or length(sender_display) <= 200),
  -- Channel address as reported by the provider (email, phone, OTA guest handle). Never
  -- used to match or merge guests.
  sender_address text check (sender_address is null or length(sender_address) <= 320),
  -- Metadata only ([{name, content_type, size_bytes, provider_ref}]); no file content.
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array'),
  external_message_id text
    check (external_message_id is null or length(external_message_id) between 1 and 300),
  -- Source event identity (provider event/delivery ID) and hash of its normalized payload.
  source_event_key text not null check (length(source_event_key) between 8 and 300),
  source_event_hash text not null,
  delivery_state text not null
    check (delivery_state in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error_code text check (error_code is null or length(error_code) <= 100),
  error_detail text check (error_detail is null or length(error_detail) <= 1000),
  -- Provider-reported instant (UTC) and the instant PosadaOS recorded the event.
  provider_occurred_at timestamptz,
  recorded_at timestamptz not null default now(),
  -- Staff member whose explicit action sent an outbound message (future adapters only).
  sent_by uuid references auth.users (id),
  foreign key (thread_id, property_id, channel)
    references public.message_threads (id, property_id, channel),
  unique (property_id, channel, source_event_key),
  unique (thread_id, external_message_id),
  check ((direction = 'inbound' and delivery_state = 'received' and sent_by is null)
    or (direction = 'outbound' and delivery_state <> 'received' and sent_by is not null))
);
create index messages_thread_time on public.messages
  (thread_id, coalesce(provider_occurred_at, recorded_at), id);

create table public.message_drafts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  thread_id uuid not null,
  body text not null check (length(btrim(body)) between 1 and 10000),
  status text not null default 'active' check (status in ('active', 'discarded')),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid not null references auth.users (id),
  updated_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, property_id),
  foreign key (thread_id, property_id) references public.message_threads (id, property_id)
);
create unique index message_drafts_one_active on public.message_drafts (thread_id)
  where status = 'active';

create table public.message_send_attempts (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  thread_id uuid not null,
  draft_id uuid not null,
  draft_revision integer not null,
  channel text not null,
  -- P10 has no adapter: every attempt is honestly unavailable. Later adapters extend this
  -- through a coordinator migration together with the P13 outbox.
  outcome text not null check (outcome in ('channel_unavailable')),
  actor_id uuid not null references auth.users (id),
  attempted_at timestamptz not null default now(),
  foreign key (thread_id, property_id) references public.message_threads (id, property_id),
  foreign key (draft_id, property_id) references public.message_drafts (id, property_id)
);
create index message_send_attempts_thread on public.message_send_attempts (thread_id, attempted_at);

create table public.messaging_requests (
  property_id uuid not null references public.properties (id),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  request_hash text not null,
  result jsonb not null,
  actor_id uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (property_id, idempotency_key)
);

alter table public.message_threads enable row level security;
alter table public.messages enable row level security;
alter table public.message_drafts enable row level security;
alter table public.message_send_attempts enable row level security;
alter table public.messaging_requests enable row level security;
revoke all on public.message_threads, public.messages, public.message_drafts,
  public.message_send_attempts, public.messaging_requests from public, anon, authenticated;
grant select on public.message_threads, public.messages, public.message_drafts,
  public.message_send_attempts to authenticated;
create policy message_threads_select on public.message_threads for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));
create policy messages_select on public.messages for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));
create policy message_drafts_select on public.message_drafts for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));
create policy message_send_attempts_select on public.message_send_attempts for select to authenticated
  using ((select private.has_permission(property_id, 'messages.view')));

-- Link invariant, enforced for every writer: a linked stay must be a reservation of the same
-- property in which the linked guest is an active (not removed) reservation guest.
create function private.check_message_thread_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.reservation_id is not null and not exists (
      select 1 from public.reservation_guests rg
      where rg.reservation_id = new.reservation_id and rg.guest_id = new.guest_id
        and rg.property_id = new.property_id and rg.removed_at is null) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_guest_mismatch';
  end if;
  return new;
end;
$$;
create trigger message_threads_link_check
  before insert or update of guest_id, reservation_id on public.message_threads
  for each row execute function private.check_message_thread_link();

create function private.validate_thread_link(p_property_id uuid, p_guest_id uuid, p_reservation_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_guest_id is not null and not exists (
      select 1 from public.guests g where g.id = p_guest_id and g.property_id = p_property_id) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_invalid';
  end if;
  if p_reservation_id is not null and p_guest_id is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_required';
  end if;
  if p_reservation_id is not null and not exists (
      select 1 from public.reservations r where r.id = p_reservation_id and r.property_id = p_property_id) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_invalid';
  end if;
end;
$$;

-- Actions (all require messages.send and an idempotency key):
--   create_thread  {channel, guest_id, reservation_id?, subject?}
--   link_thread    {thread_id, expected_revision, guest_id?, reservation_id?}
--   save_draft     {thread_id, body, draft_id?, expected_revision?}   (no draft_id = new draft)
--   discard_draft  {draft_id, expected_revision}
--   request_send   {draft_id, expected_revision}
--     Records an explicit staff send attempt. No channel adapter exists, so the outcome is
--     always 'channel_unavailable': no message row, no delivery state, draft unchanged.
create function public.messaging_mutate(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_request public.messaging_requests%rowtype; v_result jsonb;
  v_thread public.message_threads%rowtype; v_draft public.message_drafts%rowtype;
  v_guest uuid; v_reservation uuid; v_body text; v_subject text; v_channel text;
  v_expected integer; v_attempt bigint;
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
    select * into v_thread from public.message_threads where id = v_draft.thread_id;
    insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome, actor_id)
      values (p_property_id, v_thread.id, v_draft.id, v_draft.revision, v_thread.channel, 'channel_unavailable', auth.uid())
      returning id into v_attempt;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.send_unavailable', 'message_draft', v_draft.id,
        jsonb_build_object('thread_id', v_thread.id, 'channel', v_thread.channel, 'attempt_id', v_attempt));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision,
      'outcome', 'channel_unavailable', 'channel', v_thread.channel, 'attempt_id', v_attempt);
  end if;

  insert into public.messaging_requests (property_id, idempotency_key, request_hash, result, actor_id)
    values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;
revoke all on function public.messaging_mutate(uuid, text, text, jsonb) from public, anon;
grant execute on function public.messaging_mutate(uuid, text, text, jsonb) to authenticated;
revoke all on function private.validate_thread_link(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.check_message_thread_link() from public, anon, authenticated;

-- PROPOSED intake seam for provider adapters / the P13 durable inbox (not implemented in P10:
-- no callback route, no worker). Privileged server-side callers only; never granted to
-- anon/authenticated. Inputs are validated/normalized against the documented inbound limits.
--
-- Idempotency, namespaced by channel:
--   * same (property, channel, source_event_key) and same normalized payload -> replay of the
--     same message (replayed=true); different payload -> PT409 event_key_reused.
--   * the same key on another channel is an independent event.
--   * a redelivery under a NEW event key of an already stored provider message (same thread and
--     external_message_id) with the same normalized payload -> replay of that message (one
--     message per provider message); different payload -> PT409 message_conflict.
-- A thread is found by (property, channel, external_conversation_id) or created UNLINKED: a
-- sender address never links a guest automatically, so an invalid/unknown sender cannot reach
-- another guest's thread, and a property's conversation never matches another property.
create function private.normalize_message_attachments(p_attachments jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_item jsonb; v_out jsonb := '[]'::jsonb; v_name text; v_type text; v_ref text; v_size jsonb;
begin
  if p_attachments is null then return '[]'::jsonb; end if;
  if jsonb_typeof(p_attachments) <> 'array' or jsonb_array_length(p_attachments) > 20 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'attachments_invalid'; end if;
  for v_item in select value from jsonb_array_elements(p_attachments) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'attachments_invalid'; end if;
    v_name := btrim(v_item->>'name');
    v_type := nullif(btrim(v_item->>'content_type'), '');
    v_ref := nullif(btrim(v_item->>'provider_ref'), '');
    v_size := v_item->'size_bytes';
    if v_name is null or length(v_name) not between 1 and 200
      or (v_item ? 'name' and jsonb_typeof(v_item->'name') <> 'string')
      or (v_type is not null and (jsonb_typeof(v_item->'content_type') <> 'string' or length(v_type) > 100))
      or (v_ref is not null and (jsonb_typeof(v_item->'provider_ref') <> 'string' or length(v_ref) > 300))
      or (v_size is not null and jsonb_typeof(v_size) <> 'null' and (jsonb_typeof(v_size) <> 'number'
        or (v_size::text)::numeric <> trunc((v_size::text)::numeric)
        or (v_size::text)::numeric not between 0 and 9007199254740991)) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'attachments_invalid'; end if;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('name', v_name,
      'content_type', v_type, 'provider_ref', v_ref,
      'size_bytes', case when jsonb_typeof(v_size) = 'number' then v_size end)));
  end loop;
  return v_out;
end;
$$;

create function private.ingest_message_event(
  p_property_id uuid, p_channel text, p_source_event_key text, p_external_conversation_id text,
  p_external_message_id text, p_body text, p_sender_display text default null,
  p_sender_address text default null, p_attachments jsonb default '[]'::jsonb,
  p_provider_occurred_at timestamptz default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_existing public.messages%rowtype; v_thread public.message_threads%rowtype; v_message uuid;
  v_body text := coalesce(p_body, ''); v_display text := nullif(btrim(p_sender_display), '');
  v_address text := nullif(btrim(p_sender_address), ''); v_attachments jsonb;
begin
  if not exists (select 1 from public.properties p where p.id = p_property_id) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'property_invalid'; end if;
  if p_channel is null or p_channel not in ('email', 'whatsapp', 'booking', 'expedia') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_invalid'; end if;
  if p_source_event_key is null or length(p_source_event_key) not between 8 and 300
    or p_external_conversation_id is null or length(p_external_conversation_id) not between 1 and 300 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid'; end if;
  if p_external_message_id is not null and length(p_external_message_id) not between 1 and 300 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'external_message_id_invalid'; end if;
  if length(v_body) > 20000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'body_too_long'; end if;
  if v_display is not null and length(v_display) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'sender_display_invalid'; end if;
  if v_address is not null and length(v_address) > 320 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'sender_address_invalid'; end if;
  v_attachments := private.normalize_message_attachments(p_attachments);
  if length(btrim(v_body)) = 0 and jsonb_array_length(v_attachments) = 0 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'body_required'; end if;

  v_hash := md5(jsonb_build_object('conversation', p_external_conversation_id,
    'message', p_external_message_id, 'body', v_body, 'sender_display', v_display,
    'sender_address', v_address, 'attachments', v_attachments,
    'occurred_at', p_provider_occurred_at)::text);
  perform pg_advisory_xact_lock(hashtextextended('messaging-event:' || p_property_id::text || ':'
    || p_channel || ':' || p_source_event_key, 0));
  select * into v_existing from public.messages
    where property_id = p_property_id and channel = p_channel and source_event_key = p_source_event_key;
  if found then
    if v_existing.source_event_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'event_key_reused'; end if;
    return jsonb_build_object('message_id', v_existing.id, 'thread_id', v_existing.thread_id, 'replayed', true);
  end if;

  insert into public.message_threads (property_id, channel, external_conversation_id)
    values (p_property_id, p_channel, p_external_conversation_id)
    on conflict (property_id, channel, external_conversation_id) do nothing;
  select * into v_thread from public.message_threads
    where property_id = p_property_id and channel = p_channel
      and external_conversation_id = p_external_conversation_id for update;

  if p_external_message_id is not null then
    select * into v_existing from public.messages
      where thread_id = v_thread.id and external_message_id = p_external_message_id;
    if found then
      if v_existing.source_event_hash <> v_hash then
        raise exception using errcode = 'PT409', message = 'message_conflict'; end if;
      return jsonb_build_object('message_id', v_existing.id, 'thread_id', v_thread.id, 'replayed', true);
    end if;
  end if;

  insert into public.messages (property_id, thread_id, channel, direction, body, sender_display, sender_address,
      attachments, external_message_id, source_event_key, source_event_hash, delivery_state, provider_occurred_at)
    values (p_property_id, v_thread.id, p_channel, 'inbound', v_body, v_display, v_address,
      v_attachments, p_external_message_id, p_source_event_key, v_hash, 'received', p_provider_occurred_at)
    returning id into v_message;
  update public.message_threads
    set last_message_at = greatest(coalesce(last_message_at, '-infinity'), coalesce(p_provider_occurred_at, now())),
        updated_at = now()
    where id = v_thread.id;
  return jsonb_build_object('message_id', v_message, 'thread_id', v_thread.id, 'replayed', false);
end;
$$;
revoke all on function private.ingest_message_event(uuid, text, text, text, text, text, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke all on function private.normalize_message_attachments(jsonb) from public, anon, authenticated;
