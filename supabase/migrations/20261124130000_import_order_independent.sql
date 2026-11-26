-- Order-independent import application (real-data rehearsal finding, 2026-11-24).
--
-- Applying a newer export quarantined rows as room_unavailable when the room was freed only by a
-- LATER row of the same file (cancellation, date or room change). import_apply_batch now
-- defers rows failing with room_unavailable/inventory_unavailable and retries them after all
-- other rows, in file order, repeating while a pass makes progress. Only rows still failing
-- after the last pass are quarantined, recorded once with their final reason. Per-row
-- savepoints, the scoped per-row check, the single final reconcile and idempotency are unchanged;
-- the row body is the former loop body of 20261124120000 moved into private.import_apply_row.
-- Rows that wait on each other (two reservations swapping rooms) are then applied together, with
-- their current rooms released first inside one savepoint; a row that still fails leaves the group
-- (file order decides a contested room) and the rest is retried.
-- Bounded: each retry pass must apply at least one row, and each failed group attempt removes one
-- row, so at most one pass/attempt per row.

-- import_update_booking: identical to 20261124120000 plus an optional before-snapshot, taken by
-- the caller when it released the reservation's rooms first (room-swap groups).
drop function private.import_update_booking(uuid, uuid, public.import_reservation_links, jsonb);
create function private.import_update_booking(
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
  v_new_notes text := nullif(btrim(p_row->>'notes'), ''); v_notes text; v_local boolean;
  v_import_prefix constant text := 'Importada desde el reporte de reservas de Cloudbeds.';
begin
  v_items := private.import_validate_booking(p_property_id, p_row);
  select * into v_res from public.reservations
    where id = p_reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  v_before := coalesce(p_before, private.import_reservation_snapshot(p_reservation_id));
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
revoke all on function private.import_update_booking(uuid, uuid, public.import_reservation_links, jsonb, jsonb)
  from public, anon, authenticated;

-- One batch row (body of the former import_apply_batch loop, unchanged except the deferral).
-- Returns false, writing nothing, when the row hit room_unavailable/inventory_unavailable and
-- p_final is false (its savepoint already rolled back); otherwise records the row and returns true.
-- p_before: optional {source_id: snapshot} taken before a group released rooms.
create function private.import_apply_row(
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
revoke all on function private.import_apply_row(uuid, uuid, text, jsonb, boolean, jsonb) from public, anon, authenticated;

create or replace function public.import_apply_batch(p_property_id uuid, p_idempotency_key text, p_batch jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_batch public.import_batches%rowtype; v_batch_id uuid; v_row jsonb;
  v_currency text := nullif(p_batch->>'confirmed_currency', '');
  v_latest date; v_export date; v_pending jsonb := '[]'::jsonb; v_next jsonb;
  v_group jsonb; v_snapshots jsonb; v_failed jsonb; v_reservation_id uuid;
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

  -- First pass in file order. Rows failing on a room or type capacity are retried after all
  -- other rows (a later row may cancel, move or shorten the stay holding that room), repeating
  -- while a pass makes progress. Rows still failing are then recorded with their final reason.
  for v_row in select value from jsonb_array_elements(p_batch->'rows') loop
    if not private.import_apply_row(p_property_id, v_batch_id, v_currency, v_row, false) then
      v_pending := v_pending || jsonb_build_array(v_row);
    end if;
  end loop;
  while jsonb_array_length(v_pending) > 0 loop
    v_next := '[]'::jsonb;
    for v_row in select value from jsonb_array_elements(v_pending) loop
      if not private.import_apply_row(p_property_id, v_batch_id, v_currency, v_row, false) then
        v_next := v_next || jsonb_build_array(v_row);
      end if;
    end loop;
    exit when jsonb_array_length(v_next) = jsonb_array_length(v_pending);
    v_pending := v_next;
  end loop;

  -- No more progress row by row. Remaining rows may wait on each other (e.g. two reservations
  -- swapping rooms): apply them together with their current rooms released first, inside one
  -- savepoint. If a row still fails, the whole group rolls back, that row leaves the group (file
  -- order decides who wins a contested room) and the rest is tried again.
  v_group := v_pending;
  v_pending := '[]'::jsonb;
  while jsonb_array_length(v_group) > 0 loop
    v_snapshots := '{}'::jsonb;
    for v_row in select value from jsonb_array_elements(v_group) loop
      select l.reservation_id into v_reservation_id from public.import_reservation_links l
        where l.property_id = p_property_id and l.source_system = 'cloudbeds_reservations_xlsx'
          and l.source_id = nullif(btrim(v_row->>'source_id'), '')
          and l.row_hash <> v_row->>'row_hash';
      if found then
        v_snapshots := v_snapshots || jsonb_build_object(btrim(v_row->>'source_id'),
          private.import_reservation_snapshot(v_reservation_id));
      end if;
    end loop;
    v_failed := null;
    begin
      update public.room_assignments a set released_at = now()
        where a.released_at is null and a.stay_item_id in (
          select s.id from public.stay_items s
            join public.import_reservation_links l on l.reservation_id = s.reservation_id
          where s.removed_at is null and l.property_id = p_property_id
            and l.source_system = 'cloudbeds_reservations_xlsx' and v_snapshots ? l.source_id);
      for v_row in select value from jsonb_array_elements(v_group) loop
        if not private.import_apply_row(p_property_id, v_batch_id, v_currency, v_row, false, v_snapshots) then
          v_failed := v_row;
          raise exception using errcode = 'PT499', message = 'import_group_retry';
        end if;
      end loop;
    exception when sqlstate 'PT499' then
      null;  -- everything in this attempt rolled back
    end;
    exit when v_failed is null;
    v_pending := v_pending || jsonb_build_array(v_failed);
    select coalesce(jsonb_agg(value order by ord), '[]'::jsonb) into v_group
      from jsonb_array_elements(v_group) with ordinality as e(value, ord) where value <> v_failed;
  end loop;

  -- Rows that cannot be applied: recorded once, with the reason from this final attempt.
  for v_row in select value from jsonb_array_elements(v_pending) loop
    perform private.import_apply_row(p_property_id, v_batch_id, v_currency, v_row, true);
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
