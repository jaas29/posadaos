-- W9: Aiosell's shared sandbox uses net ARI and the existing OTA reservation pipeline.
alter domain public.ota_provider drop constraint ota_provider_known;
alter domain public.ota_provider add constraint ota_provider_known
  check (value in ('booking', 'expedia', 'nestiz', 'aiosell'));

alter table public.channel_accounts drop constraint channel_accounts_channel_check;
alter table public.channel_accounts add constraint channel_accounts_channel_check
  check (channel in ('email', 'whatsapp', 'booking', 'expedia', 'nestiz', 'aiosell'));

-- The transport stores its namespaced ID in the link, and the real OTA code in the stay.
create or replace function private.ota_create_reservation(p_property_id uuid, p_provider text, p_event jsonb,
  p_items jsonb, p_hash text, p_actor uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ext text := btrim(p_event->>'externalReservationId');
  v_source_ref text := case when p_provider = 'aiosell' then coalesce(p_event->>'otaReservationCode', v_ext) else v_ext end;
  v_name text := nullif(btrim(p_event->'guest'->>'fullName'), '');
  v_email text := nullif(lower(btrim(p_event->'guest'->>'email')), '');
  v_phone text := nullif(btrim(p_event->'guest'->>'phone'), '');
  v_notes text := left(nullif(btrim(p_event->>'notes'), ''), 4000);
  v_source public.reservation_source := (case
    when p_provider = 'booking' then 'booking_com'
    when p_provider = 'expedia' then 'expedia'
    when p_provider in ('nestiz', 'aiosell') then (case p_event->>'origin'
      when 'booking' then 'booking_com' when 'expedia' then 'expedia' else 'other' end)
    else 'other' end)::public.reservation_source;
  v_item jsonb; v_guest uuid; v_reservation uuid; v_stay uuid; v_code text; v_currency text;
begin
  if v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required'; end if;
  if v_email is not null and (v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 320) then v_email := null; end if;
  if v_phone is not null and length(v_phone) > 40 then v_phone := null; end if;
  insert into public.guests (property_id, full_name, email, phone, source, source_reference)
    values (p_property_id, v_name, v_email, v_phone, v_source, v_source_ref) returning id into v_guest;
  select default_currency into v_currency from public.properties where id = p_property_id;
  v_code := 'R-' || lpad(nextval('public.reservation_code_seq')::text, 6, '0');
  insert into public.reservations (property_id, code, status, source, source_reference, primary_guest_id,
      currency, notes, idempotency_key, request_hash, created_by)
    values (p_property_id, v_code, 'confirmed', v_source, v_source_ref, v_guest, v_currency, v_notes,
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

-- Aiosell distinguishes occupancies by rate plan, so its inbound mapping requires both codes.
create or replace function private.ota_resolve_items(p_property_id uuid, p_provider text, p_rooms jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_room jsonb; v_out jsonb := '[]'::jsonb; v_type public.room_types%rowtype; v_type_id uuid;
  v_arrival date; v_departure date; v_adults integer; v_children integer;
begin
  if jsonb_typeof(p_rooms) is distinct from 'array' or jsonb_array_length(p_rooms) not between 1 and 10 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'rooms_invalid'; end if;
  for v_room in select value from jsonb_array_elements(p_rooms) loop
    if coalesce(v_room->>'arrival', '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(v_room->>'departure', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid'; end if;
    begin
      v_arrival := (v_room->>'arrival')::date; v_departure := (v_room->>'departure')::date;
      v_adults := (v_room->>'adults')::integer; v_children := coalesce((v_room->>'children')::integer, 0);
    exception when others then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_malformed';
    end;
    if v_departure <= v_arrival or v_departure - v_arrival > 90 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid'; end if;
    if v_adults is null or v_adults not between 1 and 20 or v_children not between 0 and 20 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupants_invalid'; end if;
    select m.room_type_id into v_type_id from public.ota_product_mappings m
      where m.property_id = p_property_id and m.provider = p_provider
        and m.external_room_id = v_room->>'externalRoomId'
        and (p_provider <> 'aiosell' or m.external_rate_id = v_room->>'externalRateId')
      order by (m.external_rate_id = coalesce(v_room->>'externalRateId', '')) desc, m.created_at limit 1;
    select * into v_type from public.room_types where id = v_type_id and property_id = p_property_id and active;
    if v_type.id is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'unmapped_product'; end if;
    if v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_exceeded'; end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('room_type_id', v_type.id,
      'arrival', to_char(v_arrival, 'YYYY-MM-DD'), 'departure', to_char(v_departure, 'YYYY-MM-DD'),
      'adults', v_adults, 'children', v_children));
  end loop;
  return v_out;
end;
$$;

-- Use the same committed-hold states and active room types as the reservation calendar.
create or replace function private.ota_inventory_nights(p_property_id uuid, p_room_type_id uuid, p_from date, p_days integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('date', to_char(d.night, 'YYYY-MM-DD'),
      'available', greatest(cap.n - blk.n - com.n, 0)) order by d.night), '[]'::jsonb)
  from (select gs::date as night from generate_series(p_from, p_from + p_days - 1, interval '1 day') gs) d
  cross join lateral (select count(*)::int n from public.rooms x
    where x.room_type_id = p_room_type_id and x.property_id = p_property_id and x.active
      and exists (select 1 from public.room_types t where t.id = x.room_type_id and t.active)) cap
  cross join lateral (select count(distinct b.room_id)::int n from public.inventory_blocks b
    join public.rooms x on x.id = b.room_id
    where x.room_type_id = p_room_type_id and x.active and b.released_at is null and b.nights @> d.night) blk
  cross join lateral (select count(*)::int n from public.stay_items s join public.reservations r on r.id = s.reservation_id
    where s.room_type_id = p_room_type_id and s.property_id = p_property_id and s.removed_at is null
      and s.nights @> d.night and r.status in ('pending', 'confirmed', 'in_house', 'checked_out')
      and not (r.status = 'pending' and r.hold_expires_at is not null
        and r.hold_expires_at <= statement_timestamp())) com;
$$;

create table private.aiosell_sync_state (
  property_id uuid primary key references public.properties (id),
  last_full_at timestamptz,
  last_pull_attempt_at timestamptz
);

-- No sandbox I/O for actual properties, even if someone configures it via a generic RPC.
create function public.aiosell_fixture_property() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.property_id from public.channel_accounts a
  join public.properties p on p.id = a.property_id and p.is_fixture
  join public.ota_channel_settings s on s.property_id = p.id and s.provider = 'aiosell'
  where a.provider = 'aiosell' and a.channel = 'aiosell' and a.account_ref = 'sandbox-pms'
    and a.enabled and s.ari_window_days = 7 and s.access_state = 'test_access';
$$;

create function public.aiosell_configure(p_property_id uuid, p_enabled boolean, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  if not exists (select 1 from public.properties where id = p_property_id and is_fixture) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'aiosell_fixture_required';
  end if;
  return public.ota_account_configure(p_property_id, 'aiosell', 'sandbox-pms', p_enabled,
    'test_access', 7, p_reason);
end;
$$;

-- Fixed rolling window because the vendor does not specify which date drives reservation
-- fetch. Claim each poll before I/O. The daily ARI reset is transactional and property-scoped.
create function public.aiosell_prepare() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid := public.aiosell_fixture_property();
  v_today date; v_now timestamptz := now();
  v_full timestamptz; v_attempt timestamptz; v_pull boolean;
begin
  if v_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('ota-ari-plan:' || v_id::text || ':aiosell', 0));
  insert into private.aiosell_sync_state (property_id) values (v_id) on conflict do nothing;
  select last_full_at, last_pull_attempt_at into v_full, v_attempt
    from private.aiosell_sync_state where property_id = v_id;
  if v_full is null or v_full <= v_now - interval '24 hours' then
    delete from public.ota_ari_state where property_id = v_id and provider = 'aiosell';
    update private.aiosell_sync_state set last_full_at = v_now where property_id = v_id;
  end if;
  v_pull := v_attempt is null or v_attempt <= v_now - interval '15 minutes';
  if v_pull then
    update private.aiosell_sync_state set last_pull_attempt_at = v_now where property_id = v_id;
  end if;
  select (v_now at time zone timezone)::date into v_today from public.properties where id = v_id;
  return jsonb_build_object('propertyId', v_id, 'pull', v_pull, 'startDate', v_today - 6, 'endDate', v_today);
end;
$$;

-- Compare against the latest delivery attempt for this same scope. A failed attempt may
-- have changed remote state, so only a confirmed predecessor may serve as the delta base.
create function public.aiosell_delivery_context(p_job_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'from', (now() at time zone p.timezone)::date,
    'to', (now() at time zone p.timezone)::date + 6,
    'prior', case when j.attempts = 1 and not j.prior_outcome_unknown
      and prior.state = 'succeeded' and prior.external_ref in ('aiosell:accepted', 'aiosell:unchanged')
      and prior.created_at >= coalesce(s.last_full_at, '-infinity'::timestamptz)
      then prior.normalized end)
  from public.channel_jobs j
  join public.properties p on p.id = j.property_id and p.is_fixture
  left join private.aiosell_sync_state s on s.property_id = p.id
  left join lateral (
    select x.state, x.external_ref, x.normalized, x.created_at from public.channel_jobs x
    where x.scope_key = j.scope_key and x.source_revision < j.source_revision and x.attempts > 0
    order by x.source_revision desc limit 1
  ) prior on true
  where j.id = p_job_id and j.provider = 'aiosell' and j.account_ref = 'sandbox-pms'
    and j.direction = 'outbound' and j.state = 'leased' and j.dispatch_started_at is not null
    and j.property_id = public.aiosell_fixture_property()
    and exists (select 1 from public.ota_product_mappings m
      where m.property_id = j.property_id and m.provider = 'aiosell'
        and m.external_room_id = j.normalized->>'externalRoomId'
        and m.room_type_id::text = j.normalized->>'roomTypeId'
        and (j.kind = 'inventory.publish' or (m.external_rate_id = j.normalized->>'externalRateId'
          and m.rate_plan_id::text = j.normalized->>'ratePlanId')));
$$;

-- The vendor supplies no monotonic modification identifier and bookedOn is creation time.
-- Rank book < modify < cancel. A later distinct event at the same rank needs reconciliation.
-- A cancellation receipt is a tombstone even if there is no linked PosadaOS stay yet.
create function public.aiosell_ingest(p_property_id uuid, p_key text, p_event jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ext text := p_event->>'externalReservationId';
  v_version bigint := (p_event->>'version')::bigint;
  v_hash text := md5(p_event::text);
  v_latest public.ota_reservation_events%rowtype; v_receipt public.ota_reservation_events%rowtype;
  v_first jsonb; v_result jsonb; v_conflict uuid; v_outcome text;
begin
  if p_property_id is distinct from public.aiosell_fixture_property() or p_property_id is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'aiosell_fixture_required';
  end if;
  perform private.lock_inventory(p_property_id);
  select * into v_receipt from public.ota_reservation_events
    where property_id = p_property_id and provider = 'aiosell' and idempotency_key = p_key;
  if found then
    if v_receipt.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused';
    end if;
    return v_receipt.result;
  end if;

  select * into v_latest from public.ota_reservation_events
    where property_id = p_property_id and provider = 'aiosell' and external_reservation_id = v_ext
      and result ? 'aiosell_state'
    order by external_version desc, created_at desc, idempotency_key desc limit 1;
  if v_version < v_latest.external_version then
    v_outcome := 'stale';
  elsif v_version = v_latest.external_version then
    if v_version <> 3 then
      -- Store the canonical state in the receipt for Aiosell because the inbox can be pruned.
      v_first := v_latest.result->'aiosell_state';
      if v_first->'rooms' is distinct from p_event->'rooms'
        or (v_first->>'totalMinor' is not null and p_event->>'totalMinor' is not null
          and (v_first->>'totalMinor', v_first->>'currency')
            is distinct from (p_event->>'totalMinor', p_event->>'currency'))
        or (v_first->'reportedNightlyRates' is distinct from p_event->'reportedNightlyRates'
          and not (v_first->'reportedNightlyRates' @> '[null]'::jsonb)
          and not (p_event->'reportedNightlyRates' @> '[null]'::jsonb))
        or (v_first->>'payAtHotel' is not null and p_event->>'payAtHotel' is not null
          and v_first->>'payAtHotel' is distinct from p_event->>'payAtHotel') then
        v_conflict := private.ota_conflict(p_property_id, 'aiosell', v_ext, 'invalid_reservation',
          v_version, p_event, '{"code":"aiosell_revision_ambiguous"}'::jsonb,
          v_latest.reservation_id, null);
        v_outcome := 'ambiguous';
      end if;
    end if;
    v_outcome := coalesce(v_outcome, 'unchanged');
  else
    v_result := private.ota_ingest_core(p_property_id, 'aiosell', p_key, p_event, false, null);
    update public.ota_reservation_events
      set result = result || jsonb_build_object('aiosell_state', jsonb_build_object(
        'rooms', p_event->'rooms', 'totalMinor', p_event->'totalMinor', 'currency', p_event->'currency',
        'reportedNightlyRates', p_event->'reportedNightlyRates', 'payAtHotel', p_event->'payAtHotel'))
      where property_id = p_property_id and provider = 'aiosell' and idempotency_key = p_key;
    return v_result;
  end if;

  v_result := jsonb_build_object('outcome', v_outcome, 'reservation_id', v_latest.reservation_id,
    'conflict_id', v_conflict, 'external_reservation_id', v_ext, 'version', v_version);
  insert into public.ota_reservation_events (property_id, provider, idempotency_key, request_hash,
    external_reservation_id, external_version, event_status, outcome, reservation_id, conflict_id, result)
  values (p_property_id, 'aiosell', p_key, v_hash, v_ext, v_version, p_event->>'status', v_outcome,
    v_latest.reservation_id, v_conflict, v_result);
  return v_result;
end;
$$;

-- Even through the shared owner RPC, ambiguous snapshots require manual review.
create or replace function public.ota_conflict_resolve(p_property_id uuid, p_conflict_id uuid, p_action text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v public.ota_reservation_conflicts%rowtype; v_result jsonb;
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  if p_action is null or p_action not in ('retry', 'dismiss') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'action_invalid'; end if;
  if p_action = 'retry' and not private.has_permission(p_property_id, 'reservations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  -- Same business lock as ingest, taken before the conflict row.
  perform private.lock_inventory(p_property_id);
  select * into v from public.ota_reservation_conflicts where id = p_conflict_id and property_id = p_property_id for update;
  if v.id is null then raise exception using errcode = 'PT404', message = 'conflict_not_found'; end if;
  if v.status <> 'open' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'conflict_not_open'; end if;
  if p_action = 'retry' and v.provider = 'aiosell' and v.detail->>'code' = 'aiosell_revision_ambiguous' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'aiosell_revision_ambiguous';
  end if;
  if p_action = 'dismiss' then
    update public.ota_reservation_conflicts set status = 'dismissed', resolution = 'dismissed_by_staff',
        resolution_reason = v_reason, resolved_by = auth.uid(), resolved_at = now(), updated_at = now()
      where id = v.id;
    v_result := jsonb_build_object('outcome', 'dismissed', 'conflict_id', v.id);
  else
    v_result := private.ota_ingest_core(p_property_id, v.provider,
      'conflict-retry:' || v.id::text || ':' || v.occurrences::text || ':' || gen_random_uuid()::text,
      v.event, true, auth.uid());
    if v_result->>'outcome' in ('created', 'modified', 'cancelled', 'already_cancelled', 'cancel_resolved') then
      update public.ota_reservation_conflicts set resolution = 'retried_by_staff', resolution_reason = v_reason,
          resolved_by = auth.uid(), resolved_at = coalesce(resolved_at, now()), updated_at = now()
        where id = v.id and status = 'resolved';
    end if;
  end if;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.conflict_' || p_action, 'ota_reservation_conflict', v.id,
      jsonb_build_object('provider', v.provider, 'external_reservation_id', v.external_reservation_id,
        'result', v_result, 'reason', v_reason));
  return v_result;
end;
$$;

create function public.aiosell_status(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  return jsonb_build_object(
    'fixture', (select is_fixture from public.properties where id = p_property_id),
    'enabled', coalesce(public.aiosell_fixture_property() = p_property_id, false),
    'lastPush', (select max(completed_at) from public.channel_jobs where property_id = p_property_id
      and provider = 'aiosell' and direction = 'outbound' and state = 'succeeded' and external_ref = 'aiosell:accepted'),
    'lastReceive', (select max(created_at) from public.channel_jobs where property_id = p_property_id
      and provider = 'aiosell' and direction = 'inbound'),
    'lastPull', (select last_pull_ok_at from public.ota_channel_settings
      where property_id = p_property_id and provider = 'aiosell'),
    'pullError', (select last_pull_code from public.ota_channel_settings
      where property_id = p_property_id and provider = 'aiosell'),
    'mappingCount', (select count(*) from public.ota_product_mappings
      where property_id = p_property_id and provider = 'aiosell'),
    'jobError', (select last_error_code from public.channel_jobs where property_id = p_property_id
      and provider = 'aiosell' and last_error_code is not null
      and state in ('pending', 'failed', 'exhausted', 'parked', 'needs_reconciliation')
      order by updated_at desc limit 1));
end;
$$;

create function public.aiosell_open_conflicts(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'detailCode', c.detail->>'code',
    'channel', c.event->>'originLabel', 'bookingId', c.event->>'otaReservationCode',
    'rooms', c.event->'rooms', 'receivedAt', c.updated_at) order by c.updated_at desc, c.id)
    from public.ota_reservation_conflicts c
    where c.property_id = p_property_id and c.provider = 'aiosell' and c.status = 'open'), '[]'::jsonb);
end;
$$;

revoke all on function public.aiosell_fixture_property(), public.aiosell_configure(uuid, boolean, text),
  public.aiosell_prepare(), public.aiosell_delivery_context(uuid), public.aiosell_ingest(uuid, text, jsonb),
  public.aiosell_status(uuid), public.aiosell_open_conflicts(uuid) from public, anon, authenticated;
grant execute on function public.aiosell_fixture_property(), public.aiosell_prepare(),
  public.aiosell_delivery_context(uuid), public.aiosell_ingest(uuid, text, jsonb) to service_role, posada_runtime;
grant execute on function public.aiosell_configure(uuid, boolean, text), public.aiosell_status(uuid),
  public.aiosell_open_conflicts(uuid) to authenticated;
