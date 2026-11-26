-- P16: Cloudbeds reservation-report import (preview in the application, apply here).
--
-- Ownership:
--   * Reservation module: private.import_booking creates one historical reservation
--     (guest, reservation, stay item, type-level allocation) WITHOUT replaying today's
--     check-in/check-out, price acceptance or payment effects. Inventory invariants are
--     rechecked by private.reconcile_inventory under the property inventory lock.
--   * Finance module: imported total/paid/reported balance are recorded only through the
--     canonical public.finance_mutate('import_summary') operation (the same SQL behind
--     createFinanceService().recordImportSummary). Evidence only: no ledger entries.
--   * Import module (this file's tables): batches, per-row outcomes and source lineage.
--
-- public.import_apply_batch runs the whole batch in ONE transaction: a failure leaves no
-- partial batch. Per-row savepoints turn an inventory/validation rejection of one row into
-- an explicit quarantine outcome rather than a silent drop. Re-applying the same rows is a
-- no-op (source lineage + finance evidence uniqueness); a source row that changed since its
-- previous import is quarantined for review, never overwritten.
--
-- Error contract (as P01/P02/P07): PT401/PT403/PT404/PT409 message=code; PT422 detail=reason.

-- ---------------------------------------------------------------------------
-- Import module tables
-- ---------------------------------------------------------------------------
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  source_system text not null check (source_system in ('cloudbeds_reservations_xlsx')),
  file_name text not null check (length(btrim(file_name)) between 1 and 255),
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  confirmed_currency char(3) check (confirmed_currency is null or confirmed_currency ~ '^[A-Z]{3}$'),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  request_hash text not null,
  row_count integer not null check (row_count >= 0),
  created_count integer not null default 0,
  existing_count integer not null default 0,
  changed_count integer not null default 0,
  duplicate_count integer not null default 0,
  quarantined_count integer not null default 0,
  summary_recorded_count integer not null default 0,
  summary_pending_currency_count integer not null default 0,
  result jsonb,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  unique (property_id, idempotency_key),
  unique (id, property_id)
);
create index import_batches_property_time on public.import_batches (property_id, created_at desc);

create table public.import_rows (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  batch_id uuid not null,
  row_number integer not null check (row_number >= 1),
  source_id text check (source_id is null or length(source_id) between 1 and 150),
  row_hash text not null check (row_hash ~ '^[0-9a-f]{64}$'),
  outcome text not null check (outcome in
    ('created', 'already_imported', 'changed_since_import', 'duplicate_in_file', 'quarantined')),
  reasons jsonb not null default '[]'::jsonb check (jsonb_typeof(reasons) = 'array'),
  financial_outcome text not null check (financial_outcome in
    ('recorded', 'already_recorded', 'pending_currency', 'none', 'skipped')),
  reservation_id uuid,
  reservation_code text,
  summary_id uuid,
  source_data jsonb not null check (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz not null default now(),
  unique (batch_id, row_number),
  foreign key (batch_id, property_id) references public.import_batches (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
);
create index import_rows_summary on public.import_rows (summary_id) where summary_id is not null;
create index import_rows_reservation on public.import_rows (reservation_id) where reservation_id is not null;

-- Stable lineage from the source system's reservation number to the created reservation.
create table public.import_reservation_links (
  property_id uuid not null,
  source_system text not null check (source_system in ('cloudbeds_reservations_xlsx')),
  source_id text not null check (length(source_id) between 1 and 150),
  reservation_id uuid not null,
  row_hash text not null check (row_hash ~ '^[0-9a-f]{64}$'),
  batch_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (property_id, source_system, source_id),
  unique (reservation_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id),
  foreign key (batch_id, property_id) references public.import_batches (id, property_id)
);

alter table public.import_batches enable row level security;
alter table public.import_rows enable row level security;
alter table public.import_reservation_links enable row level security;
revoke all on public.import_batches, public.import_rows, public.import_reservation_links
  from public, anon, authenticated;
grant select on public.import_batches, public.import_rows, public.import_reservation_links
  to authenticated;
create policy import_batches_select on public.import_batches for select to authenticated
  using ((select private.has_permission(property_id, 'migration.execute')));
create policy import_rows_select on public.import_rows for select to authenticated
  using ((select private.has_permission(property_id, 'migration.execute')));
create policy import_reservation_links_select on public.import_reservation_links for select
  to authenticated using ((select private.has_permission(property_id, 'migration.execute')));

create trigger import_batches_immutable before delete on public.import_batches
  for each row execute function private.finance_append_only();
create trigger import_rows_immutable before update or delete on public.import_rows
  for each row execute function private.finance_append_only();

-- ---------------------------------------------------------------------------
-- Reservation module: one historical imported reservation
-- ---------------------------------------------------------------------------
-- Caller holds the inventory lock (private.authorize_inventory) and has checked
-- permissions. Statuses are historical facts: no stay_events, folio postings, price
-- snapshots or turnover needs are fabricated. Cancelled/no-show rows consume nothing.
create function private.import_booking(p_property_id uuid, p_row jsonb) returns jsonb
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
  v_adults := (p_row->>'adults')::integer;
  v_children := (p_row->>'children')::integer;
  if v_status is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'status_invalid';
  end if;
  if v_departure <= v_arrival or v_departure - v_arrival > 366 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid';
  end if;
  select * into v_type from public.room_types
    where id = nullif(p_row->>'room_type_id', '')::uuid and property_id = p_property_id and active;
  if not found then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_invalid';
  end if;
  if v_adults is null or v_children is null or v_adults not between 1 and 20
     or v_children not between 0 and 20 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupants_invalid';
  end if;
  if v_adults + v_children > v_type.max_occupancy then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_exceeded';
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
  insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
  values (p_property_id, v_reservation_id, v_type.id, v_arrival, v_departure, v_adults, v_children)
  returning id into v_item_id;
  -- Type-level allocation only: the export carries no physical room assignment.
  if v_status in ('pending', 'confirmed', 'in_house', 'checked_out') then
    insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
    values (p_property_id, v_item_id, null, daterange(v_arrival, v_departure, '[)'), auth.uid());
  end if;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'reservation.imported', 'reservation', v_reservation_id,
    jsonb_build_object('code', v_code, 'source_system', 'cloudbeds_reservations_xlsx',
      'source_id', v_source_id, 'status', v_status));
  return jsonb_build_object('reservation_id', v_reservation_id, 'code', v_code);
exception when invalid_text_representation or numeric_value_out_of_range
  or invalid_datetime_format or datetime_field_overflow then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'row_malformed';
end;
$$;

-- ---------------------------------------------------------------------------
-- Import module: apply one previewed batch atomically
-- ---------------------------------------------------------------------------
-- p_batch: {file_name, file_sha256, confirmed_currency|null, rows:[{row_number, source_id,
--   row_hash, outcome:'ready'|'duplicate_in_file'|'quarantined', reasons:[...], source_data,
--   booking:{...}|null, financial:'ready'|'already_recorded'|'pending_currency'|'none',
--   summary:{source_status,total_minor,paid_minor,reported_balance_minor}|null}]}
create function public.import_apply_batch(p_property_id uuid, p_idempotency_key text, p_batch jsonb)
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
          perform private.reconcile_inventory(p_property_id);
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

revoke all on function private.import_booking(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.import_apply_batch(uuid, text, jsonb) from public, anon;
grant execute on function public.import_apply_batch(uuid, text, jsonb) to authenticated;
