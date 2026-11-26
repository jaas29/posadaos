-- Canonical P06 migration: housekeeping/maintenance tasks and the approved shared readiness
-- seam. The original proposal remains separately preserved in docs/proposals/ for provenance.
--
-- Part A (P06-owned): operations_tasks, operations_task_events, operations_requests and
--   public.operations_mutate / public.list_operations_staff.
-- Part B (shared P04/coordinator-owned objects): room_readiness_records,
--   public.record_room_readiness, public.read_room_readiness and a replacement body for
--   private.room_readiness, revised to docs/decisions/P06-readiness-boundary.md
--   (effective_from local dates, as-of precedence, due-only turnover resolution, completed
--   cleaning task links). P06 never writes P04 tables except through this agreed function.
--   P06 never reads inventory_blocks: it uses the reservation module's listInventoryBlocks.
--
-- Policy stance: completing a cleaning task does NOT make a room ready. Marking a room
-- ready is a separate, explicit, reasoned action (record_room_readiness). Out-of-service
-- periods stay in the reservation module (set_inventory_block); a maintenance task never
-- blocks inventory by itself. Error contract as P01/P02: PT401/PT403/PT404/PT409
-- message=code; PT422 detail=reason.

-- ===========================================================================
-- Part A — P06 operations tasks
-- ===========================================================================
create table public.operations_tasks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  kind text not null check (kind in ('cleaning', 'maintenance')),
  room_id uuid,
  title text not null check (length(btrim(title)) between 1 and 200),
  details text check (details is null or length(details) <= 4000),
  -- Property-local date the work is planned for; optional.
  due_date date,
  status text not null default 'open' check (status in ('open', 'in_progress', 'done', 'cancelled')),
  assignee_membership_id uuid references public.memberships (id),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, property_id),
  foreign key (room_id, property_id) references public.rooms (id, property_id)
);
create index operations_tasks_board on public.operations_tasks (property_id, status, due_date);
create index operations_tasks_room on public.operations_tasks (room_id) where room_id is not null;

-- Append-only status/assignment history with UTC instants and actor.
create table public.operations_task_events (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  task_id uuid not null,
  action text not null check (action in ('created', 'assigned', 'started', 'completed', 'cancelled', 'reopened')),
  from_status text,
  to_status text not null,
  assignee_membership_id uuid,
  reason text check (reason is null or length(reason) <= 1000),
  actor_id uuid not null references auth.users (id),
  occurred_at timestamptz not null default now(),
  foreign key (task_id, property_id) references public.operations_tasks (id, property_id)
);
create index operations_task_events_task on public.operations_task_events (task_id, occurred_at, id);

create table public.operations_requests (
  property_id uuid not null references public.properties (id),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  request_hash text not null,
  result jsonb not null,
  actor_id uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (property_id, idempotency_key)
);

alter table public.operations_tasks enable row level security;
alter table public.operations_task_events enable row level security;
alter table public.operations_requests enable row level security;
revoke all on public.operations_tasks, public.operations_task_events, public.operations_requests
  from public, anon, authenticated;
grant select on public.operations_tasks, public.operations_task_events to authenticated;
create policy operations_tasks_select on public.operations_tasks for select to authenticated
  using ((select private.has_permission(property_id, 'operations.manage')));
create policy operations_task_events_select on public.operations_task_events for select to authenticated
  using ((select private.has_permission(property_id, 'operations.manage')));

create function private.authorize_operations(p_property_id uuid, p_key text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'operations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_key is null or length(p_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
end;
$$;

-- Staff who may be assigned operations work (display names only; no emails).
create function public.list_operations_staff(p_property_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'operations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('membership_id', m.id, 'display_name', m.display_name,
      'role', m.role) order by m.display_name, m.id)
    from public.memberships m where m.property_id = p_property_id and m.active
      and (exists (select 1 from public.role_permissions rp where rp.role = m.role and rp.permission = 'operations.manage')
        or exists (select 1 from public.membership_grants g where g.membership_id = m.id and g.permission = 'operations.manage'))),
    '[]'::jsonb);
end;
$$;

-- Actions: create | assign | start | complete | cancel | reopen.
-- create payload: {kind, room_id?, title, details?, due_date?, assignee_membership_id?}
-- others payload: {task_id, expected_revision, assignee_membership_id? (assign), reason? }
-- cancel and reopen require a reason. Completing a cleaning task never changes readiness.
create function public.operations_mutate(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_request public.operations_requests%rowtype; v_result jsonb;
  v_task public.operations_tasks%rowtype; v_from text; v_to text; v_assignee uuid;
  v_reason text := nullif(btrim(p_payload->>'reason'), ''); v_title text; v_details text; v_kind text;
begin
  perform private.authorize_operations(p_property_id, p_idempotency_key);
  if p_action is null or p_action not in ('create', 'assign', 'start', 'complete', 'cancel', 'reopen')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid'; end if;
  if v_reason is not null and length(v_reason) > 1000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
  v_hash := md5(jsonb_build_object('action', p_action, 'payload', p_payload)::text);
  perform pg_advisory_xact_lock(hashtextextended('operations-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.operations_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;

  if p_payload ? 'assignee_membership_id' and p_payload->>'assignee_membership_id' is not null then
    v_assignee := (p_payload->>'assignee_membership_id')::uuid;
    if not exists (select 1 from public.memberships m where m.id = v_assignee and m.property_id = p_property_id and m.active
        and (exists (select 1 from public.role_permissions rp where rp.role = m.role and rp.permission = 'operations.manage')
          or exists (select 1 from public.membership_grants g where g.membership_id = m.id and g.permission = 'operations.manage'))) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'assignee_invalid'; end if;
  end if;

  if p_action = 'create' then
    v_kind := p_payload->>'kind';
    v_title := nullif(btrim(p_payload->>'title'), '');
    v_details := nullif(btrim(p_payload->>'details'), '');
    if v_kind is null or v_kind not in ('cleaning', 'maintenance') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'kind_invalid'; end if;
    if v_title is null or length(v_title) > 200 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'title_invalid'; end if;
    if v_details is not null and length(v_details) > 4000 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'details_too_long'; end if;
    if p_payload->>'room_id' is not null and not exists (select 1 from public.rooms
        where id = (p_payload->>'room_id')::uuid and property_id = p_property_id) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid'; end if;
    if v_kind = 'cleaning' and p_payload->>'room_id' is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_required'; end if;
    insert into public.operations_tasks (property_id, kind, room_id, title, details, due_date,
      assignee_membership_id, created_by)
    values (p_property_id, v_kind, (p_payload->>'room_id')::uuid, v_title, v_details,
      (p_payload->>'due_date')::date, v_assignee, auth.uid())
    returning * into v_task;
    v_from := null; v_to := 'open';
    insert into public.operations_task_events (property_id, task_id, action, from_status, to_status,
      assignee_membership_id, reason, actor_id)
    values (p_property_id, v_task.id, 'created', null, 'open', v_assignee, v_reason, auth.uid());
  else
    select * into v_task from public.operations_tasks
      where id = (p_payload->>'task_id')::uuid and property_id = p_property_id for update;
    if not found then raise exception using errcode = 'PT404', message = 'task_not_found'; end if;
    if p_payload->>'expected_revision' is null
      or v_task.revision <> (p_payload->>'expected_revision')::integer then
      raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
    v_from := v_task.status;
    v_to := case p_action
      when 'assign' then v_task.status
      when 'start' then 'in_progress'
      when 'complete' then 'done'
      when 'cancel' then 'cancelled'
      when 'reopen' then 'open' end;
    if (p_action in ('assign', 'start', 'complete', 'cancel') and v_task.status in ('done', 'cancelled'))
      or (p_action = 'start' and v_task.status <> 'open')
      or (p_action = 'reopen' and v_task.status not in ('done', 'cancelled')) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid'; end if;
    if p_action in ('cancel', 'reopen') and v_reason is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required'; end if;
    if p_action = 'assign' and not (p_payload ? 'assignee_membership_id') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'assignee_invalid'; end if;
    update public.operations_tasks set status = v_to,
      assignee_membership_id = case when p_action = 'assign' then v_assignee else assignee_membership_id end,
      revision = revision + 1, updated_at = now()
    where id = v_task.id returning * into v_task;
    insert into public.operations_task_events (property_id, task_id, action, from_status, to_status,
      assignee_membership_id, reason, actor_id)
    values (p_property_id, v_task.id, case p_action when 'assign' then 'assigned' when 'start' then 'started'
        when 'complete' then 'completed' when 'cancel' then 'cancelled' else 'reopened' end,
      v_from, v_to, v_task.assignee_membership_id, v_reason, auth.uid());
  end if;

  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'operations.' || p_action, 'operations_task', v_task.id,
    jsonb_build_object('from', v_from, 'to', v_to, 'reason', v_reason));
  v_result := jsonb_build_object('task_id', v_task.id, 'status', v_task.status,
    'revision', v_task.revision, 'replayed', false);
  insert into public.operations_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

revoke all on function private.authorize_operations(uuid, text) from public, anon, authenticated;
revoke all on function public.operations_mutate(uuid, text, text, jsonb),
  public.list_operations_staff(uuid) from public, anon;
grant execute on function public.operations_mutate(uuid, text, text, jsonb),
  public.list_operations_staff(uuid) to authenticated;

-- ===========================================================================
-- Part B — shared readiness seam (P04 objects; coordinator-owned canonicalization)
-- ===========================================================================
-- Explicit room-readiness records. Only 'clean' (ready for the next guest) and 'dirty'.
-- effective_from is the property-local date of the decision; later records never rewrite
-- earlier nights.
create table public.room_readiness_records (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  room_id uuid not null,
  state text not null check (state in ('clean', 'dirty')),
  effective_from date not null,
  task_id uuid,
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  recorded_by uuid not null references auth.users (id),
  recorded_at timestamptz not null default now(),
  foreign key (room_id, property_id) references public.rooms (id, property_id),
  foreign key (task_id, property_id) references public.operations_tasks (id, property_id)
);
create index room_readiness_records_room
  on public.room_readiness_records (room_id, effective_from desc, recorded_at desc, id desc);
alter table public.room_readiness_records enable row level security;
revoke all on public.room_readiness_records from public, anon, authenticated;
grant select on public.room_readiness_records to authenticated;
create policy room_readiness_records_select on public.room_readiness_records for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

-- Replacement body (same signature). As of local night N: active out-of-service block;
-- open turnover need with needed_from <= N -> dirty; latest explicit record effective by N;
-- otherwise unknown.
create or replace function private.room_readiness(p_property_id uuid, p_room_id uuid, p_night date)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.inventory_blocks b where b.property_id = p_property_id
      and b.room_id = p_room_id and b.released_at is null and b.nights @> p_night) then 'out_of_service'
    when exists (select 1 from public.room_turnover_needs t where t.property_id = p_property_id
      and t.room_id = p_room_id and t.resolved_at is null and t.needed_from <= p_night) then 'dirty'
    else coalesce((select r.state from public.room_readiness_records r
      where r.property_id = p_property_id and r.room_id = p_room_id and r.effective_from <= p_night
      order by r.effective_from desc, r.recorded_at desc, r.id desc limit 1), 'unknown')
  end;
$$;

-- Explicit staff decision about a room, effective from the property's local today. 'clean'
-- resolves only this room's open turnover needs already due (needed_from <= local today; P04
-- rows, only through this function); 'dirty' resolves none. Neither releases a block.
-- A linked task must be a completed cleaning task of the same property and room.
-- Replays resolve once.
create function public.record_room_readiness(
  p_property_id uuid, p_room_id uuid, p_state text, p_idempotency_key text, p_reason text,
  p_task_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_hash text; v_request public.operations_requests%rowtype; v_result jsonb; v_id bigint;
  v_resolved integer := 0; v_today date;
begin
  perform private.authorize_operations(p_property_id, p_idempotency_key);
  if p_state is null or p_state not in ('clean', 'dirty') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'readiness_invalid'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 1 and 1000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required'; end if;
  v_hash := md5(jsonb_build_object('action', 'record_room_readiness', 'room_id', p_room_id, 'state', p_state,
    'reason', p_reason, 'task_id', p_task_id)::text);
  perform pg_advisory_xact_lock(hashtextextended('operations-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.operations_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id and property_id = p_property_id) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid'; end if;
  if p_task_id is not null and not exists (select 1 from public.operations_tasks
      where id = p_task_id and property_id = p_property_id and room_id = p_room_id
        and kind = 'cleaning' and status = 'done') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'task_invalid'; end if;
  v_today := private.local_today(p_property_id);
  if p_state = 'clean' then
    update public.room_turnover_needs set resolved_at = now(), resolved_by = auth.uid()
      where property_id = p_property_id and room_id = p_room_id and resolved_at is null
        and needed_from <= v_today;
    get diagnostics v_resolved = row_count;
  end if;
  insert into public.room_readiness_records (property_id, room_id, state, effective_from, task_id, reason, recorded_by)
  values (p_property_id, p_room_id, p_state, v_today, p_task_id, btrim(p_reason), auth.uid()) returning id into v_id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'operations.room_' || p_state, 'room', p_room_id,
    jsonb_build_object('reason', p_reason, 'task_id', p_task_id, 'turnover_needs_resolved', v_resolved));
  v_result := jsonb_build_object('room_id', p_room_id, 'state', p_state, 'record_id', v_id,
    'effective_from', v_today, 'turnover_needs_resolved', v_resolved, 'replayed', false);
  insert into public.operations_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
end;
$$;

-- Pure, property-scoped per-room readiness as of a local night (no locks, no writes).
create function public.read_room_readiness(p_property_id uuid, p_night date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_night is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'night_invalid'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'room_id', x.id,
      'readiness', private.room_readiness(p_property_id, x.id, p_night),
      'open_turnover_needs', (select count(*) from public.room_turnover_needs t
        where t.property_id = p_property_id and t.room_id = x.id and t.resolved_at is null
          and t.needed_from <= p_night),
      'last_record', (select jsonb_build_object('state', r.state, 'reason', r.reason,
          'effective_from', r.effective_from, 'recorded_at', r.recorded_at, 'task_id', r.task_id)
        from public.room_readiness_records r
        where r.property_id = p_property_id and r.room_id = x.id and r.effective_from <= p_night
        order by r.effective_from desc, r.recorded_at desc, r.id desc limit 1)) order by x.sort_order, x.code)
    from public.rooms x where x.property_id = p_property_id and x.active), '[]'::jsonb);
end;
$$;

revoke all on function public.record_room_readiness(uuid, uuid, text, text, text, uuid),
  public.read_room_readiness(uuid, date) from public, anon;
grant execute on function public.record_room_readiness(uuid, uuid, text, text, text, uuid),
  public.read_room_readiness(uuid, date) to authenticated;
