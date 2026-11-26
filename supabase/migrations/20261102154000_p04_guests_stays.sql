-- P04 canonical migration: guests, reservation guests and stay lifecycle.
-- Coordinator-owned schema migration derived from the worker-reviewed proposal.
--
-- Seams for other modules (bodies are placeholders the owners replace, signatures stable):
--   private.room_readiness(property, room, night) -> 'out_of_service'|'dirty'|'unknown'|'clean'
--     P06 replaces the 'unknown' fallback with recorded housekeeping state.
--   private.finance_reservation_summary(property, reservation) -> P07-owned, frozen:
--     {reservation_id, folios:[{folio_id,currency,balance_minor:string,revision}], unreconciled}
--     positive balance = owed by the guest. Missing/NULL/unreconciled = unknown: checkout is
--     refused with no override and never treated as zero.
-- Error contract (as P01/P02): PT401/PT403/PT404/PT409 message=code / PT422 detail=reason.

-- ---------------------------------------------------------------------------
-- Guest profile
-- ---------------------------------------------------------------------------
alter table public.guests
  add column notes text check (notes is null or length(notes) <= 4000),
  -- Origin of the record; NULL for P01/P02 rows (created with their first reservation).
  add column source public.reservation_source,
  add column source_reference text check (source_reference is null or length(source_reference) <= 200),
  add column revision integer not null default 1 check (revision >= 1),
  add column updated_at timestamptz not null default now();

-- Reservation guests: primary plus additional occupants. Removal keeps the row.
create table public.reservation_guests (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  reservation_id uuid not null,
  guest_id uuid not null,
  role text not null check (role in ('primary', 'additional')),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references auth.users (id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  foreign key (guest_id, property_id) references public.guests (id, property_id)
);
create unique index reservation_guests_active
  on public.reservation_guests (reservation_id, guest_id) where removed_at is null;
create unique index reservation_guests_one_primary
  on public.reservation_guests (reservation_id) where removed_at is null and role = 'primary';
create index reservation_guests_guest on public.reservation_guests (guest_id);

insert into public.reservation_guests (property_id, reservation_id, guest_id, role, created_by, created_at)
select property_id, id, primary_guest_id, 'primary', created_by, created_at from public.reservations;

-- Every new reservation (create_booking, imports later) links its primary guest.
create function private.link_primary_guest() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.reservation_guests (property_id, reservation_id, guest_id, role, created_by, created_at)
  values (new.property_id, new.id, new.primary_guest_id, 'primary', new.created_by, new.created_at);
  return new;
end;
$$;
create trigger reservations_link_primary_guest after insert on public.reservations
  for each row execute function private.link_primary_guest();

-- ---------------------------------------------------------------------------
-- Stay lifecycle evidence
-- ---------------------------------------------------------------------------
create table public.stay_events (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  reservation_id uuid not null,
  action text not null check (action in ('check_in', 'check_out')),
  local_date date not null,
  decisions jsonb not null default '{}'::jsonb,
  reason text check (reason is null or length(reason) <= 1000),
  actor_id uuid not null references auth.users (id),
  occurred_at timestamptz not null default now(),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
);
create index stay_events_reservation on public.stay_events (reservation_id, occurred_at);

-- Minimal cross-module foundation for P06: one turnover need per room left at checkout.
-- P06 resolves it; until then the room's readiness is 'dirty'.
create table public.room_turnover_needs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  room_id uuid not null,
  reservation_id uuid not null,
  stay_item_id uuid not null,
  needed_from date not null,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id),
  unique (stay_item_id, room_id),
  foreign key (room_id, property_id) references public.rooms (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  foreign key (stay_item_id, property_id) references public.stay_items (id, property_id)
);
create index room_turnover_needs_open on public.room_turnover_needs (property_id, room_id)
  where resolved_at is null;

alter table public.reservation_guests enable row level security;
alter table public.stay_events enable row level security;
alter table public.room_turnover_needs enable row level security;
revoke all on public.reservation_guests, public.stay_events, public.room_turnover_needs
  from public, anon, authenticated;
grant select on public.reservation_guests, public.stay_events, public.room_turnover_needs
  to authenticated;
create policy reservation_guests_select on public.reservation_guests for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy stay_events_select on public.stay_events for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy room_turnover_needs_select on public.room_turnover_needs for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

-- Settlement override is owner-only by default; reception needs an explicit grant.
insert into public.role_permissions (role, permission) values ('owner', 'finance.settlement_override')
  on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Seams
-- ---------------------------------------------------------------------------
create function private.room_readiness(p_property_id uuid, p_room_id uuid, p_night date)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.inventory_blocks b where b.property_id = p_property_id
      and b.room_id = p_room_id and b.released_at is null and b.nights @> p_night) then 'out_of_service'
    when exists (select 1 from public.room_turnover_needs t where t.property_id = p_property_id
      and t.room_id = p_room_id and t.resolved_at is null and t.needed_from <= p_night) then 'dirty'
    -- No housekeeping record exists before P06: readiness is unknown, never assumed clean.
    else 'unknown'
  end;
$$;

-- Interprets the P07 summary inside transition_stay only (the helper may lock; public reads use
-- the pure FinanceReadService instead). NULL/missing/unreconciled = unknown, never zero.
create function private.checkout_finance(p_property_id uuid, p_reservation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_summary jsonb; v_unreconciled jsonb; v_known boolean;
begin
  begin
    v_summary := private.finance_reservation_summary(p_property_id, p_reservation_id);
  exception when undefined_function then
    v_summary := null;  -- P07 not integrated in this database.
  end;
  v_unreconciled := v_summary->'unreconciled';
  -- Only an explicit JSON false is reconciled; missing, null, true and any other type are unknown.
  v_known := v_summary is not null and jsonb_typeof(v_summary->'folios') = 'array'
    and v_unreconciled is not distinct from 'false'::jsonb;
  if not v_known then
    return jsonb_build_object('settlement', 'unknown', 'folios', coalesce(v_summary->'folios', 'null'::jsonb),
      'unreconciled', v_unreconciled);
  end if;
  return jsonb_build_object('folios', v_summary->'folios', 'settlement', case
    when exists (select 1 from jsonb_array_elements(v_summary->'folios') f where (f->>'balance_minor')::numeric > 0) then 'outstanding'
    when exists (select 1 from jsonb_array_elements(v_summary->'folios') f where (f->>'balance_minor')::numeric < 0) then 'credit'
    else 'settled' end);
end;
$$;

create function private.local_today(p_property_id uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone timezone)::date from public.properties where id = p_property_id;
$$;

-- ---------------------------------------------------------------------------
-- Guests
-- ---------------------------------------------------------------------------
create function private.validated_guest(p_guest jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_name text := nullif(btrim(p_guest->>'full_name'), '');
  v_email text := nullif(lower(btrim(p_guest->>'email')), '');
  v_phone text := nullif(btrim(p_guest->>'phone'), '');
  v_notes text := nullif(btrim(p_guest->>'notes'), '');
begin
  if jsonb_typeof(p_guest) is distinct from 'object' or v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required'; end if;
  if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_email_invalid'; end if;
  if v_phone is not null and length(v_phone) > 40 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_phone_invalid'; end if;
  if v_notes is not null and length(v_notes) > 4000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'notes_too_long'; end if;
  return jsonb_build_object('full_name', v_name, 'email', v_email, 'phone', v_phone, 'notes', v_notes);
end;
$$;

-- Always creates a new person: guests are never merged by name or email.
create function public.create_guest(p_property_id uuid, p_idempotency_key text, p_guest jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_hash text; v_result jsonb; v_guest jsonb; v_id uuid;
begin
  perform private.authorize_inventory(p_property_id, p_idempotency_key);
  v_hash := md5(jsonb_build_object('action', 'create_guest', 'guest', p_guest)::text);
  v_result := private.replay_request(p_property_id, p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  v_guest := private.validated_guest(p_guest);
  insert into public.guests (property_id, full_name, email, phone, notes, source)
  values (p_property_id, v_guest->>'full_name', v_guest->>'email', v_guest->>'phone', v_guest->>'notes', 'direct')
  returning id into v_id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'guest.created', 'guest', v_id, jsonb_build_object('after', v_guest));
  v_result := jsonb_build_object('guest_id', v_id, 'revision', 1, 'replayed', false);
  insert into public.reservation_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
end;
$$;

-- Edits contact/notes only. Source/source_reference and reservation history are untouched;
-- the audit event keeps the previous values.
create function public.update_guest(
  p_property_id uuid, p_guest_id uuid, p_expected_revision integer,
  p_idempotency_key text, p_reason text, p_guest jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_hash text; v_result jsonb; v_guest jsonb; v_before public.guests%rowtype;
begin
  perform private.authorize_inventory(p_property_id, p_idempotency_key, p_reason);
  if p_reason is null or p_expected_revision is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
  v_hash := md5(jsonb_build_object('action', 'update_guest', 'guest_id', p_guest_id,
    'expected_revision', p_expected_revision, 'reason', p_reason, 'guest', p_guest)::text);
  v_result := private.replay_request(p_property_id, p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  select * into v_before from public.guests where id = p_guest_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'guest_not_found'; end if;
  if v_before.revision <> p_expected_revision then
    raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  v_guest := private.validated_guest(p_guest);
  update public.guests set full_name = v_guest->>'full_name', email = v_guest->>'email',
    phone = v_guest->>'phone', notes = v_guest->>'notes', revision = revision + 1, updated_at = now()
  where id = p_guest_id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'guest.updated', 'guest', p_guest_id, jsonb_build_object(
    'reason', p_reason,
    'before', jsonb_build_object('full_name', v_before.full_name, 'email', v_before.email,
      'phone', v_before.phone, 'notes', v_before.notes),
    'after', v_guest));
  v_result := jsonb_build_object('guest_id', p_guest_id, 'revision', v_before.revision + 1, 'replayed', false);
  insert into public.reservation_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
end;
$$;

-- Adds or removes an additional guest. Linking an already-linked guest is a no-op
-- (no duplicate row, no revision change). The primary guest cannot be unlinked here.
create function public.set_reservation_guest(
  p_property_id uuid, p_reservation_id uuid, p_expected_revision integer,
  p_idempotency_key text, p_reason text, p_guest_id uuid, p_linked boolean
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_hash text; v_result jsonb; v_reservation public.reservations%rowtype;
  v_link public.reservation_guests%rowtype; v_changed boolean := false;
begin
  perform private.authorize_inventory(p_property_id, p_idempotency_key, p_reason);
  if p_reason is null or p_expected_revision is null or p_linked is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
  v_hash := md5(jsonb_build_object('action', 'set_reservation_guest', 'reservation_id', p_reservation_id,
    'expected_revision', p_expected_revision, 'reason', p_reason, 'guest_id', p_guest_id,
    'linked', p_linked)::text);
  v_result := private.replay_request(p_property_id, p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  select * into v_reservation from public.reservations
    where id = p_reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  if v_reservation.revision <> p_expected_revision then
    raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  if not exists (select 1 from public.guests where id = p_guest_id and property_id = p_property_id) then
    raise exception using errcode = 'PT404', message = 'guest_not_found'; end if;
  select * into v_link from public.reservation_guests
    where reservation_id = p_reservation_id and guest_id = p_guest_id and removed_at is null;
  if p_linked and v_link.id is null then
    insert into public.reservation_guests (property_id, reservation_id, guest_id, role, created_by)
    values (p_property_id, p_reservation_id, p_guest_id, 'additional', auth.uid());
    v_changed := true;
  elsif not p_linked and v_link.id is not null then
    if v_link.role = 'primary' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'primary_guest_required'; end if;
    update public.reservation_guests set removed_at = now(), removed_by = auth.uid() where id = v_link.id;
    v_changed := true;
  end if;
  if v_changed then
    update public.reservations set revision = revision + 1, updated_at = now() where id = p_reservation_id;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), case when p_linked then 'reservation.guest_linked'
      else 'reservation.guest_unlinked' end, 'reservation', p_reservation_id,
      jsonb_build_object('reason', p_reason, 'guest_id', p_guest_id));
  end if;
  v_result := jsonb_build_object('reservation_id', p_reservation_id,
    'revision', v_reservation.revision + case when v_changed then 1 else 0 end,
    'changed', v_changed, 'replayed', false);
  insert into public.reservation_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
end;
$$;

-- Literal substring search (strpos) over guest name/contact/source reference and the code or
-- source reference of reservations the guest is linked to.
create function public.search_guests(p_property_id uuid, p_query text, p_limit integer default 25)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_q text := lower(btrim(coalesce(p_query, ''))); v_ids jsonb; v_count integer;
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if length(v_q) not between 2 and 200 or p_limit is null or p_limit not between 1 and 100 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'search_invalid'; end if;
  select coalesce(jsonb_agg(q.id order by q.full_name, q.id), '[]'::jsonb), count(*) into v_ids, v_count
  from (
    select g.id, g.full_name from public.guests g
    where g.property_id = p_property_id and (
      strpos(lower(g.full_name), v_q) > 0 or strpos(lower(coalesce(g.email, '')), v_q) > 0
      or strpos(lower(coalesce(g.phone, '')), v_q) > 0
      or strpos(lower(coalesce(g.source_reference, '')), v_q) > 0
      or exists (select 1 from public.reservation_guests rg join public.reservations r on r.id = rg.reservation_id
        where rg.guest_id = g.id and rg.removed_at is null
          and (strpos(lower(r.code), v_q) > 0 or strpos(lower(coalesce(r.source_reference, '')), v_q) > 0)))
    order by g.full_name, g.id limit p_limit + 1
  ) q;
  return jsonb_build_object('ids', v_ids, 'has_more', v_count > p_limit);
end;
$$;

-- ---------------------------------------------------------------------------
-- Stay status read and check-in/check-out
-- ---------------------------------------------------------------------------
-- Rooms occupied on a local night (current assignment segments) for a reservation.
create function private.stay_rooms(p_reservation_id uuid, p_night date)
returns table (stay_item_id uuid, room_id uuid)
language sql stable security definer set search_path = '' as $$
  select s.id, a.room_id from public.stay_items s
  join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null and a.nights @> p_night
  where s.reservation_id = p_reservation_id and s.removed_at is null;
$$;

create function public.read_stay_status(p_property_id uuid, p_reservation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_today date; v_night date;
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if not exists (select 1 from public.reservations where id = p_reservation_id and property_id = p_property_id) then
    raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  v_today := private.local_today(p_property_id);
  -- Readiness is evaluated for the first night the guest would sleep from today on.
  select greatest(v_today, min(arrival)) into v_night from public.stay_items
    where reservation_id = p_reservation_id and removed_at is null;
  return jsonb_build_object(
    'today', v_today,
    'night', v_night,
    'unassigned_items', (select count(distinct s.id) from public.stay_items s
      join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
      where s.reservation_id = p_reservation_id and s.removed_at is null and a.room_id is null),
    'rooms', coalesce((select jsonb_agg(jsonb_build_object('stay_item_id', r.stay_item_id, 'room_id', r.room_id,
      'readiness', case when r.room_id is null then null else private.room_readiness(p_property_id, r.room_id, v_night) end)
      order by r.stay_item_id) from private.stay_rooms(p_reservation_id, v_night) r), '[]'::jsonb),
    'can_override_settlement', private.has_permission(p_property_id, 'finance.settlement_override'));
end;
$$;

-- p_decisions: {"readiness": {"<room_id>": "accept"}, "settlement": "override"|"acknowledge_credit",
--   "folio_revisions": {"<folio_id>": revision}}. Any readiness/settlement decision requires a reason;
-- an override of a known positive balance also requires finance.settlement_override. Unknown or
-- unreconciled finance cannot be overridden. Checkout compares the folio revisions staff saw.
create function public.transition_stay(
  p_property_id uuid, p_reservation_id uuid, p_action text, p_expected_revision integer,
  p_idempotency_key text, p_reason text default null, p_decisions jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_result jsonb; v_reservation public.reservations%rowtype; v_before jsonb;
  v_today date; v_first date; v_last date; v_room record; v_pending jsonb := '[]'::jsonb;
  v_finance jsonb; v_settlement text; v_decision text; v_seen jsonb;
begin
  perform private.authorize_inventory(p_property_id, p_idempotency_key, p_reason);
  if p_action is null or p_action not in ('check_in', 'check_out') or p_expected_revision is null
    or jsonb_typeof(coalesce(p_decisions, '{}'::jsonb)) <> 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'mutation_invalid'; end if;
  p_decisions := coalesce(p_decisions, '{}'::jsonb);
  v_hash := md5(jsonb_build_object('action', p_action, 'reservation_id', p_reservation_id,
    'expected_revision', p_expected_revision, 'reason', p_reason, 'decisions', p_decisions)::text);
  v_result := private.replay_request(p_property_id, p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  if exists (select 1 from public.reservations where property_id = p_property_id and idempotency_key = p_idempotency_key) then
    raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
  select * into v_reservation from public.reservations
    where id = p_reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  if v_reservation.revision <> p_expected_revision then
    raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  if (p_decisions ? 'readiness' or p_decisions ? 'settlement') and p_reason is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'decision_reason_required'; end if;

  v_today := private.local_today(p_property_id);
  select min(arrival), max(departure) into v_first, v_last from public.stay_items
    where reservation_id = p_reservation_id and removed_at is null;
  v_before := private.reservation_snapshot(p_reservation_id);

  if p_action = 'check_in' then
    if v_reservation.status = 'in_house' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'already_checked_in'; end if;
    if v_reservation.status <> 'confirmed' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid'; end if;
    if v_today < v_first then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'check_in_too_early'; end if;
    if v_today >= v_last then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'check_in_after_departure'; end if;
    if exists (select 1 from public.stay_items s join public.room_assignments a
        on a.stay_item_id = s.id and a.released_at is null
      where s.reservation_id = p_reservation_id and s.removed_at is null and a.room_id is null) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'assignment_incomplete'; end if;
    for v_room in select r.room_id, private.room_readiness(p_property_id, r.room_id, v_today) readiness
      from private.stay_rooms(p_reservation_id, v_today) r loop
      if v_room.readiness = 'out_of_service' then
        raise exception using errcode = 'PT409', message = 'room_out_of_service',
          detail = jsonb_build_array(jsonb_build_object('room_id', v_room.room_id))::text; end if;
      if v_room.readiness <> 'clean'
        and coalesce(p_decisions->'readiness'->>(v_room.room_id::text), '') <> 'accept' then
        v_pending := v_pending || jsonb_build_object('room_id', v_room.room_id, 'readiness', v_room.readiness);
      end if;
    end loop;
    if jsonb_array_length(v_pending) > 0 then
      raise exception using errcode = 'PT409', message = 'readiness_decision_required', detail = v_pending::text; end if;
    update public.reservations set status = 'in_house' where id = p_reservation_id;
  else
    if v_reservation.status = 'checked_out' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'already_checked_out'; end if;
    if v_reservation.status <> 'in_house' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid'; end if;
    -- Early departure needs a date change first so the remaining nights are released.
    if v_today < v_last then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'early_departure_unsupported'; end if;
    -- Lock order: property/inventory (authorize) -> reservation row -> finance read.
    v_finance := private.checkout_finance(p_property_id, p_reservation_id);
    v_settlement := v_finance->>'settlement';
    if v_settlement = 'unknown' then
      raise exception using errcode = 'PT409', message = 'finance_unavailable', detail = v_finance::text; end if;
    v_seen := coalesce(p_decisions->'folio_revisions', '{}'::jsonb);
    if exists (select 1 from jsonb_array_elements(v_finance->'folios') f
        where v_seen->>(f->>'folio_id') is distinct from f->>'revision')
      or (select count(*) from jsonb_object_keys(v_seen)) <> jsonb_array_length(v_finance->'folios') then
      raise exception using errcode = 'PT409', message = 'finance_changed', detail = v_finance::text; end if;
    v_decision := p_decisions->>'settlement';
    if v_settlement = 'outstanding' then
      if v_decision is distinct from 'override' then
        raise exception using errcode = 'PT409', message = 'settlement_required', detail = v_finance::text; end if;
      if not private.has_permission(p_property_id, 'finance.settlement_override') then
        raise exception using errcode = 'PT403', message = 'settlement_override_denied'; end if;
    elsif v_settlement = 'credit' and v_decision is distinct from 'acknowledge_credit' then
      raise exception using errcode = 'PT409', message = 'settlement_required', detail = v_finance::text;
    elsif v_settlement = 'settled' and v_decision is not null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'settlement_decision_invalid';
    end if;
    p_decisions := p_decisions || jsonb_build_object('settlement_state', v_settlement, 'folios', v_finance->'folios');
    update public.reservations set status = 'checked_out' where id = p_reservation_id;
    -- The room the guest leaves from on the last night needs turnover; never duplicated.
    insert into public.room_turnover_needs (property_id, room_id, reservation_id, stay_item_id, needed_from, created_by)
    select p_property_id, a.room_id, p_reservation_id, s.id, v_today, auth.uid()
    from public.stay_items s join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
    where s.reservation_id = p_reservation_id and s.removed_at is null and a.room_id is not null
      and a.nights @> (s.departure - 1)
    on conflict (stay_item_id, room_id) do nothing;
  end if;

  update public.reservations set revision = revision + 1, updated_at = now() where id = p_reservation_id;
  insert into public.stay_events (property_id, reservation_id, action, local_date, decisions, reason, actor_id)
  values (p_property_id, p_reservation_id, p_action, v_today, p_decisions, p_reason, auth.uid());
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'reservation.' || p_action, 'reservation', p_reservation_id,
    jsonb_build_object('reason', p_reason, 'decisions', p_decisions, 'before', v_before,
      'after', private.reservation_snapshot(p_reservation_id)));
  v_result := jsonb_build_object('reservation_id', p_reservation_id, 'revision', v_reservation.revision + 1,
    'status', case when p_action = 'check_in' then 'in_house' else 'checked_out' end, 'replayed', false);
  insert into public.reservation_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
end;
$$;

revoke all on function private.link_primary_guest(), private.room_readiness(uuid, uuid, date),
  private.checkout_finance(uuid, uuid), private.local_today(uuid), private.validated_guest(jsonb),
  private.stay_rooms(uuid, date) from public, anon, authenticated;
revoke all on function public.create_guest(uuid, text, jsonb),
  public.update_guest(uuid, uuid, integer, text, text, jsonb),
  public.set_reservation_guest(uuid, uuid, integer, text, text, uuid, boolean),
  public.search_guests(uuid, text, integer), public.read_stay_status(uuid, uuid),
  public.transition_stay(uuid, uuid, text, integer, text, text, jsonb) from public, anon;
grant execute on function public.create_guest(uuid, text, jsonb),
  public.update_guest(uuid, uuid, integer, text, text, jsonb),
  public.set_reservation_guest(uuid, uuid, integer, text, text, uuid, boolean),
  public.search_guests(uuid, text, integer), public.read_stay_status(uuid, uuid),
  public.transition_stay(uuid, uuid, text, integer, text, text, jsonb) to authenticated;
