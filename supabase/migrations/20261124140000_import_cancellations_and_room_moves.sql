-- Cancellations apply; cancelled history imports; probable room moves are named (real-data
-- rehearsal findings, 2026-11-24).
--
-- 1. A newer export cancelling or no-showing an imported reservation must apply even when its
--    category, room labels or occupancy cannot be interpreted (Cloudbeds reports cancelled stays
--    with "N/A" rooms and combined categories). The application plan sends a status-only update:
--    import_update_booking sets the status, releases the room assignments, keeps the existing stay
--    items as history and records the source category/rooms in the change record; the row is
--    updated with a warning, never quarantined. Cancellations apply in the first pass, before any
--    deferred row needing those rooms is retried.
-- 2. Cancelled/no-show rows hold no inventory, so the per-type capacity check does not apply to
--    them (stay items keep the 1-20 guest bounds). The plan imports such rows as history with a
--    single type-level item when one type can be determined (package label -> base category, or
--    a combination naming only that type); otherwise they stay quarantined.
-- 3. A checked-out stay listing several rooms that cannot be placed, whose guests fit in fewer of
--    those rooms, is quarantined with a specific reason: it may be a mid-stay room move.
-- Plan warnings are recorded with the row. Retry passes and the swap group are unchanged.

-- True for a checked-out stay listing several physical rooms whose guests would fit in all but the
-- smallest of them: the report cannot tell a mid-stay room move from a multi-room booking.
create function private.import_possible_room_move(p_property_id uuid, p_booking jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  with i as (
    select coalesce((e.value->>'adults')::integer, 0) + coalesce((e.value->>'children')::integer, 0) guests,
      t.max_occupancy cap, nullif(e.value->>'room_id', '') room
    from jsonb_array_elements(case when jsonb_typeof(p_booking->'items') = 'array'
      then p_booking->'items' else '[]'::jsonb end) e
    left join public.room_types t on t.id = nullif(e.value->>'room_type_id', '')::uuid
      and t.property_id = p_property_id
  )
  select coalesce(p_booking->>'status', '') = 'checked_out' and count(*) > 1 and count(room) = count(*)
    and count(cap) = count(*) and sum(guests) <= sum(cap) - min(cap)
  from i
$$;
revoke all on function private.import_possible_room_move(uuid, jsonb) from public, anon, authenticated;

create or replace function private.import_validate_booking(p_property_id uuid, p_row jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_name text := nullif(btrim(p_row->>'full_name'), '');
  v_email text := nullif(lower(btrim(p_row->>'email')), '');
  v_phone text := nullif(btrim(p_row->>'phone'), '');
  v_notes text := nullif(btrim(p_row->>'notes'), '');
  v_status public.reservation_status; v_arrival date; v_departure date;
  v_items jsonb; v_item jsonb; v_type public.room_types%rowtype;
  v_adults integer; v_children integer; v_room_id uuid;
begin
  if v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required';
  end if;
  if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_email_invalid';
  end if;
  if v_phone is not null and length(v_phone) > 40 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_phone_invalid';
  end if;
  if v_notes is not null and length(v_notes) > 4000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'notes_too_long';
  end if;
  if coalesce(p_row->>'arrival', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p_row->>'departure', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'dates_required';
  end if;
  v_status := (p_row->>'status')::public.reservation_status;
  v_arrival := (p_row->>'arrival')::date;
  v_departure := (p_row->>'departure')::date;
  if v_status is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'status_invalid';
  end if;
  if v_departure <= v_arrival or v_departure - v_arrival > 366 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid';
  end if;
  if p_row ? 'items' and jsonb_typeof(p_row->'items') = 'array' then
    v_items := p_row->'items';
  else
    v_items := jsonb_build_array(jsonb_build_object('room_type_id', p_row->'room_type_id',
      'room_id', null, 'adults', p_row->'adults', 'children', p_row->'children'));
  end if;
  if jsonb_array_length(v_items) not between 1 and 20 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'items_invalid';
  end if;
  for v_item in select value from jsonb_array_elements(v_items) loop
    select * into v_type from public.room_types
      where id = nullif(v_item->>'room_type_id', '')::uuid and property_id = p_property_id and active;
    if not found then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_invalid';
    end if;
    v_adults := (v_item->>'adults')::integer;
    v_children := (v_item->>'children')::integer;
    if v_adults is null or v_children is null or v_adults not between 1 and 20
       or v_children not between 0 and 20 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupants_invalid';
    end if;
    -- Cancelled/no-show stays hold no inventory: capacity applies only to committing stays.
    if v_status in ('pending', 'confirmed', 'in_house', 'checked_out')
       and v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_exceeded';
    end if;
    v_room_id := nullif(v_item->>'room_id', '')::uuid;
    if v_room_id is not null and not exists (select 1 from public.rooms
        where id = v_room_id and property_id = p_property_id and room_type_id = v_type.id and active) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid';
    end if;
  end loop;
  if (select count(distinct nullif(value->>'room_id', '')) from jsonb_array_elements(v_items))
     <> (select count(nullif(value->>'room_id', '')) from jsonb_array_elements(v_items)) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid';
  end if;
  return v_items;
end;
$$;

create or replace function private.import_booking(p_property_id uuid, p_row jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_source_id text := btrim(p_row->>'source_id');
  v_name text := nullif(btrim(p_row->>'full_name'), '');
  v_email text := nullif(lower(btrim(p_row->>'email')), '');
  v_phone text := nullif(btrim(p_row->>'phone'), '');
  v_notes text := nullif(btrim(p_row->>'notes'), '');
  v_hash text := p_row->>'row_hash';
  v_status public.reservation_status;
  v_type public.room_types%rowtype;
  v_arrival date; v_departure date; v_adults integer; v_children integer;
  v_guest_id uuid; v_reservation_id uuid; v_item_id uuid; v_code text; v_currency text;
  v_items jsonb; v_item jsonb; v_room_id uuid; v_nights daterange;
begin
  if v_source_id is null or length(v_source_id) not between 1 and 150 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'source_id_invalid';
  end if;
  if v_hash is null or v_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_hash_invalid';
  end if;
  if v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required';
  end if;
  if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_email_invalid';
  end if;
  if v_phone is not null and length(v_phone) > 40 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_phone_invalid';
  end if;
  if v_notes is not null and length(v_notes) > 4000 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'notes_too_long';
  end if;
  if coalesce(p_row->>'arrival', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p_row->>'departure', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'dates_required';
  end if;
  v_status := (p_row->>'status')::public.reservation_status;
  v_arrival := (p_row->>'arrival')::date;
  v_departure := (p_row->>'departure')::date;
  if v_status is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'status_invalid';
  end if;
  if v_departure <= v_arrival or v_departure - v_arrival > 366 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid';
  end if;
  v_nights := daterange(v_arrival, v_departure, '[)');

  -- Items: explicit list, or the legacy single type-level item.
  if p_row ? 'items' and jsonb_typeof(p_row->'items') = 'array' then
    v_items := p_row->'items';
  else
    v_items := jsonb_build_array(jsonb_build_object('room_type_id', p_row->'room_type_id',
      'room_id', null, 'adults', p_row->'adults', 'children', p_row->'children'));
  end if;
  if jsonb_array_length(v_items) not between 1 and 20 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'items_invalid';
  end if;
  -- Validate every item before writing anything.
  for v_item in select value from jsonb_array_elements(v_items) loop
    select * into v_type from public.room_types
      where id = nullif(v_item->>'room_type_id', '')::uuid and property_id = p_property_id and active;
    if not found then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_invalid';
    end if;
    v_adults := (v_item->>'adults')::integer;
    v_children := (v_item->>'children')::integer;
    if v_adults is null or v_children is null or v_adults not between 1 and 20
       or v_children not between 0 and 20 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupants_invalid';
    end if;
    -- Cancelled/no-show stays hold no inventory: capacity applies only to committing stays.
    if v_status in ('pending', 'confirmed', 'in_house', 'checked_out')
       and v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_exceeded';
    end if;
    v_room_id := nullif(v_item->>'room_id', '')::uuid;
    if v_room_id is not null and not exists (select 1 from public.rooms
        where id = v_room_id and property_id = p_property_id and room_type_id = v_type.id and active) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid';
    end if;
  end loop;
  if (select count(distinct nullif(value->>'room_id', '')) from jsonb_array_elements(v_items))
     <> (select count(nullif(value->>'room_id', '')) from jsonb_array_elements(v_items)) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_invalid';
  end if;

  insert into public.guests (property_id, full_name, email, phone, source, source_reference)
  values (p_property_id, v_name, v_email, v_phone, 'import', v_source_id)
  returning id into v_guest_id;
  select default_currency into v_currency from public.properties where id = p_property_id;
  v_code := 'R-' || lpad(nextval('public.reservation_code_seq')::text, 6, '0');
  insert into public.reservations (property_id, code, status, source, source_reference,
    primary_guest_id, currency, notes, idempotency_key, request_hash, created_by)
  values (p_property_id, v_code, v_status, 'import', v_source_id, v_guest_id, v_currency, v_notes,
    'import:cloudbeds:' || v_source_id, v_hash, auth.uid())
  returning id into v_reservation_id;

  for v_item in select value from jsonb_array_elements(v_items) loop
    v_room_id := nullif(v_item->>'room_id', '')::uuid;
    insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
    values (p_property_id, v_reservation_id, (v_item->>'room_type_id')::uuid, v_arrival, v_departure,
      (v_item->>'adults')::integer, (v_item->>'children')::integer)
    returning id into v_item_id;
    -- Only inventory-committing statuses hold rooms; cancelled/no-show keep the item as history.
    if v_status in ('pending', 'confirmed', 'in_house', 'checked_out') then
      if v_room_id is not null and (
        exists (select 1 from public.room_assignments a
          where a.room_id = v_room_id and a.released_at is null and a.nights && v_nights)
        or exists (select 1 from public.inventory_blocks b
          where b.room_id = v_room_id and b.released_at is null and b.nights && v_nights)) then
        raise exception using errcode = 'PT409', message = 'room_unavailable';
      end if;
      insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
      values (p_property_id, v_item_id, v_room_id, v_nights, auth.uid());
    end if;
  end loop;

  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'reservation.imported', 'reservation', v_reservation_id,
    jsonb_build_object('code', v_code, 'source_system', 'cloudbeds_reservations_xlsx',
      'source_id', v_source_id, 'status', v_status, 'items', jsonb_array_length(v_items)));
  return jsonb_build_object('reservation_id', v_reservation_id, 'code', v_code);
exception when exclusion_violation then
  raise exception using errcode = 'PT409', message = 'room_unavailable';
  when invalid_text_representation or numeric_value_out_of_range
  or invalid_datetime_format or datetime_field_overflow then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_malformed';
end;
$$;

create or replace function private.import_update_booking(
  p_property_id uuid, p_reservation_id uuid, p_link public.import_reservation_links, p_row jsonb,
  p_before jsonb default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_res public.reservations%rowtype; v_guest public.guests%rowtype;
  v_status public.reservation_status := (p_row->>'status')::public.reservation_status;
  v_arrival date := (p_row->>'arrival')::date; v_departure date := (p_row->>'departure')::date;
  v_nights daterange; v_commit boolean;
  v_items jsonb; v_item jsonb; v_before jsonb; v_after jsonb; v_changes jsonb := '[]'::jsonb;
  v_used uuid[] := '{}'::uuid[]; v_item_id uuid; v_room_id uuid; v_key text;
  v_prev jsonb; v_cur text[]; v_des text[]; v_reassign boolean;
  v_status_only boolean := coalesce((p_row->>'status_only')::boolean, false);
  v_new_notes text := nullif(btrim(p_row->>'notes'), ''); v_notes text; v_local boolean;
  v_import_prefix constant text := 'Importada desde el reporte de reservas de Cloudbeds.';
begin
  if v_status_only then
    -- A newer export cancels/no-shows the stay; allocation details may be uninterpretable.
    if v_status is null or v_status not in ('cancelled', 'no_show') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'status_only_invalid';
    end if;
  else
    v_items := private.import_validate_booking(p_property_id, p_row);
  end if;
  select * into v_res from public.reservations
    where id = p_reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  v_before := coalesce(p_before, private.import_reservation_snapshot(p_reservation_id));
  v_local := v_res.revision <> coalesce(p_link.reservation_revision, 1);
  v_nights := daterange(v_arrival, v_departure, '[)');
  v_commit := v_status in ('pending', 'confirmed', 'in_house', 'checked_out');

  if not v_status_only then
  -- Current physical placement per active item, captured before anything is released.
  select coalesce(jsonb_object_agg(s.id, a.room_id), '{}'::jsonb) into v_prev
    from public.stay_items s join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
    where s.reservation_id = p_reservation_id and s.removed_at is null;
  select coalesce(array_agg(coalesce(a.room_id::text, 'type:' || s.room_type_id::text) || '@' || a.nights::text
      order by 1), '{}') into v_cur
    from public.stay_items s join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
    where s.reservation_id = p_reservation_id and s.removed_at is null;
  select coalesce(array_agg(coalesce(nullif(value->>'room_id', ''), 'type:' || (value->>'room_type_id'))
      || '@' || v_nights::text order by 1), '{}') into v_des
    from jsonb_array_elements(v_items) where v_commit;
  v_reassign := (select array_agg(x order by x) from unnest(v_cur) x) is distinct from
                (select array_agg(x order by x) from unnest(v_des) x);
  if v_reassign then
    update public.room_assignments set released_at = now()
      where released_at is null and stay_item_id in (select id from public.stay_items
        where reservation_id = p_reservation_id and removed_at is null);
  end if;

  -- Stay items: keep ids where the room (or else the room type) still matches.
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_room_id := nullif(v_item->>'room_id', '')::uuid;
    v_item_id := null;
    if v_room_id is not null then
      select s.id into v_item_id from public.stay_items s
        where s.reservation_id = p_reservation_id and s.removed_at is null
          and s.room_type_id = (v_item->>'room_type_id')::uuid and not (s.id = any(v_used))
          and v_prev->>(s.id::text) = v_room_id::text
        order by s.created_at, s.id limit 1;
    end if;
    if v_item_id is null then
      select s.id into v_item_id from public.stay_items s
        where s.reservation_id = p_reservation_id and s.removed_at is null
          and s.room_type_id = (v_item->>'room_type_id')::uuid and not (s.id = any(v_used))
        order by (v_prev->>(s.id::text)) is not null, s.created_at, s.id limit 1;
    end if;
    if v_item_id is null then
      insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
      values (p_property_id, p_reservation_id, (v_item->>'room_type_id')::uuid, v_arrival, v_departure,
        (v_item->>'adults')::integer, (v_item->>'children')::integer)
      returning id into v_item_id;
    else
      update public.stay_items set arrival = v_arrival, departure = v_departure,
        adults = (v_item->>'adults')::integer, children = (v_item->>'children')::integer
      where id = v_item_id and (arrival, departure, adults, children)
        is distinct from (v_arrival, v_departure, (v_item->>'adults')::integer, (v_item->>'children')::integer);
    end if;
    v_used := v_used || v_item_id;
    if v_reassign and v_commit then
      if v_room_id is not null and (
        exists (select 1 from public.room_assignments a
          where a.room_id = v_room_id and a.released_at is null and a.nights && v_nights)
        or exists (select 1 from public.inventory_blocks b
          where b.room_id = v_room_id and b.released_at is null and b.nights && v_nights)) then
        raise exception using errcode = 'PT409', message = 'room_unavailable';
      end if;
      insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
      values (p_property_id, v_item_id, v_room_id, v_nights, auth.uid());
    end if;
  end loop;
  -- Items the source no longer lists: released and removed (history kept).
  update public.room_assignments set released_at = now()
    where released_at is null and stay_item_id in (select id from public.stay_items
      where reservation_id = p_reservation_id and removed_at is null and not (id = any(v_used)));
  update public.stay_items set removed_at = now()
    where reservation_id = p_reservation_id and removed_at is null and not (id = any(v_used));
  else
    -- Status-only: release the rooms; the existing stays remain as history, unchanged.
    update public.room_assignments set released_at = now()
      where released_at is null and stay_item_id in (select id from public.stay_items
        where reservation_id = p_reservation_id and removed_at is null);
  end if;

  -- Status: a historical source fact; no lifecycle effects are replayed.
  if v_res.status is distinct from v_status then
    update public.reservations set status = v_status where id = p_reservation_id;
  end if;

  -- Imported guest contact (only the guest this import created).
  select * into v_guest from public.guests where id = v_res.primary_guest_id;
  if found and not v_status_only and v_guest.source = 'import' and v_guest.source_reference = p_link.source_id
     and (v_guest.full_name, v_guest.email, v_guest.phone) is distinct from
       (btrim(p_row->>'full_name'), nullif(lower(btrim(p_row->>'email')), ''), nullif(btrim(p_row->>'phone'), '')) then
    update public.guests set full_name = btrim(p_row->>'full_name'),
      email = nullif(lower(btrim(p_row->>'email')), ''), phone = nullif(btrim(p_row->>'phone'), ''),
      revision = revision + 1, updated_at = now()
    where id = v_guest.id;
  end if;

  -- Notes: replace only the imported block; staff text is never erased.
  v_notes := v_res.notes;
  if v_new_notes is not null then
    if v_notes is null or v_notes = coalesce(p_link.imported_notes, '')
       or (p_link.imported_notes is null and v_notes like v_import_prefix || '%' and position(E'\n' in v_notes) = 0) then
      v_notes := v_new_notes;
    elsif p_link.imported_notes is not null and left(v_notes, length(p_link.imported_notes)) = p_link.imported_notes then
      v_notes := v_new_notes || substr(v_notes, length(p_link.imported_notes) + 1);
    end if;
    v_notes := left(v_notes, 4000);
  end if;

  update public.reservations set notes = v_notes, revision = revision + 1, updated_at = now()
    where id = p_reservation_id returning * into v_res;

  v_after := private.import_reservation_snapshot(p_reservation_id);
  for v_key in select jsonb_object_keys(v_after) loop
    if (v_before->v_key) is distinct from (v_after->v_key) then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', v_key, 'before', v_before->v_key, 'after', v_after->v_key));
    end if;
  end loop;
  if v_status_only then
    v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'source', 'before', null,
      'after', jsonb_build_object('category', p_row->>'source_category', 'rooms', p_row->>'source_rooms')));
  end if;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'reservation.import_updated', 'reservation', p_reservation_id,
    jsonb_build_object('code', v_res.code, 'source_system', 'cloudbeds_reservations_xlsx',
      'source_id', p_link.source_id, 'changes', v_changes, 'local_modified', v_local));
  return jsonb_build_object('changes', v_changes, 'local_modified', v_local,
    'revision', v_res.revision, 'notes', v_notes, 'imported_notes', v_new_notes);
end;
$$;

create or replace function private.import_apply_row(
  p_property_id uuid, p_batch_id uuid, p_currency text, p_row jsonb, p_final boolean,
  p_before jsonb default null
) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row jsonb := p_row;
  v_link public.import_reservation_links%rowtype; v_booking jsonb;
  v_outcome text; v_fin text; v_reasons jsonb; v_reservation_id uuid; v_code text;
  v_summary_id uuid; v_evidence jsonb; v_source_id text;
  v_detail text; v_message text; v_update jsonb; v_changes jsonb;
  v_current public.finance_import_summaries%rowtype; v_versions integer;
  v_retry boolean := false;
begin
  v_outcome := coalesce(v_row->>'outcome', '');
  v_reasons := coalesce(v_row->'reasons', '[]'::jsonb);
  v_source_id := nullif(btrim(v_row->>'source_id'), '');
  v_reservation_id := null; v_code := null; v_summary_id := null; v_fin := 'skipped'; v_changes := '[]'::jsonb;
  if v_outcome not in ('ready', 'duplicate_in_file', 'quarantined')
     or coalesce(v_row->>'row_hash', '') !~ '^[0-9a-f]{64}$'
     or jsonb_typeof(v_row->'source_data') is distinct from 'object'
     or jsonb_typeof(v_reasons) is distinct from 'array' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_invalid',
      hint = coalesce(v_row->>'row_number', '?');
  end if;

  if v_outcome = 'ready' then
    if v_source_id is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_invalid',
        hint = coalesce(v_row->>'row_number', '?');
    end if;
    select * into v_link from public.import_reservation_links
      where property_id = p_property_id and source_system = 'cloudbeds_reservations_xlsx'
        and source_id = v_source_id;
    if found then
      v_reservation_id := v_link.reservation_id;
      select code into v_code from public.reservations where id = v_link.reservation_id;
      if v_link.row_hash = v_row->>'row_hash' then
        v_outcome := 'already_imported';
      elsif jsonb_typeof(v_row->'booking') is distinct from 'object' then
        v_outcome := 'quarantined';
        v_reservation_id := null; v_code := null;
        v_reasons := v_reasons || jsonb_build_array(jsonb_build_object('code', 'update_unavailable',
          'message', 'La fila cambió desde la importación anterior pero no se puede interpretar; la reserva no se modificó.'));
      else
        -- Newer source version: Cloudbeds prevails for the fields it owns.
        begin
          v_update := private.import_update_booking(p_property_id, v_link.reservation_id, v_link,
            v_row->'booking', p_before->v_source_id);
          perform private.check_inventory_scope(p_property_id, v_link.reservation_id);
          update public.import_reservation_links set row_hash = v_row->>'row_hash', batch_id = p_batch_id,
            reservation_revision = (v_update->>'revision')::integer,
            imported_notes = v_update->>'imported_notes', updated_at = now()
          where property_id = p_property_id and source_system = 'cloudbeds_reservations_xlsx'
            and source_id = v_source_id;
          v_changes := v_update->'changes';
          v_outcome := 'updated';
          if (v_update->>'local_modified')::boolean then
            v_reasons := v_reasons || jsonb_build_array(jsonb_build_object('code', 'local_modification',
              'message', 'Modificada localmente; Cloudbeds prevalece.'));
          end if;
        exception when sqlstate 'PT409' or sqlstate 'PT422' or sqlstate 'PT404' or exclusion_violation then
          get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
          if v_message like '%no_overlap%' then v_message := 'room_unavailable'; end if;
        v_retry := v_message in ('room_unavailable', 'inventory_unavailable');
          v_outcome := 'quarantined';
          v_changes := '[]'::jsonb;
          v_reasons := v_reasons || jsonb_build_array(jsonb_build_object(
            'code', case when v_message = 'validation_failed' then coalesce(nullif(v_detail, ''), v_message)
              else v_message end,
            'message', 'La reserva no se actualizó: ' || case
              when v_message = 'room_unavailable' then 'la habitación ya está ocupada o bloqueada en esas noches.'
              when v_message = 'inventory_unavailable' then 'no hay disponibilidad del tipo de habitación para esas noches.'
              else 'la base de datos rechazó el cambio (' || coalesce(nullif(v_detail, ''), v_message) || ').' end
              || ' Queda igual que antes.'));
        end;
      end if;
    else
      v_booking := (v_row->'booking') || jsonb_build_object('source_id', v_source_id,
        'row_hash', v_row->>'row_hash');
      begin
        v_evidence := private.import_booking(p_property_id, v_booking);
        perform private.check_inventory_scope(p_property_id, (v_evidence->>'reservation_id')::uuid);
        v_reservation_id := (v_evidence->>'reservation_id')::uuid;
        v_code := v_evidence->>'code';
        insert into public.import_reservation_links (property_id, source_system, source_id,
          reservation_id, row_hash, batch_id, reservation_revision, imported_notes)
        values (p_property_id, 'cloudbeds_reservations_xlsx', v_source_id, v_reservation_id,
          v_row->>'row_hash', p_batch_id,
          (select revision from public.reservations where id = v_reservation_id),
          nullif(btrim(v_booking->>'notes'), ''));
        v_outcome := 'created';
      exception when sqlstate 'PT409' or sqlstate 'PT422' then
        get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
        v_retry := v_message in ('room_unavailable', 'inventory_unavailable');
        v_outcome := 'quarantined';
        v_reservation_id := null; v_code := null;
        v_reasons := v_reasons || jsonb_build_array(jsonb_build_object(
          'code', case when v_message = 'validation_failed' then coalesce(nullif(v_detail, ''), v_message)
            else v_message end,
          'message', case when v_message = 'room_unavailable'
            then 'La habitación ya está ocupada o bloqueada en esas noches; la reserva no se importó.'
            when v_message = 'inventory_unavailable'
            then 'No hay disponibilidad del tipo de habitación para esas noches; la reserva no se importó.'
            else 'La base de datos rechazó la reserva (' || coalesce(nullif(v_detail, ''), v_message) || ').' end));
      end;
    end if;

    -- Room/capacity failures may clear when later rows release or move rooms: defer them.
  if v_retry and not p_final then
    return false;
  end if;
  -- Final room failure of a past stay listing several rooms that fit its guests in fewer rooms:
  -- likely a mid-stay room move, which the report cannot distinguish. Never guessed.
  if v_outcome = 'quarantined' and v_message = 'room_unavailable'
     and private.import_possible_room_move(p_property_id, v_row->'booking') then
    v_reasons := (v_reasons - (jsonb_array_length(v_reasons) - 1)) || jsonb_build_array(jsonb_build_object(
      'code', 'possible_room_move',
      'message', 'Varias habitaciones en la misma estadía: puede ser un cambio de habitación; revise manualmente.'));
  end if;
  -- Non-blocking notes from the plan (history type inferred, status-only update...).
  if v_outcome in ('created', 'updated') and jsonb_typeof(v_row->'booking'->'warnings') = 'array' then
    v_reasons := v_reasons || (v_row->'booking'->'warnings');
  end if;

  -- Updated rows: a changed amount/status becomes a new evidence version.
    if v_outcome = 'updated' then
      v_fin := 'none';
      v_current := null;
      select * into v_current from public.finance_import_summaries
        where property_id = p_property_id and source = 'cloudbeds_reservations_xlsx'
          and reservation_id = v_link.reservation_id and superseded_by is null
        order by created_at desc, id desc limit 1;
      if p_currency is null or jsonb_typeof(v_row->'summary') is distinct from 'object' then
        if v_current.id is not null then v_fin := 'already_recorded'; v_summary_id := v_current.id;
        elsif coalesce(v_row->>'financial', 'none') <> 'none' then v_fin := 'pending_currency'; end if;
      elsif v_current.id is not null and v_current.currency is not distinct from p_currency
        and v_current.source_status = v_row->'summary'->>'source_status'
        and v_current.total_minor is not distinct from v_row->'summary'->>'total_minor'
        and v_current.paid_minor is not distinct from v_row->'summary'->>'paid_minor'
        and v_current.reported_balance_minor is not distinct from v_row->'summary'->>'reported_balance_minor' then
        v_fin := 'already_recorded'; v_summary_id := v_current.id;
      elsif v_current.id is not null and exists (select 1 from public.finance_import_reconciliations r
          where r.property_id = p_property_id and r.summary_id = v_current.id) then
        v_summary_id := v_current.id;
        if v_current.total_minor is not distinct from v_row->'summary'->>'total_minor'
           and v_current.paid_minor is not distinct from v_row->'summary'->>'paid_minor'
           and v_current.reported_balance_minor is not distinct from v_row->'summary'->>'reported_balance_minor' then
          v_fin := 'already_recorded';
        else
          v_fin := 'changed_after_reconciliation';
          v_reasons := v_reasons || jsonb_build_array(jsonb_build_object('code', 'amount_changed_after_reconciliation',
            'message', 'Monto cambió tras conciliación; el saldo conciliado no se modificó. Revíselo manualmente.'));
        end if;
      else
        select count(*) into v_versions from public.finance_import_summaries
          where property_id = p_property_id and source = 'cloudbeds_reservations_xlsx'
            and reservation_id = v_link.reservation_id;
        v_evidence := public.finance_mutate(p_property_id, 'import_summary',
          'import-summary:cloudbeds:' || v_source_id || case when v_versions = 0 then '' else '#v' || (v_versions + 1) end,
          jsonb_build_object('reservation_id', v_link.reservation_id, 'currency', p_currency,
            'source', 'cloudbeds_reservations_xlsx',
            'source_reference', v_source_id || case when v_versions = 0 then '' else '#v' || (v_versions + 1) end,
            'source_status', v_row->'summary'->>'source_status',
            'total_minor', v_row->'summary'->'total_minor',
            'paid_minor', v_row->'summary'->'paid_minor',
            'reported_balance_minor', v_row->'summary'->'reported_balance_minor'));
        v_summary_id := (v_evidence->>'evidence_id')::uuid;
        if v_current.id is not null then
          update public.finance_import_summaries set superseded_by = v_summary_id, superseded_at = now()
            where id = v_current.id;
          v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'amounts',
            'before', jsonb_build_object('currency', v_current.currency, 'total_minor', v_current.total_minor,
              'paid_minor', v_current.paid_minor, 'reported_balance_minor', v_current.reported_balance_minor),
            'after', jsonb_build_object('currency', p_currency, 'total_minor', v_row->'summary'->'total_minor',
              'paid_minor', v_row->'summary'->'paid_minor',
              'reported_balance_minor', v_row->'summary'->'reported_balance_minor')));
        end if;
        v_fin := 'recorded';
      end if;
    end if;

    -- Financial evidence: never a ledger entry; only with an owner-confirmed currency.
    if v_outcome in ('created', 'already_imported') then
      v_fin := coalesce(v_row->>'financial', 'none');
      if v_fin = 'ready' then
        if p_currency is null or jsonb_typeof(v_row->'summary') is distinct from 'object' then
          raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'summary_invalid',
            hint = coalesce(v_row->>'row_number', '?');
        end if;
        select id into v_summary_id from public.finance_import_summaries
          where property_id = p_property_id and source = 'cloudbeds_reservations_xlsx'
            and source_reference = v_source_id;
        if found then
          v_fin := 'already_recorded';
        else
          v_evidence := public.finance_mutate(p_property_id, 'import_summary',
            'import-summary:cloudbeds:' || v_source_id,
            jsonb_build_object('reservation_id', v_reservation_id, 'currency', p_currency,
              'source', 'cloudbeds_reservations_xlsx', 'source_reference', v_source_id,
              'source_status', v_row->'summary'->>'source_status',
              'total_minor', v_row->'summary'->'total_minor',
              'paid_minor', v_row->'summary'->'paid_minor',
              'reported_balance_minor', v_row->'summary'->'reported_balance_minor'));
          v_summary_id := (v_evidence->>'evidence_id')::uuid;
          v_fin := 'recorded';
        end if;
      elsif v_fin in ('pending_currency', 'already_recorded') then
        -- Evidence recorded by an earlier batch stays exactly as it was.
        select id into v_summary_id from public.finance_import_summaries
          where property_id = p_property_id and source = 'cloudbeds_reservations_xlsx'
            and source_reference = v_source_id;
        if found then v_fin := 'already_recorded';
        elsif p_currency is null then v_fin := 'pending_currency';
        else
          raise exception using errcode = 'PT409', message = 'stale_revision',
            hint = coalesce(v_row->>'row_number', '?');
        end if;
      elsif v_fin <> 'none' then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_invalid',
          hint = coalesce(v_row->>'row_number', '?');
      end if;
    end if;
  end if;

  insert into public.import_rows (property_id, batch_id, row_number, source_id, row_hash, outcome,
    reasons, financial_outcome, reservation_id, reservation_code, summary_id, source_data, changes)
  values (p_property_id, p_batch_id, (v_row->>'row_number')::integer, v_source_id, v_row->>'row_hash',
    v_outcome, v_reasons, v_fin, v_reservation_id, v_code, v_summary_id, v_row->'source_data', v_changes);
  return true;
end;
$$;
