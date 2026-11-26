-- P09 experiences: tours and transportation catalog per property, bookings linked to a stay,
-- supplier confirmation states with an append-only audit trail, and folio-charge linkage.
--
-- Money boundary: this module never writes financial_entries or folios. Charges and
-- reversals are posted by the TypeScript experiences service through the finance module's
-- public interface (finance_mutate) with deterministic idempotency keys
-- ('exp-charge:<booking id>'). Afterwards experiences_mutate('record_charge' /
-- 'record_reversal') links the resulting entry, verifying that it really exists, belongs
-- to this booking's folio and matches the booking's snapshot amount and currency.
--
-- Cancellation never refunds: cancelling only changes the booking state. Reversing a
-- posted charge is a separate explicit staff action that finance_mutate authorizes with
-- finance.reverse.
--
-- Permissions: catalog configuration = property.configure; booking lifecycle =
-- operations.manage (ARCHITECTURE section 8: tours/transfers for owner and reception);
-- record_charge = finance.post; record_reversal = finance.reverse; reads =
-- reservations.view. Error contract as P01/P06: PT401/PT403/PT404/PT409 message=code;
-- PT422 message=validation_failed detail=reason.

create table public.experience_suppliers (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  name text not null check (length(btrim(name)) between 1 and 200),
  phone text check (phone is null or length(phone) <= 40),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  notes text check (notes is null or length(notes) <= 2000),
  active boolean not null default true,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  unique (id, property_id),
  unique (property_id, name)
);

create table public.experience_items (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  supplier_id uuid not null,
  kind text not null check (kind in ('tour', 'transport')),
  name text not null check (length(btrim(name)) between 1 and 200),
  description text check (description is null or length(description) <= 2000),
  -- Sale price in integer minor units of `currency`.
  price_minor bigint not null check (price_minor > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  pricing_unit text not null check (pricing_unit in ('per_person', 'per_booking')),
  -- Known supplier cost in the same unit/currency (commission = price - cost); optional.
  supplier_cost_minor bigint check (supplier_cost_minor is null or supplier_cost_minor >= 0),
  -- Seats this property may request per departure (date + start time); not supplier availability.
  capacity integer not null check (capacity between 1 and 500),
  duration_minutes integer check (duration_minutes is null or duration_minutes between 1 and 1440),
  default_pickup text check (default_pickup is null or length(default_pickup) <= 300),
  pickup_notes text check (pickup_notes is null or length(pickup_notes) <= 1000),
  -- When the folio charge is posted: at supplier confirmation, or by explicit staff action.
  charge_policy text not null default 'on_confirmation'
    check (charge_policy in ('on_confirmation', 'manual')),
  active boolean not null default true,
  revision integer not null default 1 check (revision >= 1),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, property_id),
  unique (property_id, name),
  foreign key (supplier_id, property_id) references public.experience_suppliers (id, property_id)
);

create table public.experience_bookings (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  reservation_id uuid not null,
  guest_id uuid,
  item_id uuid not null,
  status text not null default 'requested'
    check (status in ('requested', 'confirmed', 'declined', 'cancelled')),
  -- Property-local date and wall-clock start time of the service.
  service_date date not null,
  start_time time not null,
  pax integer not null check (pax between 1 and 50),
  pickup_location text check (pickup_location is null or length(pickup_location) <= 300),
  pickup_time time,
  flight_number text check (flight_number is null or length(flight_number) <= 20),
  notes text check (notes is null or length(notes) <= 2000),
  -- Snapshots taken at request/change time; later catalog edits never rewrite them.
  kind text not null check (kind in ('tour', 'transport')),
  item_name text not null,
  supplier_id uuid not null,
  supplier_name text not null,
  pricing_unit text not null check (pricing_unit in ('per_person', 'per_booking')),
  unit_price_minor bigint not null check (unit_price_minor > 0),
  total_minor bigint not null check (total_minor > 0),
  supplier_cost_total_minor bigint check (supplier_cost_total_minor is null or supplier_cost_total_minor >= 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  charge_policy text not null check (charge_policy in ('on_confirmation', 'manual')),
  supplier_reference text check (supplier_reference is null or length(supplier_reference) between 1 and 200),
  -- Finance linkage (entries live in the finance ledger).
  charge_folio_id uuid,
  charge_entry_id uuid unique,
  reversal_entry_id uuid unique,
  revision integer not null default 1 check (revision >= 1),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, property_id),
  check (status <> 'confirmed' or supplier_reference is not null),
  check (reversal_entry_id is null or charge_entry_id is not null),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  foreign key (guest_id, property_id) references public.guests (id, property_id),
  foreign key (item_id, property_id) references public.experience_items (id, property_id),
  foreign key (supplier_id, property_id) references public.experience_suppliers (id, property_id),
  foreign key (charge_folio_id, property_id) references public.folios (id, property_id),
  foreign key (charge_entry_id) references public.financial_entries (id),
  foreign key (reversal_entry_id) references public.financial_entries (id)
);
create index experience_bookings_reservation on public.experience_bookings (reservation_id, service_date, start_time);
create index experience_bookings_departure on public.experience_bookings (item_id, service_date, start_time)
  where status in ('requested', 'confirmed');
create index experience_bookings_board on public.experience_bookings (property_id, service_date, status);

-- Append-only trail of every booking action (UTC instants, actor, reason, supplier reference).
create table public.experience_booking_events (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  booking_id uuid not null,
  action text not null check (action in ('requested', 'changed', 'confirmed', 'declined',
    'cancelled', 'charge_posted', 'charge_reversed')),
  from_status text,
  to_status text not null,
  reason text check (reason is null or length(reason) <= 1000),
  supplier_reference text,
  details jsonb not null default '{}'::jsonb,
  actor_id uuid not null references auth.users (id),
  occurred_at timestamptz not null default now(),
  foreign key (booking_id, property_id) references public.experience_bookings (id, property_id)
);
create index experience_booking_events_booking on public.experience_booking_events (booking_id, occurred_at, id);

create table public.experience_requests (
  property_id uuid not null references public.properties (id),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  request_hash text not null,
  result jsonb not null,
  actor_id uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (property_id, idempotency_key)
);

create function private.experience_history_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin raise exception using errcode = '42501', message = 'experience_history_immutable'; end;
$$;
create trigger experience_booking_events_immutable before update or delete on public.experience_booking_events
  for each row execute function private.experience_history_immutable();

alter table public.experience_suppliers enable row level security;
alter table public.experience_items enable row level security;
alter table public.experience_bookings enable row level security;
alter table public.experience_booking_events enable row level security;
alter table public.experience_requests enable row level security;
revoke all on public.experience_suppliers, public.experience_items, public.experience_bookings,
  public.experience_booking_events, public.experience_requests from public, anon, authenticated;
grant select on public.experience_suppliers, public.experience_items, public.experience_bookings,
  public.experience_booking_events to authenticated;
create policy experience_suppliers_select on public.experience_suppliers for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy experience_items_select on public.experience_items for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy experience_bookings_select on public.experience_bookings for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy experience_booking_events_select on public.experience_booking_events for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

-- Shared request guard: authentication, permission, key shape, request replay.
-- Returns the stored result when the key was already used with the same request.
create function private.experience_begin(
  p_property_id uuid, p_permission text, p_key text, p_hash text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_request public.experience_requests%rowtype;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, p_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_key is null or length(p_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('experience-request:' || p_property_id::text || ':' || p_key, 0));
  select * into v_request from public.experience_requests
    where property_id = p_property_id and idempotency_key = p_key;
  if found then
    if v_request.request_hash <> p_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;
  return null;
end;
$$;

create function private.experience_text(p_value text, p_max integer, p_detail text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(p_value), '');
begin
  if v is not null and length(v) > p_max then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = p_detail; end if;
  return v;
end;
$$;

-- Catalog configuration. Actions:
--   create_supplier {name, phone?, email?, notes?}
--   create_item {supplier_id, kind, name, description?, price_minor, currency, pricing_unit,
--                supplier_cost_minor?, capacity, duration_minutes?, default_pickup?,
--                pickup_notes?, charge_policy}
--   update_item {item_id, expected_revision, ...same fields as create_item, active}
-- Monetary values are JSON strings of integer minor units. Existing bookings keep their
-- snapshots; edits only affect later requests.
create function public.experiences_configure(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_result jsonb; v_id uuid; v_item public.experience_items%rowtype;
  v_name text; v_price bigint; v_cost bigint; v_currency text; v_capacity integer; v_duration integer;
begin
  v_hash := md5(jsonb_build_object('action', p_action, 'payload', p_payload)::text);
  v_result := private.experience_begin(p_property_id, 'property.configure', p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  if p_action is null or p_action not in ('create_supplier', 'create_item', 'update_item')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid'; end if;

  if p_action = 'create_supplier' then
    v_name := private.experience_text(p_payload->>'name', 200, 'supplier_name_invalid');
    if v_name is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'supplier_name_invalid'; end if;
    if exists (select 1 from public.experience_suppliers where property_id = p_property_id and name = v_name) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'supplier_name_taken'; end if;
    if nullif(btrim(p_payload->>'email'), '') is not null
      and btrim(p_payload->>'email') !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'supplier_email_invalid'; end if;
    insert into public.experience_suppliers (property_id, name, phone, email, notes, created_by)
    values (p_property_id, v_name,
      private.experience_text(p_payload->>'phone', 40, 'supplier_phone_invalid'),
      nullif(btrim(p_payload->>'email'), ''),
      private.experience_text(p_payload->>'notes', 2000, 'notes_too_long'), auth.uid())
    returning id into v_id;
    v_result := jsonb_build_object('supplier_id', v_id, 'replayed', false);
  else
    v_name := private.experience_text(p_payload->>'name', 200, 'item_name_invalid');
    if v_name is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'item_name_invalid'; end if;
    if coalesce(p_payload->>'kind', '') not in ('tour', 'transport') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'kind_invalid'; end if;
    if coalesce(p_payload->>'pricing_unit', '') not in ('per_person', 'per_booking') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'pricing_unit_invalid'; end if;
    if coalesce(p_payload->>'charge_policy', '') not in ('on_confirmation', 'manual') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'charge_policy_invalid'; end if;
    if jsonb_typeof(p_payload->'price_minor') is distinct from 'string'
      or (p_payload->>'price_minor') !~ '^[1-9][0-9]{0,14}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'price_invalid'; end if;
    v_price := (p_payload->>'price_minor')::bigint;
    if p_payload->'supplier_cost_minor' is not null and p_payload->'supplier_cost_minor' <> 'null'::jsonb then
      if jsonb_typeof(p_payload->'supplier_cost_minor') <> 'string'
        or (p_payload->>'supplier_cost_minor') !~ '^(0|[1-9][0-9]{0,14})$' then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'cost_invalid'; end if;
      v_cost := (p_payload->>'supplier_cost_minor')::bigint;
    end if;
    v_currency := p_payload->>'currency';
    if v_currency is null or not exists (select 1 from public.finance_currencies
        where property_id = p_property_id and currency = v_currency) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_not_configured'; end if;
    v_capacity := (p_payload->>'capacity')::integer;
    if v_capacity is null or v_capacity not between 1 and 500 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'capacity_invalid'; end if;
    v_duration := (p_payload->>'duration_minutes')::integer;
    if v_duration is not null and v_duration not between 1 and 1440 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'duration_invalid'; end if;
    if not exists (select 1 from public.experience_suppliers where id = (p_payload->>'supplier_id')::uuid
        and property_id = p_property_id and active) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'supplier_invalid'; end if;

    if p_action = 'create_item' then
      if exists (select 1 from public.experience_items where property_id = p_property_id and name = v_name) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'item_name_taken'; end if;
      insert into public.experience_items (property_id, supplier_id, kind, name, description, price_minor,
        currency, pricing_unit, supplier_cost_minor, capacity, duration_minutes, default_pickup,
        pickup_notes, charge_policy, created_by)
      values (p_property_id, (p_payload->>'supplier_id')::uuid, p_payload->>'kind', v_name,
        private.experience_text(p_payload->>'description', 2000, 'description_too_long'), v_price, v_currency,
        p_payload->>'pricing_unit', v_cost, v_capacity, v_duration,
        private.experience_text(p_payload->>'default_pickup', 300, 'pickup_too_long'),
        private.experience_text(p_payload->>'pickup_notes', 1000, 'pickup_too_long'),
        p_payload->>'charge_policy', auth.uid())
      returning * into v_item;
    else
      select * into v_item from public.experience_items
        where id = (p_payload->>'item_id')::uuid and property_id = p_property_id for update;
      if not found then raise exception using errcode = 'PT404', message = 'item_not_found'; end if;
      if p_payload->>'expected_revision' is null
        or v_item.revision <> (p_payload->>'expected_revision')::integer then
        raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
      if exists (select 1 from public.experience_items where property_id = p_property_id
          and name = v_name and id <> v_item.id) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'item_name_taken'; end if;
      update public.experience_items set supplier_id = (p_payload->>'supplier_id')::uuid,
        kind = p_payload->>'kind', name = v_name,
        description = private.experience_text(p_payload->>'description', 2000, 'description_too_long'),
        price_minor = v_price, currency = v_currency, pricing_unit = p_payload->>'pricing_unit',
        supplier_cost_minor = v_cost, capacity = v_capacity, duration_minutes = v_duration,
        default_pickup = private.experience_text(p_payload->>'default_pickup', 300, 'pickup_too_long'),
        pickup_notes = private.experience_text(p_payload->>'pickup_notes', 1000, 'pickup_too_long'),
        charge_policy = p_payload->>'charge_policy',
        active = coalesce((p_payload->>'active')::boolean, true),
        revision = revision + 1, updated_at = now()
      where id = v_item.id returning * into v_item;
    end if;
    v_id := v_item.id;
    v_result := jsonb_build_object('item_id', v_item.id, 'revision', v_item.revision, 'replayed', false);
  end if;

  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'experiences.' || p_action,
    case when p_action = 'create_supplier' then 'experience_supplier' else 'experience_item' end, v_id,
    jsonb_build_object('result', v_result));
  insert into public.experience_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

-- Booking lifecycle. Actions and payloads:
--   request {reservation_id, item_id, guest_id?, service_date, start_time, pax,
--            pickup_location?, pickup_time?, flight_number?, notes?}
--   change  {booking_id, expected_revision, service_date, start_time, pax, guest_id?,
--            pickup_location?, pickup_time?, flight_number?, notes?}   (requested only)
--   confirm {booking_id, expected_revision, supplier_reference}       (requested -> confirmed)
--   decline {booking_id, expected_revision, reason}                    (requested -> declined)
--   cancel  {booking_id, expected_revision, reason}           (requested/confirmed -> cancelled)
--   record_charge   {booking_id, folio_id, entry_id}   finance.post; links a posted entry
--   record_reversal {booking_id, entry_id}             finance.reverse; links a reversal
-- Capacity: requested + confirmed pax per item/date/start time never exceed the item
-- capacity; the item row is locked so concurrent requests serialize.
create function public.experiences_mutate(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_result jsonb; v_permission text;
  v_booking public.experience_bookings%rowtype; v_item public.experience_items%rowtype;
  v_reservation public.reservations%rowtype; v_supplier_name text;
  v_from text; v_to text; v_event text; v_reason text; v_ref text;
  v_date date; v_time time; v_pax integer; v_guest uuid; v_used integer;
  v_first date; v_last date; v_entry public.financial_entries%rowtype; v_folio public.folios%rowtype;
begin
  v_permission := case p_action when 'record_charge' then 'finance.post'
    when 'record_reversal' then 'finance.reverse' else 'operations.manage' end;
  v_hash := md5(jsonb_build_object('action', p_action, 'payload', p_payload)::text);
  v_result := private.experience_begin(p_property_id, v_permission, p_idempotency_key, v_hash);
  if v_result is not null then return v_result; end if;
  if p_action is null or p_action not in ('request', 'change', 'confirm', 'decline', 'cancel',
      'record_charge', 'record_reversal') or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid'; end if;
  v_reason := nullif(btrim(p_payload->>'reason'), '');
  if v_reason is not null and length(v_reason) > 1000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;

  if p_action = 'request' then
    select * into v_reservation from public.reservations
      where id = (p_payload->>'reservation_id')::uuid and property_id = p_property_id;
    if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
    select * into v_item from public.experience_items
      where id = (p_payload->>'item_id')::uuid and property_id = p_property_id for update;
    if not found then raise exception using errcode = 'PT404', message = 'item_not_found'; end if;
    if not v_item.active then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'item_inactive'; end if;
    select name into v_supplier_name from public.experience_suppliers where id = v_item.supplier_id;
  else
    select * into v_booking from public.experience_bookings
      where id = (p_payload->>'booking_id')::uuid and property_id = p_property_id;
    if not found then raise exception using errcode = 'PT404', message = 'booking_not_found'; end if;
    -- Lock order: item, then booking (same as request) so capacity checks serialize.
    select * into v_item from public.experience_items where id = v_booking.item_id for update;
    select * into v_booking from public.experience_bookings where id = v_booking.id for update;
    select * into v_reservation from public.reservations where id = v_booking.reservation_id;
    if p_action not in ('record_charge', 'record_reversal') and (p_payload->>'expected_revision' is null
        or v_booking.revision <> (p_payload->>'expected_revision')::integer) then
      raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  end if;

  if p_action in ('request', 'change') then
    if p_action = 'change' and v_booking.status <> 'requested' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid'; end if;
    if v_reservation.status in ('cancelled', 'no_show', 'checked_out') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reservation_inactive'; end if;
    v_date := (p_payload->>'service_date')::date;
    v_time := (p_payload->>'start_time')::time;
    v_pax := (p_payload->>'pax')::integer;
    if v_date is null or v_time is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'schedule_invalid'; end if;
    if v_date < private.local_today(p_property_id) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'service_date_past'; end if;
    -- Stay window: from the first arrival through the last departure day (airport transfers).
    select min(arrival), max(departure) into v_first, v_last from public.stay_items
      where reservation_id = v_reservation.id and property_id = p_property_id;
    if v_first is null or v_date not between v_first and v_last then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'service_date_outside_stay'; end if;
    if v_pax is null or v_pax not between 1 and 50 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'pax_invalid'; end if;
    v_guest := nullif(p_payload->>'guest_id', '')::uuid;
    if v_guest is not null and not exists (select 1 from public.reservation_guests
        where reservation_id = v_reservation.id and guest_id = v_guest and removed_at is null) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_invalid'; end if;
    select coalesce(sum(b.pax), 0) into v_used from public.experience_bookings b
      where b.item_id = v_item.id and b.service_date = v_date and b.start_time = v_time
        and b.status in ('requested', 'confirmed') and b.id is distinct from v_booking.id;
    if v_used + v_pax > v_item.capacity then
      raise exception using errcode = 'PT409', message = 'experience_capacity_exceeded',
        detail = jsonb_build_object('capacity', v_item.capacity, 'used', v_used, 'requested', v_pax)::text; end if;
  end if;

  if p_action = 'request' then
    insert into public.experience_bookings (property_id, reservation_id, guest_id, item_id, status,
      service_date, start_time, pax, pickup_location, pickup_time, flight_number, notes,
      kind, item_name, supplier_id, supplier_name, pricing_unit, unit_price_minor, total_minor,
      supplier_cost_total_minor, currency, charge_policy, created_by)
    values (p_property_id, v_reservation.id, v_guest, v_item.id, 'requested', v_date, v_time, v_pax,
      coalesce(private.experience_text(p_payload->>'pickup_location', 300, 'pickup_too_long'), v_item.default_pickup),
      nullif(p_payload->>'pickup_time', '')::time,
      private.experience_text(p_payload->>'flight_number', 20, 'flight_invalid'),
      private.experience_text(p_payload->>'notes', 2000, 'notes_too_long'),
      v_item.kind, v_item.name, v_item.supplier_id, v_supplier_name, v_item.pricing_unit, v_item.price_minor,
      v_item.price_minor * case when v_item.pricing_unit = 'per_person' then v_pax else 1 end,
      v_item.supplier_cost_minor * case when v_item.pricing_unit = 'per_person' then v_pax else 1 end,
      v_item.currency, v_item.charge_policy, auth.uid())
    returning * into v_booking;
    v_from := null; v_to := 'requested'; v_event := 'requested';
  elsif p_action = 'change' then
    update public.experience_bookings set service_date = v_date, start_time = v_time, pax = v_pax,
      guest_id = v_guest,
      pickup_location = private.experience_text(p_payload->>'pickup_location', 300, 'pickup_too_long'),
      pickup_time = nullif(p_payload->>'pickup_time', '')::time,
      flight_number = private.experience_text(p_payload->>'flight_number', 20, 'flight_invalid'),
      notes = private.experience_text(p_payload->>'notes', 2000, 'notes_too_long'),
      total_minor = unit_price_minor * case when pricing_unit = 'per_person' then v_pax else 1 end,
      supplier_cost_total_minor = case when supplier_cost_total_minor is null then null
        when pricing_unit = 'per_person' then supplier_cost_total_minor / pax * v_pax
        else supplier_cost_total_minor end,
      revision = revision + 1, updated_at = now()
    where id = v_booking.id returning * into v_booking;
    v_from := 'requested'; v_to := 'requested'; v_event := 'changed';
  elsif p_action in ('confirm', 'decline', 'cancel') then
    v_from := v_booking.status;
    v_to := case p_action when 'confirm' then 'confirmed' when 'decline' then 'declined' else 'cancelled' end;
    if (p_action in ('confirm', 'decline') and v_booking.status <> 'requested')
      or (p_action = 'cancel' and v_booking.status not in ('requested', 'confirmed')) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid'; end if;
    if p_action = 'confirm' then
      v_ref := private.experience_text(p_payload->>'supplier_reference', 200, 'supplier_reference_invalid');
      if v_ref is null then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'supplier_reference_required'; end if;
    elsif v_reason is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required';
    end if;
    update public.experience_bookings set status = v_to,
      supplier_reference = coalesce(v_ref, supplier_reference),
      revision = revision + 1, updated_at = now()
    where id = v_booking.id returning * into v_booking;
    v_event := case p_action when 'confirm' then 'confirmed' when 'decline' then 'declined' else 'cancelled' end;
  elsif p_action = 'record_charge' then
    select * into v_entry from public.financial_entries where id = (p_payload->>'entry_id')::uuid
      and property_id = p_property_id;
    select * into v_folio from public.folios where id = (p_payload->>'folio_id')::uuid
      and property_id = p_property_id;
    if v_entry.id is null or v_folio.id is null or v_entry.folio_id <> v_folio.id
      or v_folio.reservation_id <> v_booking.reservation_id or v_entry.kind <> 'charge'
      or v_entry.reverses_entry_id is not null
      or v_entry.source_reference is distinct from 'experiencia:' || v_booking.id::text
      or v_entry.amount_minor <> v_booking.total_minor or v_entry.currency <> v_booking.currency then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'charge_entry_invalid'; end if;
    if v_booking.charge_entry_id is not null then
      if v_booking.charge_entry_id = v_entry.id then
        return jsonb_build_object('booking_id', v_booking.id, 'status', v_booking.status,
          'revision', v_booking.revision, 'replayed', true);
      end if;
      raise exception using errcode = 'PT409', message = 'experience_already_charged'; end if;
    if v_booking.status <> 'confirmed' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'charge_requires_confirmation'; end if;
    update public.experience_bookings set charge_folio_id = v_folio.id, charge_entry_id = v_entry.id,
      revision = revision + 1, updated_at = now()
    where id = v_booking.id returning * into v_booking;
    v_from := v_booking.status; v_to := v_booking.status; v_event := 'charge_posted';
  else -- record_reversal
    select * into v_entry from public.financial_entries where id = (p_payload->>'entry_id')::uuid
      and property_id = p_property_id;
    if v_entry.id is null or v_booking.charge_entry_id is null or v_entry.kind <> 'reversal'
      or v_entry.reverses_entry_id is distinct from v_booking.charge_entry_id then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reversal_entry_invalid'; end if;
    if v_booking.reversal_entry_id is not null then
      if v_booking.reversal_entry_id = v_entry.id then
        return jsonb_build_object('booking_id', v_booking.id, 'status', v_booking.status,
          'revision', v_booking.revision, 'replayed', true);
      end if;
      raise exception using errcode = 'PT409', message = 'experience_already_reversed'; end if;
    update public.experience_bookings set reversal_entry_id = v_entry.id,
      revision = revision + 1, updated_at = now()
    where id = v_booking.id returning * into v_booking;
    v_from := v_booking.status; v_to := v_booking.status; v_event := 'charge_reversed';
  end if;

  insert into public.experience_booking_events (property_id, booking_id, action, from_status, to_status,
    reason, supplier_reference, details, actor_id)
  values (p_property_id, v_booking.id, v_event, v_from, v_to, v_reason,
    case when v_event = 'confirmed' then v_booking.supplier_reference end,
    jsonb_strip_nulls(jsonb_build_object('service_date', v_booking.service_date, 'start_time', v_booking.start_time,
      'pax', v_booking.pax, 'total_minor', v_booking.total_minor::text, 'currency', v_booking.currency,
      'entry_id', case when v_event in ('charge_posted', 'charge_reversed') then v_entry.id end)),
    auth.uid());
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'experiences.' || p_action, 'experience_booking', v_booking.id,
    jsonb_build_object('from', v_from, 'to', v_to, 'reason', v_reason));
  v_result := jsonb_build_object('booking_id', v_booking.id, 'status', v_booking.status,
    'revision', v_booking.revision, 'replayed', false);
  insert into public.experience_requests (property_id, idempotency_key, request_hash, result, actor_id)
  values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
  or numeric_value_out_of_range then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

revoke all on function private.experience_history_immutable(),
  private.experience_begin(uuid, text, text, text), private.experience_text(text, integer, text)
  from public, anon, authenticated;
revoke all on function public.experiences_configure(uuid, text, text, jsonb),
  public.experiences_mutate(uuid, text, text, jsonb) from public, anon;
grant execute on function public.experiences_configure(uuid, text, text, jsonb),
  public.experiences_mutate(uuid, text, text, jsonb) to authenticated;
