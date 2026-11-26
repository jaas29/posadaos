-- P01 foundation: property, access, guests, reservations, inventory, folio contract.
-- Migration ownership: coordinator (delegated to P01). Later changes append new files;
-- never edit an applied migration.

create extension if not exists btree_gist with schema extensions;

-- Helpers used by RLS policies live outside the API-exposed schemas.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------

create type public.staff_role as enum ('owner', 'reception');

create type public.reservation_status as enum (
  'pending', 'confirmed', 'in_house', 'checked_out', 'cancelled', 'no_show'
);

create type public.reservation_source as enum (
  'direct', 'phone', 'email', 'walk_in', 'booking_com', 'expedia', 'import', 'other'
);

create type public.financial_entry_kind as enum (
  'charge', 'tax', 'payment', 'refund', 'adjustment', 'reversal'
);

-- ---------------------------------------------------------------------------
-- Property and access
-- ---------------------------------------------------------------------------

create table public.properties (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,64}$'),
  name text not null check (length(btrim(name)) between 1 and 200),
  -- IANA zone; hotel nights are local dates in this zone.
  timezone text not null,
  default_currency char(3) not null check (default_currency ~ '^[A-Z]{3}$'),
  -- Fictional/demo data is flagged so the UI can label it.
  is_fixture boolean not null default false,
  created_at timestamptz not null default now()
);

-- Default permissions per role (ARCHITECTURE section 8). Explicit per-membership
-- grants extend a role, e.g. reception granted finance.refund by the owner.
create table public.role_permissions (
  role public.staff_role not null,
  permission text not null check (permission ~ '^[a-z_]+\.[a-z_]+$'),
  primary key (role, permission)
);

insert into public.role_permissions (role, permission) values
  ('owner', 'reservations.view'),
  ('owner', 'reservations.manage'),
  ('owner', 'operations.manage'),
  ('owner', 'payments.record'),
  ('owner', 'messages.send'),
  ('owner', 'finance.refund'),
  ('owner', 'finance.reverse'),
  ('owner', 'rates.manage'),
  ('owner', 'reports.owner'),
  ('owner', 'migration.execute'),
  ('owner', 'memberships.manage'),
  ('owner', 'property.configure'),
  ('owner', 'integrations.manage'),
  ('reception', 'reservations.view'),
  ('reception', 'reservations.manage'),
  ('reception', 'operations.manage'),
  ('reception', 'payments.record'),
  ('reception', 'messages.send');

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.staff_role not null,
  display_name text not null check (length(btrim(display_name)) between 1 and 120),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (property_id, user_id)
);

create table public.membership_grants (
  membership_id uuid not null references public.memberships (id) on delete cascade,
  permission text not null check (permission ~ '^[a-z_]+\.[a-z_]+$'),
  granted_by uuid references auth.users (id),
  granted_at timestamptz not null default now(),
  primary key (membership_id, permission)
);

create function private.is_member(p_property_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.property_id = p_property_id
      and m.user_id = (select auth.uid())
      and m.active
  );
$$;

create function private.has_permission(p_property_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.property_id = p_property_id
      and m.user_id = (select auth.uid())
      and m.active
      and (
        exists (
          select 1 from public.role_permissions rp
          where rp.role = m.role and rp.permission = p_permission
        )
        or exists (
          select 1 from public.membership_grants g
          where g.membership_id = m.id and g.permission = p_permission
        )
      )
  );
$$;

revoke all on function private.is_member(uuid) from public;
revoke all on function private.has_permission(uuid, text) from public;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.has_permission(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Inventory definition
-- ---------------------------------------------------------------------------

create table public.room_types (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9_-]{1,16}$'),
  name text not null check (length(btrim(name)) between 1 and 120),
  max_occupancy integer not null check (max_occupancy between 1 and 20),
  sort_order integer not null default 0,
  active boolean not null default true,
  unique (property_id, code),
  unique (id, property_id)
);

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  room_type_id uuid not null,
  code text not null check (length(btrim(code)) between 1 and 16),
  name text not null check (length(btrim(name)) between 1 and 120),
  sort_order integer not null default 0,
  active boolean not null default true,
  unique (property_id, code),
  unique (id, property_id),
  foreign key (room_type_id, property_id) references public.room_types (id, property_id)
);

-- ---------------------------------------------------------------------------
-- Guests and reservations
-- ---------------------------------------------------------------------------

create table public.guests (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text check (phone is null or length(phone) <= 40),
  created_at timestamptz not null default now(),
  unique (id, property_id)
);

create sequence public.reservation_code_seq;

create table public.reservations (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  code text not null unique,
  status public.reservation_status not null,
  source public.reservation_source not null,
  source_reference text check (source_reference is null or length(source_reference) <= 200),
  primary_guest_id uuid not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  notes text check (notes is null or length(notes) <= 4000),
  -- Optimistic concurrency for later edits (P02): every mutation increments it.
  revision integer not null default 1 check (revision >= 1),
  idempotency_key text not null,
  request_hash text not null,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, idempotency_key),
  unique (id, property_id),
  foreign key (primary_guest_id, property_id) references public.guests (id, property_id)
);

-- One booked unit of a room type for local nights [arrival, departure).
create table public.stay_items (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  reservation_id uuid not null,
  room_type_id uuid not null,
  arrival date not null,
  departure date not null,
  nights daterange generated always as (daterange(arrival, departure, '[)')) stored,
  adults integer not null check (adults between 1 and 20),
  children integer not null default 0 check (children between 0 and 20),
  created_at timestamptz not null default now(),
  check (departure > arrival),
  unique (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  foreign key (room_type_id, property_id) references public.room_types (id, property_id)
);

create index stay_items_property_nights_idx on public.stay_items using gist (property_id, nights);
create index stay_items_reservation_idx on public.stay_items (reservation_id);

-- Physical room segment for a stay item. Released segments stay as history.
create table public.room_assignments (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  stay_item_id uuid not null,
  room_id uuid not null,
  nights daterange not null check (not isempty(nights)),
  released_at timestamptz,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  foreign key (stay_item_id, property_id) references public.stay_items (id, property_id),
  foreign key (room_id, property_id) references public.rooms (id, property_id),
  constraint room_assignments_no_overlap
    exclude using gist (room_id with =, nights with &&) where (released_at is null)
);

create index room_assignments_stay_item_idx on public.room_assignments (stay_item_id);

-- Type-level inventory counters per local night. Unassigned bookings consume
-- `committed`; out-of-service blocks consume `blocked`. Rows are created lazily
-- by mutation functions and locked in (room_type_id, night) order.
create table public.inventory_nights (
  property_id uuid not null,
  room_type_id uuid not null,
  night date not null,
  capacity integer not null check (capacity >= 0),
  committed integer not null default 0 check (committed >= 0),
  blocked integer not null default 0 check (blocked >= 0),
  updated_at timestamptz not null default now(),
  primary key (room_type_id, night),
  foreign key (room_type_id, property_id) references public.room_types (id, property_id),
  constraint inventory_nights_within_capacity check (committed + blocked <= capacity)
);

-- ---------------------------------------------------------------------------
-- Folio contract (entries are owned by P07; P01 only opens the folio)
-- ---------------------------------------------------------------------------

create table public.folios (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  reservation_id uuid not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  unique (reservation_id, currency),
  unique (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
);

create table public.financial_entries (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  folio_id uuid not null,
  kind public.financial_entry_kind not null,
  -- Integer minor units; sign convention is defined by P07.
  amount_minor bigint not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  description text not null check (length(btrim(description)) between 1 and 300),
  reverses_entry_id uuid references public.financial_entries (id),
  source text not null default 'manual',
  source_reference text,
  created_by uuid references auth.users (id),
  occurred_at timestamptz not null default now(),
  foreign key (folio_id, property_id) references public.folios (id, property_id)
);

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------

create table public.audit_events (
  id bigint generated always as identity primary key,
  property_id uuid not null references public.properties (id),
  actor_id uuid references auth.users (id),
  action text not null,
  record_type text not null,
  record_id uuid,
  details jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index audit_events_property_time_idx on public.audit_events (property_id, occurred_at desc);

-- ---------------------------------------------------------------------------
-- Row-level security: members read their property; writes go through
-- audited functions only. Table write privileges are revoked as a second layer.
-- ---------------------------------------------------------------------------

alter table public.properties enable row level security;
alter table public.role_permissions enable row level security;
alter table public.memberships enable row level security;
alter table public.membership_grants enable row level security;
alter table public.room_types enable row level security;
alter table public.rooms enable row level security;
alter table public.guests enable row level security;
alter table public.reservations enable row level security;
alter table public.stay_items enable row level security;
alter table public.room_assignments enable row level security;
alter table public.inventory_nights enable row level security;
alter table public.folios enable row level security;
alter table public.financial_entries enable row level security;
alter table public.audit_events enable row level security;

-- Explicit grants: identical outcome whether or not the platform auto-exposes
-- new public tables to API roles. Staff get read access (filtered by RLS) only.
revoke all on all tables in schema public from anon, authenticated;
revoke all on sequence public.reservation_code_seq from anon, authenticated;
grant usage on schema public to authenticated;
grant select on
  public.properties, public.role_permissions, public.memberships, public.membership_grants,
  public.room_types, public.rooms, public.guests, public.reservations, public.stay_items,
  public.room_assignments, public.inventory_nights, public.folios, public.financial_entries,
  public.audit_events
to authenticated;

create policy properties_select on public.properties
  for select to authenticated using ((select private.is_member(id)));

create policy role_permissions_select on public.role_permissions
  for select to authenticated using (true);

create policy memberships_select on public.memberships
  for select to authenticated using (
    user_id = (select auth.uid())
    or (select private.has_permission(property_id, 'memberships.manage'))
  );

create policy membership_grants_select on public.membership_grants
  for select to authenticated using (
    exists (
      select 1 from public.memberships m
      where m.id = membership_id
        and (
          m.user_id = (select auth.uid())
          or (select private.has_permission(m.property_id, 'memberships.manage'))
        )
    )
  );

create policy room_types_select on public.room_types
  for select to authenticated using ((select private.is_member(property_id)));

create policy rooms_select on public.rooms
  for select to authenticated using ((select private.is_member(property_id)));

create policy guests_select on public.guests
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy reservations_select on public.reservations
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy stay_items_select on public.stay_items
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy room_assignments_select on public.room_assignments
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy inventory_nights_select on public.inventory_nights
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy folios_select on public.folios
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy financial_entries_select on public.financial_entries
  for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create policy audit_events_select on public.audit_events
  for select to authenticated
  using ((select private.has_permission(property_id, 'reports.owner')));

-- ---------------------------------------------------------------------------
-- create_reservation: the single transactional entry point for new bookings.
--
-- Errors use PostgREST custom SQLSTATEs (PTxxx -> HTTP xxx):
--   PT401 not_authenticated, PT403 permission_denied, PT404 property_not_found,
--   PT409 inventory_unavailable | room_unavailable | idempotency_key_reused,
--   PT422 validation_failed (detail = reason key, hint = item index).
-- ---------------------------------------------------------------------------

create function public.create_reservation(
  p_property_id uuid,
  p_idempotency_key text,
  p_guest jsonb,
  p_items jsonb,
  p_source public.reservation_source default 'direct',
  p_notes text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_property public.properties%rowtype;
  v_existing public.reservations%rowtype;
  v_request_hash text;
  v_local_today date;
  v_guest_name text;
  v_guest_email text;
  v_guest_phone text;
  v_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_index integer := 0;
  v_type public.room_types%rowtype;
  v_arrival date;
  v_departure date;
  v_adults integer;
  v_children integer;
  v_room_id uuid;
  v_shortage jsonb;
  v_guest_id uuid;
  v_reservation_id uuid;
  v_stay_item_id uuid;
  v_code text;
begin
  if v_actor is null then
    raise exception using errcode = 'PT401', message = 'not_authenticated';
  end if;

  if not private.has_permission(p_property_id, 'reservations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;

  select * into v_property from public.properties where id = p_property_id;
  if not found then
    raise exception using errcode = 'PT404', message = 'property_not_found';
  end if;

  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'idempotency_key_invalid';
  end if;

  v_request_hash := md5(
    jsonb_build_object(
      'guest', p_guest, 'items', p_items, 'source', p_source, 'notes', p_notes
    )::text
  );

  -- Serialize concurrent submissions of the same idempotency key.
  perform pg_advisory_xact_lock(
    hashtextextended(p_property_id::text || ':' || p_idempotency_key, 0)
  );

  select * into v_existing
  from public.reservations
  where property_id = p_property_id and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_hash <> v_request_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused';
    end if;
    return jsonb_build_object(
      'reservation_id', v_existing.id, 'code', v_existing.code, 'replayed', true
    );
  end if;

  -- Guest validation.
  if p_guest is null or jsonb_typeof(p_guest) <> 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'guest_required';
  end if;
  v_guest_name := nullif(btrim(p_guest ->> 'full_name'), '');
  v_guest_email := nullif(lower(btrim(p_guest ->> 'email')), '');
  v_guest_phone := nullif(btrim(p_guest ->> 'phone'), '');
  if v_guest_name is null or length(v_guest_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'guest_name_required';
  end if;
  if v_guest_email is not null and v_guest_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'guest_email_invalid';
  end if;
  if v_guest_phone is not null and length(v_guest_phone) > 40 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'guest_phone_invalid';
  end if;
  if p_notes is not null and length(p_notes) > 4000 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'notes_too_long';
  end if;

  -- Item validation.
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) not between 1 and 10 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'items_required';
  end if;

  v_local_today := (now() at time zone v_property.timezone)::date;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_arrival := (v_item ->> 'arrival')::date;
      v_departure := (v_item ->> 'departure')::date;
      v_adults := coalesce((v_item ->> 'adults')::integer, 0);
      v_children := coalesce((v_item ->> 'children')::integer, 0);
      v_room_id := nullif(v_item ->> 'room_id', '')::uuid;
    exception when invalid_datetime_format or datetime_field_overflow
                    or invalid_text_representation or numeric_value_out_of_range then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'item_malformed', hint = v_index::text;
    end;

    if v_arrival is null or v_departure is null then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'dates_required', hint = v_index::text;
    end if;
    if v_departure <= v_arrival then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'departure_not_after_arrival', hint = v_index::text;
    end if;
    if v_departure - v_arrival > 90 then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'stay_too_long', hint = v_index::text;
    end if;
    if v_arrival < v_local_today then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'arrival_in_past', hint = v_index::text;
    end if;

    select * into v_type
    from public.room_types
    where id = nullif(v_item ->> 'room_type_id', '')::uuid
      and property_id = p_property_id
      and active;
    if not found then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'room_type_invalid', hint = v_index::text;
    end if;

    if v_adults < 1 or v_children < 0 then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'occupants_invalid', hint = v_index::text;
    end if;
    if v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'occupancy_exceeded', hint = v_index::text;
    end if;

    if v_room_id is not null then
      perform 1
      from public.rooms
      where id = v_room_id and property_id = p_property_id
        and room_type_id = v_type.id and active;
      if not found then
        raise exception using errcode = 'PT422', message = 'validation_failed',
          detail = 'room_invalid', hint = v_index::text;
      end if;
    end if;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'idx', v_index,
      'room_type_id', v_type.id,
      'arrival', v_arrival,
      'departure', v_departure,
      'adults', v_adults,
      'children', v_children,
      'room_id', v_room_id
    ));
    v_index := v_index + 1;
  end loop;

  -- Ensure inventory rows exist for every requested night.
  insert into public.inventory_nights (property_id, room_type_id, night, capacity)
  select distinct p_property_id, d.room_type_id, d.night,
    (select count(*) from public.rooms r where r.room_type_id = d.room_type_id and r.active)
  from (
    select x.room_type_id, gs::date as night
    from jsonb_to_recordset(v_items) as x(room_type_id uuid, arrival date, departure date),
      generate_series(x.arrival, x.departure - 1, interval '1 day') as gs
  ) d
  on conflict (room_type_id, night) do nothing;

  -- Lock affected nights in a consistent order before checking availability.
  perform 1
  from public.inventory_nights n
  where (n.room_type_id, n.night) in (
    select x.room_type_id, gs::date
    from jsonb_to_recordset(v_items) as x(room_type_id uuid, arrival date, departure date),
      generate_series(x.arrival, x.departure - 1, interval '1 day') as gs
  )
  order by n.room_type_id, n.night
  for update;

  select jsonb_agg(jsonb_build_object(
      'room_type_id', n.room_type_id,
      'night', n.night,
      'available', greatest(n.capacity - n.committed - n.blocked, 0),
      'requested', d.needed
    ) order by n.room_type_id, n.night)
  into v_shortage
  from (
    select x.room_type_id, gs::date as night, count(*)::integer as needed
    from jsonb_to_recordset(v_items) as x(room_type_id uuid, arrival date, departure date),
      generate_series(x.arrival, x.departure - 1, interval '1 day') as gs
    group by 1, 2
  ) d
  join public.inventory_nights n on n.room_type_id = d.room_type_id and n.night = d.night
  where n.committed + n.blocked + d.needed > n.capacity;

  if v_shortage is not null then
    raise exception using errcode = 'PT409', message = 'inventory_unavailable',
      detail = v_shortage::text;
  end if;

  update public.inventory_nights n
  set committed = n.committed + d.needed, updated_at = now()
  from (
    select x.room_type_id, gs::date as night, count(*)::integer as needed
    from jsonb_to_recordset(v_items) as x(room_type_id uuid, arrival date, departure date),
      generate_series(x.arrival, x.departure - 1, interval '1 day') as gs
    group by 1, 2
  ) d
  where n.room_type_id = d.room_type_id and n.night = d.night;

  insert into public.guests (property_id, full_name, email, phone)
  values (p_property_id, v_guest_name, v_guest_email, v_guest_phone)
  returning id into v_guest_id;

  v_code := 'R-' || lpad(nextval('public.reservation_code_seq')::text, 6, '0');

  insert into public.reservations (
    property_id, code, status, source, primary_guest_id, currency, notes,
    idempotency_key, request_hash, created_by
  ) values (
    p_property_id, v_code, 'confirmed', p_source, v_guest_id, v_property.default_currency,
    nullif(btrim(p_notes), ''), p_idempotency_key, v_request_hash, v_actor
  )
  returning id into v_reservation_id;

  for v_item in select value from jsonb_array_elements(v_items) order by (value ->> 'idx')::integer
  loop
    insert into public.stay_items (
      property_id, reservation_id, room_type_id, arrival, departure, adults, children
    ) values (
      p_property_id, v_reservation_id, (v_item ->> 'room_type_id')::uuid,
      (v_item ->> 'arrival')::date, (v_item ->> 'departure')::date,
      (v_item ->> 'adults')::integer, (v_item ->> 'children')::integer
    )
    returning id into v_stay_item_id;

    if v_item ->> 'room_id' is not null then
      begin
        insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
        values (
          p_property_id, v_stay_item_id, (v_item ->> 'room_id')::uuid,
          daterange((v_item ->> 'arrival')::date, (v_item ->> 'departure')::date, '[)'),
          v_actor
        );
      exception when exclusion_violation then
        raise exception using errcode = 'PT409', message = 'room_unavailable',
          detail = jsonb_build_object('room_id', v_item ->> 'room_id')::text,
          hint = (v_item ->> 'idx');
      end;
    end if;
  end loop;

  insert into public.folios (property_id, reservation_id, currency)
  values (p_property_id, v_reservation_id, v_property.default_currency);

  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (
    p_property_id, v_actor, 'reservation.created', 'reservation', v_reservation_id,
    jsonb_build_object('code', v_code, 'source', p_source, 'items', jsonb_array_length(v_items))
  );

  return jsonb_build_object('reservation_id', v_reservation_id, 'code', v_code, 'replayed', false);
end;
$$;

revoke all on function public.create_reservation(uuid, text, jsonb, jsonb, public.reservation_source, text)
  from public, anon;
grant execute on function public.create_reservation(uuid, text, jsonb, jsonb, public.reservation_source, text)
  to authenticated;
