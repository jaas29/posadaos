-- Inventory reconcile at hotel-history scale (found in the 2026-11-21 private export rehearsal).
--
-- 1. private.reconcile_inventory keeps its exact rules, lock order, errors and detail shape, but
--    computes committed/blocked counts with set-based aggregation instead of one correlated
--    subquery per inventory night. The previous form grew with nights x stays: 107 ms at 286
--    stays, which made every ordinary booking exceed the 8 s API statement limit once years of
--    imported history exist.
-- 2. import_apply_batch no longer re-reconciles the whole property after every row. Each created
--    reservation is checked against only its own room type and nights (same capacity rules, same
--    PT409 inventory_unavailable -> row quarantine), and one authoritative full reconcile runs
--    once at the end of the batch under the same inventory lock.

-- Recomputed counts for every stored inventory night of a property (set-based).
create function private.inventory_counts(p_property_id uuid, p_today date)
returns table(room_type_id uuid, night date, previous integer, capacity integer, committed integer, blocked integer)
language sql stable security definer set search_path='' as $$
  with active_rooms as (
    select x.room_type_id, count(*)::int n from public.rooms x
    where x.property_id=p_property_id and x.active group by x.room_type_id
  ), committed as (
    select s.room_type_id, gs::date night, count(*)::int n
    from public.stay_items s join public.reservations r on r.id=s.reservation_id,
      generate_series(s.arrival,s.departure-1,interval '1 day') gs
    where s.property_id=p_property_id and s.removed_at is null
      and r.status in ('pending','confirmed','in_house','checked_out')
    group by s.room_type_id, gs::date
  ), blocked as (
    select x.room_type_id, gs::date night, count(distinct b.room_id)::int n
    from public.inventory_blocks b join public.rooms x on x.id=b.room_id,
      generate_series(b.arrival,b.departure-1,interval '1 day') gs
    where b.property_id=p_property_id and x.active and b.released_at is null
    group by x.room_type_id, gs::date
  )
  select n.room_type_id, n.night, n.committed,
    case when n.night<p_today then n.capacity else coalesce(ar.n,0) end,
    coalesce(c.n,0),
    case when n.night<p_today then n.blocked else coalesce(bl.n,0) end
  from public.inventory_nights n
  left join active_rooms ar on ar.room_type_id=n.room_type_id
  left join committed c on c.room_type_id=n.room_type_id and c.night=n.night
  left join blocked bl on bl.room_type_id=n.room_type_id and bl.night=n.night
  where n.property_id=p_property_id
$$;
revoke all on function private.inventory_counts(uuid, date) from public, anon, authenticated;

create or replace function private.reconcile_inventory(p_property_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare v_shortage jsonb; v_today date;
begin
  perform private.lock_inventory(p_property_id);
  select (now() at time zone timezone)::date into v_today from public.properties where id=p_property_id;
  insert into public.inventory_nights(property_id,room_type_id,night,capacity)
  select p_property_id,d.room_type_id,d.night,
    (select count(*) from public.rooms x where x.room_type_id=d.room_type_id and x.active)
  from (
    select s.room_type_id, gs::date night from public.stay_items s
    join public.reservations r on r.id=s.reservation_id,
      generate_series(s.arrival,s.departure-1,interval '1 day') gs
    where s.property_id=p_property_id and s.removed_at is null
      and r.status in ('pending','confirmed','in_house','checked_out')
    union
    select x.room_type_id,gs::date from public.inventory_blocks b
    join public.rooms x on x.id=b.room_id,
      generate_series(b.arrival,b.departure-1,interval '1 day') gs
    where b.property_id=p_property_id and b.released_at is null
  ) d order by d.room_type_id,d.night on conflict do nothing;
  perform 1 from public.inventory_nights where property_id=p_property_id
    order by room_type_id,night for update;

  -- Physical blocks and deactivated rooms require explicit human resolution.
  if exists(select 1 from public.room_assignments a join public.rooms x on x.id=a.room_id
    where a.property_id=p_property_id and a.released_at is null and (
      (not x.active and upper(a.nights)>v_today) or exists(select 1 from public.inventory_blocks b
        where b.room_id=a.room_id and b.released_at is null and b.nights && a.nights))) then
    raise exception using errcode='PT409',message='room_unavailable';
  end if;

  select jsonb_agg(jsonb_build_object('room_type_id',q.room_type_id,'night',q.night,
      'available',greatest(q.capacity-q.blocked-q.committed+greatest(q.committed-q.previous,1),0),
      'requested',greatest(q.committed-q.previous,1))
      order by q.room_type_id,q.night) into v_shortage
  from private.inventory_counts(p_property_id, v_today) q where q.committed+q.blocked>q.capacity;
  if v_shortage is not null then
    raise exception using errcode='PT409',message='inventory_unavailable',detail=v_shortage::text;
  end if;
  update public.inventory_nights n set
    capacity=q.capacity, committed=q.committed, blocked=q.blocked, updated_at=now()
  from private.inventory_counts(p_property_id, v_today) q
  where n.property_id=p_property_id and n.room_type_id=q.room_type_id and n.night=q.night;
end;
$$;

-- Same capacity rule as reconcile_inventory, limited to one reservation's room types and nights.
-- Caller must already hold the property inventory lock (import_apply_batch does).
create function private.check_inventory_scope(p_property_id uuid, p_reservation_id uuid) returns void
language plpgsql stable security definer set search_path='' as $$
declare v_shortage jsonb; v_today date;
begin
  select (now() at time zone timezone)::date into v_today from public.properties where id=p_property_id;
  select jsonb_agg(jsonb_build_object('room_type_id',q.room_type_id,'night',q.night,
      'available',greatest(q.capacity-q.blocked-q.committed+greatest(q.committed-q.previous,1),0),
      'requested',greatest(q.committed-q.previous,1))
      order by q.room_type_id,q.night) into v_shortage
  from (
    select t.room_type_id, t.night,
      coalesce(n.committed,0) previous,
      case when t.night<v_today and n.night is not null then n.capacity else
        (select count(*) from public.rooms x where x.room_type_id=t.room_type_id and x.active)::int end capacity,
      (select count(*) from public.stay_items s join public.reservations r on r.id=s.reservation_id
        where s.property_id=p_property_id and s.room_type_id=t.room_type_id and s.removed_at is null
          and s.nights @> t.night and r.status in ('pending','confirmed','in_house','checked_out'))::int committed,
      case when t.night<v_today then coalesce(n.blocked,0) else
        (select count(distinct b.room_id) from public.inventory_blocks b join public.rooms x on x.id=b.room_id
          where b.property_id=p_property_id and x.room_type_id=t.room_type_id and x.active
            and b.released_at is null and b.nights @> t.night)::int end blocked
    from (
      select distinct s.room_type_id, gs::date night
      from public.stay_items s join public.reservations r on r.id=s.reservation_id,
        generate_series(s.arrival,s.departure-1,interval '1 day') gs
      where s.reservation_id=p_reservation_id and s.property_id=p_property_id and s.removed_at is null
        and r.status in ('pending','confirmed','in_house','checked_out')
    ) t
    left join public.inventory_nights n on n.room_type_id=t.room_type_id and n.night=t.night
  ) q where q.committed+q.blocked>q.capacity;
  if v_shortage is not null then
    raise exception using errcode='PT409',message='inventory_unavailable',detail=v_shortage::text;
  end if;
end;
$$;
revoke all on function private.check_inventory_scope(uuid, uuid) from public, anon, authenticated;

-- import_apply_batch: identical to 20261103140000_p16_import.sql except the per-row full
-- reconcile is replaced by check_inventory_scope plus one final reconcile.
create or replace function public.import_apply_batch(p_property_id uuid, p_idempotency_key text, p_batch jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_batch public.import_batches%rowtype; v_batch_id uuid; v_row jsonb;
  v_currency text := nullif(p_batch->>'confirmed_currency', '');
  v_link public.import_reservation_links%rowtype; v_booking jsonb;
  v_outcome text; v_fin text; v_reasons jsonb; v_reservation_id uuid; v_code text;
  v_summary_id uuid; v_evidence jsonb; v_source_id text;
  v_detail text; v_message text;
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

  insert into public.import_batches (property_id, source_system, file_name, file_sha256,
    confirmed_currency, idempotency_key, request_hash, row_count, created_by)
  values (p_property_id, 'cloudbeds_reservations_xlsx', btrim(p_batch->>'file_name'),
    p_batch->>'file_sha256', v_currency, p_idempotency_key, v_hash,
    jsonb_array_length(p_batch->'rows'), auth.uid())
  returning id into v_batch_id;

  for v_row in select value from jsonb_array_elements(p_batch->'rows') loop
    v_outcome := coalesce(v_row->>'outcome', '');
    v_reasons := coalesce(v_row->'reasons', '[]'::jsonb);
    v_source_id := nullif(btrim(v_row->>'source_id'), '');
    v_reservation_id := null; v_code := null; v_summary_id := null; v_fin := 'skipped';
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
        else
          v_outcome := 'changed_since_import';
          v_reasons := v_reasons || jsonb_build_array(jsonb_build_object('code', 'changed_since_import',
            'message', 'La fila cambió desde la importación anterior; revise y corrija la reserva manualmente.'));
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
            reservation_id, row_hash, batch_id)
          values (p_property_id, 'cloudbeds_reservations_xlsx', v_source_id, v_reservation_id,
            v_row->>'row_hash', v_batch_id);
          v_outcome := 'created';
        exception when sqlstate 'PT409' or sqlstate 'PT422' then
          get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
          v_outcome := 'quarantined';
          v_reservation_id := null; v_code := null;
          v_reasons := v_reasons || jsonb_build_array(jsonb_build_object(
            'code', case when v_message = 'validation_failed' then coalesce(nullif(v_detail, ''), v_message)
              else v_message end,
            'message', case when v_message in ('inventory_unavailable', 'room_unavailable')
              then 'No hay disponibilidad del tipo de habitación para esas noches; la reserva no se importó.'
              else 'La base de datos rechazó la reserva (' || coalesce(nullif(v_detail, ''), v_message) || ').' end));
        end;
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
      reasons, financial_outcome, reservation_id, reservation_code, summary_id, source_data)
    values (p_property_id, v_batch_id, (v_row->>'row_number')::integer, v_source_id, v_row->>'row_hash',
      v_outcome, v_reasons, v_fin, v_reservation_id, v_code, v_summary_id, v_row->'source_data');
  end loop;

  -- One authoritative full reconcile per batch (rows were checked against their own nights).
  if exists (select 1 from public.import_rows where batch_id = v_batch_id and outcome = 'created') then
    perform private.reconcile_inventory(p_property_id);
  end if;
  update public.import_batches b set
    created_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'created'),
    existing_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'already_imported'),
    changed_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'changed_since_import'),
    duplicate_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'duplicate_in_file'),
    quarantined_count = (select count(*) from public.import_rows where batch_id = v_batch_id and outcome = 'quarantined'),
    summary_recorded_count = (select count(*) from public.import_rows where batch_id = v_batch_id and financial_outcome = 'recorded'),
    summary_pending_currency_count = (select count(*) from public.import_rows where batch_id = v_batch_id and financial_outcome = 'pending_currency')
  where b.id = v_batch_id returning * into v_batch;
  v_batch.result := jsonb_build_object('batch_id', v_batch_id, 'row_count', v_batch.row_count,
    'created', v_batch.created_count, 'already_imported', v_batch.existing_count,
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
