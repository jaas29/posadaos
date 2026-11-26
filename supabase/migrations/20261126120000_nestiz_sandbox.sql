-- Nestiz channel manager, TEST MODE ONLY (simulated Booking.com/Expedia; nothing reaches a real
-- OTA). Nestiz is an intermediary: it computes each room type's availability itself from the
-- room type's `units` minus the stays it knows. Therefore:
--   * channel bookings received from Nestiz reuse the P14/P15 OTA ingest (provider 'nestiz';
--     the real platform is kept in the event's `origin` and becomes the reservation source);
--   * PosadaOS-owned stays (direct/phone/email/walk-in/other) and out-of-service blocks are
--     MIRRORED to Nestiz as "direct bookings" so their nights close on every platform;
--   * rates/restrictions are published per listing as deltas (changed nights only), with the
--     last pushed values remembered per night (Nestiz best practice: changes, not full sends).
-- No secret is stored here: the API key and webhook secret live in the worker environment.

alter domain public.ota_provider drop constraint ota_provider_known;
alter domain public.ota_provider add constraint ota_provider_known
  check (value in ('booking', 'expedia', 'nestiz'));

alter table public.channel_accounts drop constraint channel_accounts_channel_check;
alter table public.channel_accounts add constraint channel_accounts_channel_check
  check (channel in ('email', 'whatsapp', 'booking', 'expedia', 'nestiz'));

-- Channel reservation creation: same as 20261103190000 except the reservation/guest source.
-- For 'nestiz' the source is the real platform in p_event->>'origin'.
create or replace function private.ota_create_reservation(p_property_id uuid, p_provider text, p_event jsonb,
  p_items jsonb, p_hash text, p_actor uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ext text := btrim(p_event->>'externalReservationId');
  v_name text := nullif(btrim(p_event->'guest'->>'fullName'), '');
  v_email text := nullif(lower(btrim(p_event->'guest'->>'email')), '');
  v_phone text := nullif(btrim(p_event->'guest'->>'phone'), '');
  v_notes text := left(nullif(btrim(p_event->>'notes'), ''), 4000);
  v_source public.reservation_source := (case
    when p_provider = 'booking' then 'booking_com'
    when p_provider = 'expedia' then 'expedia'
    when p_provider = 'nestiz' then (case p_event->>'origin'
      when 'booking' then 'booking_com' when 'expedia' then 'expedia' else 'other' end)
    else 'other' end)::public.reservation_source;
  v_item jsonb; v_guest uuid; v_reservation uuid; v_stay uuid; v_code text; v_currency text;
begin
  if v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required'; end if;
  if v_email is not null and (v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 320) then v_email := null; end if;
  if v_phone is not null and length(v_phone) > 40 then v_phone := null; end if;
  insert into public.guests (property_id, full_name, email, phone, source, source_reference)
    values (p_property_id, v_name, v_email, v_phone, v_source, v_ext) returning id into v_guest;
  select default_currency into v_currency from public.properties where id = p_property_id;
  v_code := 'R-' || lpad(nextval('public.reservation_code_seq')::text, 6, '0');
  insert into public.reservations (property_id, code, status, source, source_reference, primary_guest_id,
      currency, notes, idempotency_key, request_hash, created_by)
    values (p_property_id, v_code, 'confirmed', v_source, v_ext, v_guest, v_currency, v_notes,
      'ota:' || p_provider || ':' || v_ext, p_hash, p_actor)
    returning id into v_reservation;
  for v_item in select value from jsonb_array_elements(p_items) loop
    insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
      values (p_property_id, v_reservation, (v_item->>'room_type_id')::uuid, (v_item->>'arrival')::date,
        (v_item->>'departure')::date, (v_item->>'adults')::integer, (v_item->>'children')::integer)
      returning id into v_stay;
    insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
      values (p_property_id, v_stay, null, daterange((v_item->>'arrival')::date, (v_item->>'departure')::date, '[)'), p_actor);
  end loop;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, p_actor, 'reservation.channel_created', 'reservation', v_reservation,
      jsonb_build_object('code', v_code, 'provider', p_provider, 'origin', p_event->>'origin',
        'external_reservation_id', v_ext, 'version', p_event->'version',
        'after', private.reservation_snapshot(v_reservation)));
  return jsonb_build_object('reservation_id', v_reservation, 'code', v_code);
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables (no staff DML; staff read through public.nestiz_status)
-- ---------------------------------------------------------------------------
create table public.nestiz_direct_mirrors (
  property_id uuid not null references public.properties (id),
  source_kind text not null check (source_kind in ('stay_item', 'block')),
  source_id uuid not null,
  external_room_id text not null check (external_room_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  desired jsonb not null check (jsonb_typeof(desired) = 'object'),
  desired_hash text not null,
  -- false = the stay/block is gone (cancelled, ended, released): its Nestiz booking is cancelled.
  active boolean not null,
  nestiz_booking_id text check (nestiz_booking_id is null or length(nestiz_booking_id) between 1 and 100),
  last_revision bigint not null,
  last_result text check (last_result is null or length(last_result) <= 64),
  last_result_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (property_id, source_kind, source_id)
);

create table public.nestiz_calendar_state (
  property_id uuid not null references public.properties (id),
  external_room_id text not null,
  night date not null,
  -- Last values Nestiz accepted for this night (rate in listing currency units, restrictions).
  fields jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  pushed_at timestamptz not null default now(),
  primary key (property_id, external_room_id, night)
);

create table public.nestiz_sync_state (
  property_id uuid not null references public.properties (id),
  account_ref text not null,
  -- Opaque Nestiz GET /bookings cursor; never expires (Nestiz docs). Saved only after every
  -- booking read with it is durably in the P13 inbox.
  booking_cursor text check (booking_cursor is null or length(booking_cursor) <= 2000),
  last_pull_at timestamptz,
  last_pull_ok_at timestamptz,
  last_error_code text check (last_error_code is null or length(last_error_code) <= 64),
  bookings_received bigint not null default 0,
  last_full_sync_at timestamptz,
  last_reconcile_at timestamptz,
  reconcile_mismatches integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (property_id, account_ref)
);

alter table public.nestiz_direct_mirrors enable row level security;
alter table public.nestiz_calendar_state enable row level security;
alter table public.nestiz_sync_state enable row level security;
revoke all on public.nestiz_direct_mirrors, public.nestiz_calendar_state, public.nestiz_sync_state
  from public, anon, authenticated;

create sequence public.nestiz_mirror_revision_seq;
revoke all on sequence public.nestiz_mirror_revision_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Mirror planner (worker). Desired set = future active PosadaOS-owned stay items + unreleased
-- blocks of mapped room types. Only a changed desired state enqueues a job; one P13 scope per
-- mirrored record, so a newer revision supersedes an undispatched older one. Guest names are
-- NOT sent: the mirrored booking carries only the reservation code (data minimization).
-- ---------------------------------------------------------------------------
create function public.nestiz_mirror_plan(p_property_id uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_acc record; v_from date; v_d record; v_row public.nestiz_direct_mirrors%rowtype; v_desired jsonb;
  v_hash text; v_rev bigint; v_norm jsonb; v_scope text;
  v_enqueued integer := 0; v_unchanged integer := 0;
begin
  for v_acc in
    select a.property_id, a.account_ref from public.channel_accounts a
    where a.enabled and a.channel = 'nestiz' and a.provider = 'nestiz'
      and (p_property_id is null or a.property_id = p_property_id)
    order by a.property_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('nestiz-mirror-plan:' || v_acc.property_id::text, 0));
    select (now() at time zone timezone)::date into v_from from public.properties where id = v_acc.property_id;

    select coalesce(jsonb_agg(jsonb_build_object('source_kind', d.source_kind, 'source_id', d.source_id,
        'external_room_id', d.external_room_id, 'desired', d.desired) order by d.source_kind, d.source_id), '[]'::jsonb)
      into v_desired from (
    select 'stay_item' as source_kind, s.id as source_id, m.external_room_id, jsonb_build_object(
        'arrival', to_char(greatest(s.arrival, v_from), 'YYYY-MM-DD'),
        'departure', to_char(s.departure, 'YYYY-MM-DD'),
        'rooms', 1, 'adults', s.adults, 'children', s.children,
        'guestName', 'Reserva directa ' || r.code, 'reference', r.code) as desired
    from public.stay_items s
    join public.reservations r on r.id = s.reservation_id
    join (select distinct room_type_id, external_room_id from public.ota_product_mappings
          where property_id = v_acc.property_id and provider = 'nestiz') m on m.room_type_id = s.room_type_id
    where s.property_id = v_acc.property_id and s.removed_at is null and s.departure > v_from
      and r.status in ('pending', 'confirmed', 'in_house')
      and r.source in ('direct', 'phone', 'email', 'walk_in', 'other')
      and not exists (select 1 from public.ota_reservation_links l where l.reservation_id = r.id)
    union all
    select 'block', b.id, m.external_room_id, jsonb_build_object(
        'arrival', to_char(greatest(lower(b.nights), v_from), 'YYYY-MM-DD'),
        'departure', to_char(upper(b.nights), 'YYYY-MM-DD'),
        'rooms', 1, 'adults', 1, 'children', 0,
        'guestName', 'Bloqueo de habitación ' || x.code, 'reference', 'BLQ-' || left(b.id::text, 8))
    from public.inventory_blocks b
    join public.rooms x on x.id = b.room_id
    join (select distinct room_type_id, external_room_id from public.ota_product_mappings
          where property_id = v_acc.property_id and provider = 'nestiz') m on m.room_type_id = x.room_type_id
    where b.property_id = v_acc.property_id and b.released_at is null and x.active and upper(b.nights) > v_from
    ) d;

    -- New or changed desired records -> upsert job.
    for v_d in select value->>'source_kind' as source_kind, (value->>'source_id')::uuid as source_id,
        value->>'external_room_id' as external_room_id, value->'desired' as desired
      from jsonb_array_elements(v_desired) loop
      v_norm := v_d.desired || jsonb_build_object('listingId', v_d.external_room_id,
        'sourceKind', v_d.source_kind, 'sourceId', v_d.source_id);
      v_hash := private.ota_sha256(v_norm::text);
      select * into v_row from public.nestiz_direct_mirrors
        where property_id = v_acc.property_id and source_kind = v_d.source_kind and source_id = v_d.source_id;
      if v_row.source_id is not null and v_row.active and v_row.desired_hash = v_hash then
        v_unchanged := v_unchanged + 1; continue;
      end if;
      v_rev := nextval('public.nestiz_mirror_revision_seq');
      insert into public.nestiz_direct_mirrors (property_id, source_kind, source_id, external_room_id, desired,
          desired_hash, active, last_revision)
        values (v_acc.property_id, v_d.source_kind, v_d.source_id, v_d.external_room_id, v_norm, v_hash, true, v_rev)
      on conflict (property_id, source_kind, source_id) do update set external_room_id = excluded.external_room_id,
        desired = excluded.desired, desired_hash = excluded.desired_hash, active = true,
        last_revision = excluded.last_revision, updated_at = now();
      v_scope := 'scope:v1:nestiz:' || v_acc.account_ref || ':' || v_acc.property_id::text || ':mirror:'
        || v_d.source_kind || ':' || v_d.source_id::text;
      perform private.channel_enqueue(jsonb_build_object(
        'property_id', v_acc.property_id, 'direction', 'outbound', 'provider', 'nestiz',
        'account_ref', v_acc.account_ref, 'kind', 'nestiz.direct.upsert',
        'dedupe_key', 'outbox:v1:nestiz:' || v_acc.account_ref || ':mirror:' || md5(v_scope) || ':' || lpad(v_rev::text, 19, '0'),
        'payload_version', 1, 'payload_hash', v_hash, 'normalized', v_norm,
        'correlation_id', 'nestiz-mirror-' || v_rev, 'causation_id', 'nestiz_mirror_plan',
        'scope_key', v_scope, 'source_revision', v_rev,
        'retry_safety', 'provider_idempotent', 'max_attempts', 8));
      v_enqueued := v_enqueued + 1;
    end loop;

    -- Records no longer desired (cancelled, checked out, released, ended) -> cancel job.
    for v_row in select m.* from public.nestiz_direct_mirrors m
        where m.property_id = v_acc.property_id and m.active
          and not exists (select 1 from jsonb_array_elements(v_desired) d
            where d.value->>'source_kind' = m.source_kind and (d.value->>'source_id')::uuid = m.source_id)
        order by m.source_kind, m.source_id loop
      v_rev := nextval('public.nestiz_mirror_revision_seq');
      v_norm := jsonb_build_object('listingId', v_row.external_room_id, 'sourceKind', v_row.source_kind,
        'sourceId', v_row.source_id, 'reference', v_row.desired->>'reference');
      v_hash := private.ota_sha256(v_norm::text || ':cancel:' || v_rev::text);
      update public.nestiz_direct_mirrors set active = false, last_revision = v_rev, updated_at = now()
        where property_id = v_row.property_id and source_kind = v_row.source_kind and source_id = v_row.source_id;
      v_scope := 'scope:v1:nestiz:' || v_acc.account_ref || ':' || v_acc.property_id::text || ':mirror:'
        || v_row.source_kind || ':' || v_row.source_id::text;
      perform private.channel_enqueue(jsonb_build_object(
        'property_id', v_acc.property_id, 'direction', 'outbound', 'provider', 'nestiz',
        'account_ref', v_acc.account_ref, 'kind', 'nestiz.direct.cancel',
        'dedupe_key', 'outbox:v1:nestiz:' || v_acc.account_ref || ':mirror:' || md5(v_scope) || ':' || lpad(v_rev::text, 19, '0'),
        'payload_version', 1, 'payload_hash', v_hash, 'normalized', v_norm,
        'correlation_id', 'nestiz-mirror-' || v_rev, 'causation_id', 'nestiz_mirror_plan',
        'scope_key', v_scope, 'source_revision', v_rev,
        'retry_safety', 'provider_idempotent', 'max_attempts', 8));
      v_enqueued := v_enqueued + 1;
    end loop;
  end loop;
  return jsonb_build_object('enqueued', v_enqueued, 'unchanged', v_unchanged);
end;
$$;

-- Adapter reads the current Nestiz booking id of a mirrored record at delivery time.
create function public.nestiz_mirror_lookup(p_property_id uuid, p_source_kind text, p_source_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('nestiz_booking_id', m.nestiz_booking_id, 'active', m.active,
      'last_revision', m.last_revision)
    from public.nestiz_direct_mirrors m where m.property_id = p_property_id
      and m.source_kind = p_source_kind and m.source_id = p_source_id), '{}'::jsonb);
$$;

-- Adapter records a delivery result. A create stores the Nestiz id; a cancel clears it so a
-- record that becomes desired again creates a new direct booking.
create function public.nestiz_mirror_record(p_property_id uuid, p_source_kind text, p_source_id uuid,
  p_action text, p_nestiz_booking_id text, p_result text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_action not in ('upserted', 'cancelled', 'failed') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'action_invalid'; end if;
  update public.nestiz_direct_mirrors set
      nestiz_booking_id = case p_action when 'upserted' then coalesce(p_nestiz_booking_id, nestiz_booking_id)
        when 'cancelled' then null else nestiz_booking_id end,
      last_result = left(p_result, 64), last_result_at = now(), updated_at = now()
    where property_id = p_property_id and source_kind = p_source_kind and source_id = p_source_id;
end;
$$;

-- Calendar delta state.
create function public.nestiz_calendar_get(p_property_id uuid, p_external_room_id text, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(to_char(c.night, 'YYYY-MM-DD'), c.fields), '{}'::jsonb)
  from public.nestiz_calendar_state c where c.property_id = p_property_id
    and c.external_room_id = p_external_room_id and c.night between p_from and p_to;
$$;

create function public.nestiz_calendar_record(p_property_id uuid, p_external_room_id text, p_nights jsonb)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare v_n integer := 0; v_e record;
begin
  if jsonb_typeof(p_nights) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'nights_invalid'; end if;
  for v_e in select key, value from jsonb_each(p_nights) loop
    insert into public.nestiz_calendar_state (property_id, external_room_id, night, fields)
      values (p_property_id, p_external_room_id, v_e.key::date, v_e.value)
    on conflict (property_id, external_room_id, night) do update
      set fields = public.nestiz_calendar_state.fields || excluded.fields, pushed_at = now();
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- Forget what was published so the next planner run republishes the full calendar (Nestiz:
-- full calendar at connection, then at most once a day).
create function public.nestiz_full_resync(p_property_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.nestiz_calendar_state where property_id = p_property_id;
  delete from public.ota_ari_state where property_id = p_property_id and provider = 'nestiz';
  update public.nestiz_sync_state set last_full_sync_at = now(), updated_at = now()
    where property_id = p_property_id;
end;
$$;

-- Sync state.
create function public.nestiz_sync_get(p_property_id uuid, p_account_ref text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v public.nestiz_sync_state%rowtype;
begin
  insert into public.nestiz_sync_state (property_id, account_ref) values (p_property_id, p_account_ref)
    on conflict do nothing;
  select * into v from public.nestiz_sync_state where property_id = p_property_id and account_ref = p_account_ref;
  return to_jsonb(v);
end;
$$;

create function public.nestiz_sync_save(p_property_id uuid, p_account_ref text, p_patch jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.nestiz_sync_state set
      booking_cursor = case when p_patch ? 'booking_cursor' then p_patch->>'booking_cursor' else booking_cursor end,
      last_pull_at = case when p_patch ? 'pulled' then now() else last_pull_at end,
      last_pull_ok_at = case when (p_patch->>'pulled')::boolean then now() else last_pull_ok_at end,
      last_error_code = case when p_patch ? 'error_code' then left(p_patch->>'error_code', 64) else last_error_code end,
      bookings_received = bookings_received + coalesce((p_patch->>'received')::bigint, 0),
      last_reconcile_at = case when p_patch ? 'reconcile_mismatches' then now() else last_reconcile_at end,
      reconcile_mismatches = coalesce((p_patch->>'reconcile_mismatches')::integer, reconcile_mismatches),
      updated_at = now()
    where property_id = p_property_id and account_ref = p_account_ref;
end;
$$;

-- Linked channel bookings for reconciliation (external id + version + status).
create function public.nestiz_linked_bookings(p_property_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.external_reservation_id,
      'version', l.external_version, 'status', l.external_status)), '[]'::jsonb)
  from public.ota_reservation_links l where l.property_id = p_property_id and l.provider = 'nestiz';
$$;

-- Staff status (reservations.view). Counts only; no guest data.
create function public.nestiz_status(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  select jsonb_build_object(
    'account', (select jsonb_build_object('account_ref', a.account_ref, 'enabled', a.enabled)
      from public.channel_accounts a where a.property_id = p_property_id and a.channel = 'nestiz'
      order by a.enabled desc, a.updated_at desc limit 1),
    'sync', (select jsonb_build_object('last_pull_at', s.last_pull_at, 'last_pull_ok_at', s.last_pull_ok_at,
        'last_error_code', s.last_error_code, 'bookings_received', s.bookings_received,
        'last_full_sync_at', s.last_full_sync_at, 'last_reconcile_at', s.last_reconcile_at,
        'reconcile_mismatches', s.reconcile_mismatches)
      from public.nestiz_sync_state s where s.property_id = p_property_id order by s.updated_at desc limit 1),
    'mappings', (select count(*) from public.ota_product_mappings m
      where m.property_id = p_property_id and m.provider = 'nestiz'),
    'mirrors', (select jsonb_build_object(
        'active', count(*) filter (where m.active),
        'synced', count(*) filter (where m.active and m.nestiz_booking_id is not null),
        'failed', count(*) filter (where m.last_result like 'failed%'))
      from public.nestiz_direct_mirrors m where m.property_id = p_property_id),
    'open_conflicts', (select count(*) from public.ota_reservation_conflicts c
      where c.property_id = p_property_id and c.provider = 'nestiz' and c.status = 'open'),
    'jobs_attention', (select count(*) from public.channel_jobs j
      where j.property_id = p_property_id and j.provider = 'nestiz'
        and j.state in ('failed', 'exhausted', 'unknown', 'parked')),
    'calendar_nights', (select count(*) from public.nestiz_calendar_state c where c.property_id = p_property_id)
  ) into v;
  return v;
end;
$$;

revoke all on function public.nestiz_mirror_plan(uuid), public.nestiz_mirror_lookup(uuid, text, uuid),
  public.nestiz_mirror_record(uuid, text, uuid, text, text, text),
  public.nestiz_calendar_get(uuid, text, date, date), public.nestiz_calendar_record(uuid, text, jsonb),
  public.nestiz_full_resync(uuid), public.nestiz_sync_get(uuid, text), public.nestiz_sync_save(uuid, text, jsonb),
  public.nestiz_linked_bookings(uuid), public.nestiz_status(uuid)
  from public, anon, authenticated;
grant execute on function public.nestiz_mirror_plan(uuid), public.nestiz_mirror_lookup(uuid, text, uuid),
  public.nestiz_mirror_record(uuid, text, uuid, text, text, text),
  public.nestiz_calendar_get(uuid, text, date, date), public.nestiz_calendar_record(uuid, text, jsonb),
  public.nestiz_full_resync(uuid), public.nestiz_sync_get(uuid, text), public.nestiz_sync_save(uuid, text, jsonb),
  public.nestiz_linked_bookings(uuid)
  to service_role, posada_runtime;
grant execute on function public.nestiz_status(uuid) to authenticated;
