-- Cloudbeds companion mode: a READ-ONLY copy of reservations pulled when staff press
-- "Sincronizar con Cloudbeds". Cloudbeds stays the system of record, so these rows never touch
-- PosadaOS inventory, folios or reservations. Stores only what reception needs on screen, not
-- raw payloads or contact details. One row per booked room. No secret is stored here.
create table public.cloudbeds_reservations (
  property_id uuid not null references public.properties(id) on delete cascade,
  cloudbeds_id text not null check (length(cloudbeds_id) between 1 and 100),
  sub_reservation_id text not null default '' check (length(sub_reservation_id) <= 100),
  guest_name text not null check (length(guest_name) <= 300),
  status text not null check (status in
    ('not_confirmed', 'confirmed', 'canceled', 'checked_in', 'checked_out', 'no_show')),
  arrival date not null,
  departure date not null,
  adults integer not null default 0 check (adults between 0 and 100),
  children integer not null default 0 check (children between 0 and 100),
  room_type_name text check (length(room_type_name) <= 200),
  room_name text check (length(room_name) <= 200),
  room_canceled boolean not null default false,
  source_name text check (length(source_name) <= 200),
  balance_minor bigint not null default 0,
  date_modified timestamptz not null,
  synced_at timestamptz not null default now(),
  primary key (property_id, cloudbeds_id, sub_reservation_id),
  check (departure > arrival)
);
create index cloudbeds_reservations_dates on public.cloudbeds_reservations (property_id, arrival, departure);

create table public.cloudbeds_sync_runs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  status text not null check (status in ('ok', 'failed')),
  requests integer not null check (requests >= 0),
  reservations integer not null default 0 check (reservations >= 0),
  -- Only a successful run moves the cursor forward.
  cursor_at timestamptz,
  error_code text check (length(error_code) <= 100),
  finished_at timestamptz not null default now()
);
create index cloudbeds_sync_runs_latest on public.cloudbeds_sync_runs (property_id, finished_at desc);

alter table public.cloudbeds_reservations enable row level security;
alter table public.cloudbeds_sync_runs enable row level security;
create policy cloudbeds_reservations_read on public.cloudbeds_reservations for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy cloudbeds_sync_runs_read on public.cloudbeds_sync_runs for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
revoke all on public.cloudbeds_reservations, public.cloudbeds_sync_runs from anon;
revoke insert, update, delete on public.cloudbeds_reservations, public.cloudbeds_sync_runs from authenticated;
grant select on public.cloudbeds_reservations, public.cloudbeds_sync_runs to authenticated;

create function private.cloudbeds_authorize(p_property_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
end;
$$;

create function private.cloudbeds_rows(p_rows jsonb) returns table (
  cloudbeds_id text, sub_reservation_id text, guest_name text, status text, arrival date,
  departure date, adults integer, children integer, room_type_name text, room_name text,
  room_canceled boolean, source_name text, balance_minor bigint, date_modified timestamptz
) language sql immutable set search_path = '' as $$
  select x->>'cloudbeds_id', coalesce(x->>'sub_reservation_id', ''), x->>'guest_name', x->>'status',
    (x->>'arrival')::date, (x->>'departure')::date, (x->>'adults')::integer, (x->>'children')::integer,
    x->>'room_type_name', x->>'room_name', coalesce((x->>'room_canceled')::boolean, false),
    x->>'source_name', (x->>'balance_minor')::bigint, (x->>'date_modified')::timestamptz
  from jsonb_array_elements(p_rows) x;
$$;

-- All pages of one sync, in one transaction: a failed sync changes nothing. A row older than
-- what is stored is ignored, so an overlapping cursor can never undo a newer change.
create function public.cloudbeds_apply_sync(
  p_property_id uuid, p_cursor timestamptz, p_requests integer, p_rows jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reservations integer;
begin
  perform private.cloudbeds_authorize(p_property_id);
  if jsonb_typeof(p_rows) <> 'array' or p_cursor is null or p_requests is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'sync_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('cloudbeds_sync:' || p_property_id::text, 0));

  delete from public.cloudbeds_reservations m
    where m.property_id = p_property_id and exists (select 1 from private.cloudbeds_rows(p_rows) i
      where i.cloudbeds_id = m.cloudbeds_id and i.date_modified >= m.date_modified);
  insert into public.cloudbeds_reservations (property_id, cloudbeds_id, sub_reservation_id, guest_name,
    status, arrival, departure, adults, children, room_type_name, room_name, room_canceled,
    source_name, balance_minor, date_modified)
  select p_property_id, i.cloudbeds_id, i.sub_reservation_id, i.guest_name, i.status, i.arrival,
    i.departure, i.adults, i.children, i.room_type_name, i.room_name, i.room_canceled, i.source_name,
    i.balance_minor, i.date_modified
  from private.cloudbeds_rows(p_rows) i
  where not exists (select 1 from public.cloudbeds_reservations m
    where m.property_id = p_property_id and m.cloudbeds_id = i.cloudbeds_id);

  select count(distinct cloudbeds_id) into v_reservations from private.cloudbeds_rows(p_rows);
  insert into public.cloudbeds_sync_runs (property_id, status, requests, reservations, cursor_at)
    values (p_property_id, 'ok', p_requests, v_reservations, p_cursor);
  return jsonb_build_object('reservations', v_reservations, 'requests', p_requests);
end;
$$;

-- Records a code, never a provider response: those can contain guest data.
create function public.cloudbeds_record_sync_failure(
  p_property_id uuid, p_requests integer, p_error_code text
) returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.cloudbeds_authorize(p_property_id);
  insert into public.cloudbeds_sync_runs (property_id, status, requests, error_code)
    values (p_property_id, 'failed', greatest(coalesce(p_requests, 0), 0), left(p_error_code, 100));
end;
$$;

revoke all on function public.cloudbeds_apply_sync(uuid, timestamptz, integer, jsonb) from public, anon;
revoke all on function public.cloudbeds_record_sync_failure(uuid, integer, text) from public, anon;
grant execute on function public.cloudbeds_apply_sync(uuid, timestamptz, integer, jsonb) to authenticated;
grant execute on function public.cloudbeds_record_sync_failure(uuid, integer, text) to authenticated;
