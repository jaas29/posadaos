-- Updates from newer Cloudbeds reservation-report exports (Cloudbeds stays authoritative).
--
-- A source row whose hash changed since its previous import now UPDATES the imported
-- reservation instead of being quarantined:
--   * Cloudbeds-owned fields: status, dates, stay items/room types/physical rooms and their
--     guest split, adults/children, the imported guest's name/email/phone and the imported
--     notes block. Reservation id/code, staff notes, tasks, folios, messages and history stay.
--   * Status is a historical source fact: no stay events, check-in/out, charges or refunds.
--   * Rooms change inside the row's savepoint; an overlapping room or type shortage quarantines
--     the row and leaves the reservation exactly as before (scoped per-row check + one final
--     reconcile, as in 20261121120000).
--   * Money stays evidence: a changed total/paid/balance records a new summary version and marks
--     the previous one superseded (the only permitted change to a summary). A reconciled
--     summary is never superseded; the row is flagged "monto cambió tras conciliación".
--   * Local modifications (reservation revision moved since the import) are still overwritten
--     for the owned fields and listed as "modificada localmente; Cloudbeds prevalece".
--   * Rows missing from a newer export are never touched. Same file again = no-op.
-- Also: per-room occupancy for large multi-room groups (application plan), a distinct
-- room_unavailable message, and each batch's data date (latest booking date in the file and an
-- optional owner-confirmed export date).

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------
alter table public.finance_import_summaries
  add column superseded_by uuid references public.finance_import_summaries (id),
  add column superseded_at timestamptz,
  add constraint finance_import_summaries_superseded check (
    (superseded_by is null and superseded_at is null)
    or (superseded_by is not null and superseded_at is not null and superseded_by <> id));

-- Imported evidence stays immutable except for one transition: an unreconciled current summary
-- may be marked superseded by a newer version from a later export.
create function private.finance_import_summary_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if TG_OP = 'UPDATE' and OLD.superseded_by is null and NEW.superseded_by is not null
     and NEW.superseded_at is not null
     and (to_jsonb(NEW) - 'superseded_by' - 'superseded_at') = (to_jsonb(OLD) - 'superseded_by' - 'superseded_at')
     and not exists (select 1 from public.finance_import_reconciliations r
       where r.property_id = OLD.property_id and r.summary_id = OLD.id)
     and exists (select 1 from public.finance_import_summaries n
       where n.id = NEW.superseded_by and n.property_id = OLD.property_id
         and n.reservation_id = OLD.reservation_id and n.source = OLD.source and n.superseded_by is null) then
    return NEW;
  end if;
  raise exception using errcode = '42501', message = 'financial_history_immutable';
end;
$$;
drop trigger financial_import_history_immutable on public.finance_import_summaries;
create trigger financial_import_history_immutable before update or delete on public.finance_import_summaries
  for each row execute function private.finance_import_summary_guard();
revoke all on function private.finance_import_summary_guard() from public, anon, authenticated;

alter table public.import_rows drop constraint import_rows_outcome_check;
alter table public.import_rows add constraint import_rows_outcome_check check (outcome in
  ('created', 'already_imported', 'updated', 'changed_since_import', 'duplicate_in_file', 'quarantined'));
alter table public.import_rows drop constraint import_rows_financial_outcome_check;
alter table public.import_rows add constraint import_rows_financial_outcome_check check (financial_outcome in
  ('recorded', 'already_recorded', 'pending_currency', 'none', 'skipped', 'changed_after_reconciliation'));
alter table public.import_rows
  add column changes jsonb not null default '[]'::jsonb check (jsonb_typeof(changes) = 'array');

alter table public.import_batches
  add column updated_count integer not null default 0,
  add column latest_booked_on date,
  add column export_date date;

alter table public.import_reservation_links
  add column reservation_revision integer check (reservation_revision is null or reservation_revision >= 1),
  add column imported_notes text,
  add column updated_at timestamptz;

-- ---------------------------------------------------------------------------
-- Shared validation of an import booking payload (same rules as private.import_booking).
-- Returns the stay items to write.
-- ---------------------------------------------------------------------------
create function private.import_validate_booking(p_property_id uuid, p_row jsonb) returns jsonb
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
  return v_items;
end;
$$;

-- Cloudbeds-owned facts of a reservation, for before/after change records.
create function private.import_reservation_snapshot(p_reservation_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'status', r.status,
    'arrival', (select min(s.arrival) from public.stay_items s where s.reservation_id = r.id and s.removed_at is null),
    'departure', (select max(s.departure) from public.stay_items s where s.reservation_id = r.id and s.removed_at is null),
    'rooms', coalesce((select string_agg(coalesce(x.code, t.code), ', ' order by coalesce(x.sort_order, 9999), t.sort_order, coalesce(x.code, t.code))
      from public.stay_items s join public.room_types t on t.id = s.room_type_id
      left join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
      left join public.rooms x on x.id = a.room_id
      where s.reservation_id = r.id and s.removed_at is null), ''),
    'adults', (select coalesce(sum(s.adults), 0) from public.stay_items s where s.reservation_id = r.id and s.removed_at is null),
    'children', (select coalesce(sum(s.children), 0) from public.stay_items s where s.reservation_id = r.id and s.removed_at is null),
    'guest_name', g.full_name, 'email', g.email, 'phone', g.phone)
  from public.reservations r left join public.guests g on g.id = r.primary_guest_id
  where r.id = p_reservation_id
$$;

-- ---------------------------------------------------------------------------
-- Apply a newer source version to an imported reservation. Caller holds the inventory lock and
-- runs this inside the row's savepoint. Returns {changes, local_modified, revision, notes}.
-- ---------------------------------------------------------------------------
create function private.import_update_booking(
  p_property_id uuid, p_reservation_id uuid, p_link public.import_reservation_links, p_row jsonb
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
  v_new_notes text := nullif(btrim(p_row->>'notes'), ''); v_notes text; v_local boolean;
  v_import_prefix constant text := 'Importada desde el reporte de reservas de Cloudbeds.';
begin
  v_items := private.import_validate_booking(p_property_id, p_row);
  select * into v_res from public.reservations
    where id = p_reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  v_before := private.import_reservation_snapshot(p_reservation_id);
  v_local := v_res.revision <> coalesce(p_link.reservation_revision, 1);
  v_nights := daterange(v_arrival, v_departure, '[)');
  v_commit := v_status in ('pending', 'confirmed', 'in_house', 'checked_out');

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

  -- Status: a historical source fact; no lifecycle effects are replayed.
  if v_res.status is distinct from v_status then
    update public.reservations set status = v_status where id = p_reservation_id;
  end if;

  -- Imported guest contact (only the guest this import created).
  select * into v_guest from public.guests where id = v_res.primary_guest_id;
  if found and v_guest.source = 'import' and v_guest.source_reference = p_link.source_id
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
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'reservation.import_updated', 'reservation', p_reservation_id,
    jsonb_build_object('code', v_res.code, 'source_system', 'cloudbeds_reservations_xlsx',
      'source_id', p_link.source_id, 'changes', v_changes, 'local_modified', v_local));
  return jsonb_build_object('changes', v_changes, 'local_modified', v_local,
    'revision', v_res.revision, 'notes', v_notes, 'imported_notes', v_new_notes);
end;
$$;
revoke all on function private.import_validate_booking(uuid, jsonb), private.import_reservation_snapshot(uuid),
  private.import_update_booking(uuid, uuid, public.import_reservation_links, jsonb) from public, anon, authenticated;

-- Data date of the imported Cloudbeds snapshot, readable by any staff who can view reservations
-- (batches themselves remain owner-only). Null when the property has no import.
create function public.import_data_freshness(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_batch public.import_batches%rowtype;
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  select * into v_batch from public.import_batches
    where property_id = p_property_id and created_count + updated_count + existing_count > 0
    order by coalesce(export_date, latest_booked_on, created_at::date) desc, created_at desc limit 1;
  if not found then return null; end if;
  return jsonb_build_object('as_of', coalesce(v_batch.export_date, v_batch.latest_booked_on),
    'confirmed', v_batch.export_date is not null, 'imported_at', v_batch.created_at);
end;
$$;
revoke all on function public.import_data_freshness(uuid) from public, anon;
grant execute on function public.import_data_freshness(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Finance readers ignore superseded evidence; a superseded summary cannot be reconciled.
-- Identical to 20261102153200_p07_finance_ledger.sql except the superseded_by conditions.
-- ---------------------------------------------------------------------------

create or replace function private.finance_summary(p_property_id uuid,p_reservation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('reservation_id',p_reservation_id,'folios',coalesce((select jsonb_agg(
  jsonb_build_object('folio_id',f.id,'currency',f.currency,'revision',f.revision,'balance_minor',
   coalesce((select sum(e.amount_minor)::text from public.financial_entries e where e.folio_id=f.id),'0')) order by f.id)
  from public.folios f where f.property_id=p_property_id and f.reservation_id=p_reservation_id),'[]'::jsonb),
  'unreconciled',not exists(select 1 from public.folios where property_id=p_property_id and reservation_id=p_reservation_id)
   or exists(select 1 from public.finance_import_summaries s where s.property_id=p_property_id and s.reservation_id=p_reservation_id
    and s.superseded_by is null
    and not exists(select 1 from public.finance_import_reconciliations r where r.property_id=s.property_id and r.summary_id=s.id)));
$$;
-- Atomic checkout reader, called only from coordinator-owned lifecycle transactions.

create or replace function public.finance_reconcile_import(
 p_property_id uuid,p_summary_id uuid,p_idempotency_key text,p_currency text,
 p_opening_amount_minor text,p_reason text,p_confirm_reported_balance boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 v_hash text;v_request public.finance_requests%rowtype;v_reservation_id uuid;
 v_summary public.finance_import_summaries%rowtype;v_folio public.folios%rowtype;
 v_entry_id uuid;v_reconciliation_id uuid;v_result jsonb;v_amount bigint;
begin
 if auth.uid() is null then raise exception using errcode='PT401',message='not_authenticated'; end if;
 if not private.has_permission(p_property_id,'finance.reverse') then
  raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200
  or p_reason is null or length(btrim(p_reason)) not between 1 and 1000
  or p_confirm_reported_balance is distinct from true
  or p_currency is null or p_currency !~ '^[A-Z]{3}$'
  or p_opening_amount_minor is null or length(p_opening_amount_minor)>20
  or p_opening_amount_minor !~ '^-?(0|[1-9][0-9]*)$' then
  raise exception using errcode='PT422',message='validation_failed',detail='reconciliation_input_invalid'; end if;
 v_hash:=md5(jsonb_build_object('action','reconcile_import','summary_id',p_summary_id,'currency',p_currency,
  'opening_amount_minor',p_opening_amount_minor,'reason',p_reason,'confirm_reported_balance',p_confirm_reported_balance)::text);
 perform pg_advisory_xact_lock(hashtextextended('finance-request:'||p_property_id::text||':'||p_idempotency_key,0));
 select * into v_request from public.finance_requests where property_id=p_property_id and idempotency_key=p_idempotency_key;
 if found then
  if v_request.request_hash<>v_hash then raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
  return v_request.result||'{"replayed":true}'::jsonb;
 end if;
 select reservation_id into v_reservation_id from public.finance_import_summaries
  where id=p_summary_id and property_id=p_property_id;
 if not found then raise exception using errcode='PT404',message='import_summary_not_found'; end if;
 perform 1 from public.reservations where id=v_reservation_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
 perform 1 from public.folios where property_id=p_property_id and reservation_id=v_reservation_id order by id for update;
 select * into v_summary from public.finance_import_summaries where id=p_summary_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='import_summary_not_found'; end if;
 if v_summary.superseded_by is not null then
  raise exception using errcode='PT409',message='import_summary_superseded'; end if;
 if not private.has_permission(p_property_id,'finance.reverse') then
  raise exception using errcode='PT403',message='permission_denied'; end if;
 if v_summary.reported_balance_minor is null then
  raise exception using errcode='PT422',message='validation_failed',detail='reported_balance_missing'; end if;
 if v_summary.currency is not null and v_summary.currency is distinct from p_currency then
  raise exception using errcode='PT422',message='validation_failed',detail='source_currency_mismatch'; end if;
 if not exists(select 1 from public.finance_currencies where property_id=p_property_id and currency=p_currency) then
  raise exception using errcode='PT422',message='validation_failed',detail='currency_not_configured'; end if;
 if exists(select 1 from public.finance_import_reconciliations where property_id=p_property_id and summary_id=p_summary_id) then
  raise exception using errcode='PT409',message='import_summary_already_reconciled'; end if;
 if exists(select 1 from public.finance_import_summaries s where s.property_id=p_property_id
  and s.reservation_id=v_reservation_id and s.id<>p_summary_id
  and s.superseded_by is null
  and (s.currency=p_currency or s.currency is null)) then
  raise exception using errcode='PT409',message='multiple_import_summaries_need_batch_reconciliation'; end if;
 begin
  v_amount:=p_opening_amount_minor::bigint;
  if v_amount=-9223372036854775808 then raise exception using errcode='PT422',message='validation_failed',detail='amount_out_of_range'; end if;
  if v_amount is distinct from v_summary.reported_balance_minor::bigint then
   raise exception using errcode='PT422',message='validation_failed',detail='reported_balance_mismatch'; end if;
 exception when numeric_value_out_of_range then
  raise exception using errcode='PT422',message='validation_failed',detail='amount_out_of_range';
 end;
 insert into public.folios(property_id,reservation_id,currency)
  values(p_property_id,v_reservation_id,p_currency) on conflict(reservation_id,currency) do nothing;
 select * into v_folio from public.folios where property_id=p_property_id and reservation_id=v_reservation_id
  and currency=p_currency for update;
 if not found then raise exception using errcode='PT500',message='folio_open_failed'; end if;
 if exists(select 1 from public.financial_entries where folio_id=v_folio.id) then
  raise exception using errcode='PT409',message='folio_has_existing_entries'; end if;
 if v_amount<>0 then
  insert into public.financial_entries(property_id,folio_id,kind,amount_minor,currency,description,reverses_entry_id,
   source,source_reference,created_by,occurred_at,reason,payment_method,is_deposit)
  values(p_property_id,v_folio.id,'adjustment',v_amount,p_currency,'Saldo inicial importado',null,
   'import_opening',p_summary_id::text,auth.uid(),clock_timestamp(),btrim(p_reason),null,false)
  returning id into v_entry_id;
  update public.folios set revision=revision+1 where id=v_folio.id returning * into v_folio;
 end if;
 insert into public.finance_import_reconciliations(property_id,reservation_id,summary_id,folio_id,confirmed_currency,
  opening_amount_minor,financial_entry_id,reason,confirmed_by)
 values(p_property_id,v_reservation_id,p_summary_id,v_folio.id,p_currency,v_amount,v_entry_id,btrim(p_reason),auth.uid())
 returning id into v_reconciliation_id;
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),'finance.reconcile_import','finance_import_summary',p_summary_id,
  jsonb_build_object('reconciliation_id',v_reconciliation_id,'folio_id',v_folio.id,'currency',p_currency,
   'opening_amount_minor',v_amount::text,'financial_entry_id',v_entry_id,'reason',btrim(p_reason)));
 v_result:=jsonb_build_object('summary_id',p_summary_id,'reconciliation_id',v_reconciliation_id,'folio_id',v_folio.id,
  'currency',p_currency,'opening_amount_minor',v_amount::text,'financial_entry_id',v_entry_id,
  'revision',v_folio.revision,'replayed',false);
 insert into public.finance_requests(property_id,idempotency_key,request_hash,result,actor_id)
 values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='PT422',message='validation_failed',detail='reconciliation_input_invalid';
end;
$$;

-- ---------------------------------------------------------------------------
-- import_apply_batch: 20261121120000 plus source updates, the room_unavailable message
-- and the batch data date.
-- ---------------------------------------------------------------------------

create or replace function public.import_apply_batch(p_property_id uuid, p_idempotency_key text, p_batch jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_batch public.import_batches%rowtype; v_batch_id uuid; v_row jsonb;
  v_currency text := nullif(p_batch->>'confirmed_currency', '');
  v_link public.import_reservation_links%rowtype; v_booking jsonb;
  v_outcome text; v_fin text; v_reasons jsonb; v_reservation_id uuid; v_code text;
  v_summary_id uuid; v_evidence jsonb; v_source_id text;
  v_detail text; v_message text; v_update jsonb; v_changes jsonb;
  v_current public.finance_import_summaries%rowtype; v_versions integer; v_latest date; v_export date;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'migration.execute') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  -- Checks reservations.manage and takes the property inventory lock.
  perform private.authorize_inventory(p_property_id, p_idempotency_key);
  if not private.has_permission(p_property_id, 'migration.execute') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if jsonb_typeof(p_batch) is distinct from 'object' or jsonb_typeof(p_batch->'rows') is distinct from 'array'
     or jsonb_array_length(p_batch->'rows') not between 1 and 5000
     or length(coalesce(btrim(p_batch->>'file_name'), '')) not between 1 and 255
     or coalesce(p_batch->>'file_sha256', '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'batch_invalid';
  end if;
  v_hash := md5(p_batch::text);
  select * into v_batch from public.import_batches
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_batch.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_batch.result || '{"replayed":true}'::jsonb;
  end if;
  if v_currency is not null and not exists (select 1 from public.finance_currencies
      where property_id = p_property_id and currency = v_currency) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_not_configured';
  end if;

  v_latest := case when coalesce(p_batch->>'latest_booked_on', '') ~ '^\d{4}-\d{2}-\d{2}$'
    then (p_batch->>'latest_booked_on')::date end;
  v_export := case when coalesce(p_batch->>'export_date', '') ~ '^\d{4}-\d{2}-\d{2}$'
    then (p_batch->>'export_date')::date end;
  if v_export is not null and (v_export > (now() at time zone 'utc')::date + 1
     or (v_latest is not null and v_export < v_latest)) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'export_date_invalid';
  end if;
  insert into public.import_batches (property_id, source_system, file_name, file_sha256,
    confirmed_currency, idempotency_key, request_hash, row_count, created_by, latest_booked_on, export_date)
  values (p_property_id, 'cloudbeds_reservations_xlsx', btrim(p_batch->>'file_name'),
    p_batch->>'file_sha256', v_currency, p_idempotency_key, v_hash,
    jsonb_array_length(p_batch->'rows'), auth.uid(), v_latest, v_export)
  returning id into v_batch_id;

  for v_row in select value from jsonb_array_elements(p_batch->'rows') loop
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
              v_row->'booking');
            perform private.check_inventory_scope(p_property_id, v_link.reservation_id);
            update public.import_reservation_links set row_hash = v_row->>'row_hash', batch_id = v_batch_id,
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
            v_row->>'row_hash', v_batch_id,
            (select revision from public.reservations where id = v_reservation_id),
            nullif(btrim(v_booking->>'notes'), ''));
          v_outcome := 'created';
        exception when sqlstate 'PT409' or sqlstate 'PT422' then
          get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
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

      -- Updated rows: a changed amount/status becomes a new evidence version.
      if v_outcome = 'updated' then
        v_fin := 'none';
        v_current := null;
        select * into v_current from public.finance_import_summaries
          where property_id = p_property_id and source = 'cloudbeds_reservations_xlsx'
            and reservation_id = v_link.reservation_id and superseded_by is null
          order by created_at desc, id desc limit 1;
        if v_currency is null or jsonb_typeof(v_row->'summary') is distinct from 'object' then
          if v_current.id is not null then v_fin := 'already_recorded'; v_summary_id := v_current.id;
          elsif coalesce(v_row->>'financial', 'none') <> 'none' then v_fin := 'pending_currency'; end if;
        elsif v_current.id is not null and v_current.currency is not distinct from v_currency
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
            jsonb_build_object('reservation_id', v_link.reservation_id, 'currency', v_currency,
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
              'after', jsonb_build_object('currency', v_currency, 'total_minor', v_row->'summary'->'total_minor',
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
          if v_currency is null or jsonb_typeof(v_row->'summary') is distinct from 'object' then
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
              jsonb_build_object('reservation_id', v_reservation_id, 'currency', v_currency,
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
          elsif v_currency is null then v_fin := 'pending_currency';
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
    values (p_property_id, v_batch_id, (v_row->>'row_number')::integer, v_source_id, v_row->>'row_hash',
      v_outcome, v_reasons, v_fin, v_reservation_id, v_code, v_summary_id, v_row->'source_data', v_changes);
  end loop;

  -- One authoritative full reconcile per batch (rows were checked against their own nights).
  if exists (select 1 from public.import_rows where batch_id = v_batch_id and outcome in ('created', 'updated')) then
    perform private.reconcile_inventory(p_property_id);
  end if;
  update public.import_batches b set
    created_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'created'),
    existing_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'already_imported'),
    updated_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'updated'),
    changed_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'changed_since_import'),
    duplicate_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'duplicate_in_file'),
    quarantined_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'quarantined'),
    summary_recorded_count = (select count(*) from public.import_rows where batch_id = v_batch_id and financial_outcome = 'recorded'),
    summary_pending_currency_count = (select count(*) from public.import_rows where batch_id = v_batch_id and financial_outcome = 'pending_currency')
  where b.id = v_batch_id returning * into v_batch;
  v_batch.result := jsonb_build_object('batch_id', v_batch_id, 'row_count', v_batch.row_count,
    'created', v_batch.created_count, 'already_imported', v_batch.existing_count,
    'updated', v_batch.updated_count, 'latest_booked_on', v_batch.latest_booked_on, 'export_date', v_batch.export_date,
    'changed_since_import', v_batch.changed_count, 'duplicate_in_file', v_batch.duplicate_count,
    'quarantined', v_batch.quarantined_count, 'summaries_recorded', v_batch.summary_recorded_count,
    'summaries_pending_currency', v_batch.summary_pending_currency_count, 'replayed', false);
  update public.import_batches set result = v_batch.result where id = v_batch_id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'import.batch_applied', 'import_batch', v_batch_id, v_batch.result);
  return v_batch.result;
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'batch_invalid';
end;
$$;
