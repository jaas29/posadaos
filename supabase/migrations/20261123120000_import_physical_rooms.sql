-- Cloudbeds import with physical rooms (optional "Nombre o número de habitación" column).
--
-- private.import_booking now accepts `items`: one stay item per source room, each with its own
-- room type, optional physical room and share of the guests. Without `items` it behaves exactly
-- as before (one type-level item from room_type_id/adults/children).
--
-- Physical rooms are validated here, inside import_apply_batch's per-row savepoint: the room
-- must belong to the property, be active and match the item's type (PT422 room_invalid), and
-- must not overlap an active assignment or an unreleased block (PT409 room_unavailable). Either
-- error quarantines only that row. The scoped type check (check_inventory_scope) and the single
-- final reconcile from 20261121120000 are unchanged.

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
    if v_adults + v_children > v_type.max_occupancy then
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
revoke all on function private.import_booking(uuid, jsonb) from public, anon, authenticated;
