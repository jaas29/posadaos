-- W12: owner-controlled OTA switch matching. Use the reservation/inventory lock for
-- scoring, linking, review decisions and ending a window. Normal OTA writes stay in ota_ingest_core.
alter table public.ota_reservation_links
  add column ota_reservation_code text,
  add column provider_booking_reference text;

create table private.channel_switch_windows (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null check (provider in ('aiosell', 'nestiz')),
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  unique (id, property_id, provider)
);
create unique index channel_switch_one_active on private.channel_switch_windows (property_id, provider)
  where ended_at is null;
create index channel_switch_history on private.channel_switch_windows (property_id, provider, started_at desc);

create table private.channel_switch_bookings (
  id uuid primary key default gen_random_uuid(),
  window_id uuid not null,
  property_id uuid not null,
  provider public.ota_provider not null,
  external_id text not null,
  version bigint not null,
  event jsonb not null,
  status text not null check (status in ('review', 'linked', 'created', 'conflict', 'discarded')),
  candidates jsonb not null default '[]',
  reservation_id uuid,
  updated_at timestamptz not null default now(),
  unique (window_id, external_id),
  foreign key (window_id, property_id, provider)
    references private.channel_switch_windows (id, property_id, provider),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
    on delete set null (reservation_id)
);
create index channel_switch_booking_history on private.channel_switch_bookings
  (property_id, provider, external_id, status);

create function private.channel_switch_name(p_name text) returns text
language sql immutable strict set search_path = '' as $$
  select string_agg(token, ' ' order by token collate "C")
  from regexp_split_to_table(
    lower(regexp_replace(normalize(p_name, NFKD), U&'[\0300-\036f]', '', 'g')), '[^[:alnum:]]+'
  ) as t(token)
  where token <> '';
$$;

create function private.channel_switch_origin(p_label text) returns text
language sql immutable set search_path = '' as $$
  select case
    when btrim(lower(p_label)) ~ '^booking(\.com)?([[:space:]]*\(|$)' then 'booking'
    when btrim(lower(p_label)) ~ '^expedia([[:space:]]*\(|$)' then 'expedia'
  end;
$$;

-- These summaries are evidence for an owner comparison. Amounts remain strings in JSON.
create function private.channel_switch_incoming(p_property_id uuid, p_provider text, p_event jsonb)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'name', case when p_event ? 'matchGuestName' then p_event->>'matchGuestName'
      when p_provider = 'nestiz' then nullif(p_event->'guest'->>'fullName', 'Huésped sin nombre') end,
    'source', coalesce(p_event->>'originLabel', case private.channel_switch_origin(p_event->>'origin')
      when 'booking' then 'Booking.com' when 'expedia' then 'Expedia' else p_event->>'origin' end),
    'code', coalesce(nullif(p_event->>'otaReservationCode', ''), p_event->>'externalReservationId'),
    'version', p_event->>'version',
    'status', p_event->>'status',
    'currency', p_event->>'currency', 'totalMinor', p_event->>'totalMinor',
    'arrival', min(x.value->>'arrival'), 'departure', max(x.value->>'departure'),
    'adults', case when p_event->>'matchOccupancyKnown' is distinct from 'false'
      then sum((x.value->>'adults')::int) end,
    'children', case when p_event->>'matchOccupancyKnown' is distinct from 'false'
      then sum((x.value->>'children')::int) end,
    'types', coalesce(jsonb_agg(m.room_type_id::text order by m.room_type_id)
      filter (where x.value is not null), '[]'),
    'stays', coalesce(jsonb_agg(jsonb_build_array(x.value->>'arrival', x.value->>'departure', m.room_type_id)
      order by x.value->>'arrival', x.value->>'departure', m.room_type_id)
      filter (where x.value is not null), '[]'),
    'roomLabels', coalesce(jsonb_agg(coalesce(t.name, x.value->>'externalRoomId') order by x.ordinality)
      filter (where x.value is not null), '[]'),
    'physicalRooms', '[]'::jsonb,
    'roomCountKnown', coalesce((p_event->>'matchRoomCountKnown')::boolean, true)
  )
  from jsonb_array_elements(p_event->'rooms') with ordinality x
  left join lateral (
    select a.room_type_id from public.ota_product_mappings a
    join public.room_types rt on rt.id = a.room_type_id and rt.active
    where a.property_id = p_property_id and a.provider = p_provider
      and a.external_room_id = x.value->>'externalRoomId'
      and (p_provider <> 'aiosell' or a.external_rate_id = x.value->>'externalRateId')
    order by (a.external_rate_id = coalesce(x.value->>'externalRateId', '')) desc, a.created_at
    limit 1
  ) m on true
  left join public.room_types t on t.id = m.room_type_id;
$$;

-- Score exact identity evidence and retain plausible alternatives even when a higher score exists.
-- Tolerance is the greater of one minor unit and 1% of the absolute imported total.
create function private.channel_switch_score(p_channel jsonb, p_local jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  with signals as (
    select private.channel_switch_name(p_channel->>'name') as channel_name,
      private.channel_switch_name(p_local->>'name') as local_name,
      (p_channel->>'arrival', p_channel->>'departure') = (p_local->>'arrival', p_local->>'departure') as dates,
      p_channel->>'arrival' = p_local->>'arrival' or p_channel->>'departure' = p_local->>'departure'
        or (p_channel->>'arrival' < p_local->>'departure' and p_channel->>'departure' > p_local->>'arrival') as near_dates,
      coalesce((p_channel->>'roomCountKnown')::boolean, true) and p_channel->'types' = p_local->'types' as types,
      p_channel->'stays' = p_local->'stays' as stays,
      case when p_channel->>'adults' is not null and p_channel->>'children' is not null
        then (p_channel->>'adults', p_channel->>'children') = (p_local->>'adults', p_local->>'children') end as occupancy,
      case when p_channel->'physicalRooms' <> '[]' and p_local->'physicalRooms' <> '[]'
        then p_channel->'physicalRooms' = p_local->'physicalRooms' end as physical,
      case when p_channel->>'totalMinor' is not null and p_local->>'totalMinor' is not null then
        p_channel->>'currency' = p_local->>'currency'
        and abs((p_channel->>'totalMinor')::numeric - (p_local->>'totalMinor')::numeric)
          <= greatest(1, abs((p_local->>'totalMinor')::numeric) / 100) end as amount,
      private.channel_switch_origin(p_channel->>'source') = p_local->>'origin' as origin
  ), scored as (
    select *, channel_name = local_name as exact_name,
      exists (select 1 from unnest(string_to_array(channel_name, ' ')) n(token)
        where length(n.token) >= 3 and n.token = any(string_to_array(local_name, ' '))) as name_token
    from signals
  )
  select jsonb_build_object(
    'plausible', coalesce(exact_name or (near_dates and name_token)
      or ((channel_name is null or local_name is null) and (dates or (near_dates and types) or origin)), false),
    'safe', coalesce(exact_name and position(' ' in channel_name) > 0 and dates and types and origin
      and stays is not false and occupancy is not false and physical is not false and amount is not false, false),
    'score', (case when exact_name then 40 when name_token then 15 else 0 end)
      + (case when dates then 35 when near_dates then 10 else 0 end)
      + (case when origin then 15 else 0 end) + (case when types then 10 else 0 end)
      + (case when occupancy then 5 else 0 end) + (case when amount then 5 else 0 end)
      + (case when physical then 5 else 0 end),
    'differences', to_jsonb(array_remove(array[
      case when exact_name is false then 'name' end,
      case when dates is false or (types and stays is false) then 'dates' end,
      case when types is false then 'rooms' end, case when occupancy is false then 'occupancy' end,
      case when physical is false then 'physical' end, case when amount is false then 'amount' end,
      case when origin is not true then 'origin' end
    ]::text[], null))
  )
  from scored;
$$;

create function private.channel_switch_candidates(p_property_id uuid, p_origin text, p_incoming jsonb)
returns jsonb language sql stable set search_path = '' as $$
  with local_bookings as materialized (
    select jsonb_build_object(
      'id', r.id, 'code', r.code, 'source', coalesce(nullif(ir.source_data->>'source', ''), r.source::text),
      'origin', o.channel, 'sourceReference', r.source_reference,
      'name', g.full_name, 'arrival', s.arrival, 'departure', s.departure,
      'adults', s.adults, 'children', s.children, 'types', s.types, 'stays', s.stays, 'roomLabels', s.labels,
      'physicalRooms', s.physical_rooms, 'currency', coalesce(amount.currency, price.currency),
      'totalMinor', coalesce(amount.total_minor, price.total_minor)
    ) as local
    from public.reservations r
    join public.properties p on p.id = r.property_id
    join public.guests g on g.id = r.primary_guest_id and g.property_id = r.property_id
    left join public.import_reservation_links il on il.reservation_id = r.id
      and il.source_system = 'cloudbeds_reservations_xlsx'
    left join lateral (
      select i.source_data from public.import_rows i
      where i.reservation_id = r.id and i.batch_id = il.batch_id
        and i.outcome in ('created', 'updated', 'already_imported')
      order by i.row_number limit 1
    ) ir on true
    cross join lateral (
      select case r.source when 'booking_com' then 'booking' when 'expedia' then 'expedia'
        else private.channel_switch_origin(ir.source_data->>'source') end as channel
    ) o
    cross join lateral (
      select min(si.arrival) as arrival, max(si.departure) as departure,
        sum(si.adults) as adults, sum(si.children) as children,
        jsonb_agg(si.room_type_id::text order by si.room_type_id) as types,
        jsonb_agg(jsonb_build_array(si.arrival, si.departure, si.room_type_id)
          order by si.arrival, si.departure, si.room_type_id) as stays,
        jsonb_agg(rt.name order by si.room_type_id) as labels,
        coalesce((
          select jsonb_agg(distinct rm.code order by rm.code)
          from public.room_assignments ra
          join public.stay_items sr on sr.id = ra.stay_item_id
          join public.rooms rm on rm.id = ra.room_id
          where sr.reservation_id = r.id and sr.removed_at is null and ra.released_at is null
        ), '[]') as physical_rooms
      from public.stay_items si
      join public.room_types rt on rt.id = si.room_type_id
      where si.reservation_id = r.id and si.removed_at is null
    ) s
    left join lateral (
      select f.currency, f.total_minor from public.finance_import_summaries f
      where f.reservation_id = r.id and f.property_id = r.property_id
        and f.source = 'cloudbeds_reservations_xlsx' and f.superseded_at is null
      order by f.created_at desc, f.id limit 1
    ) amount on true
    left join lateral (
      select min(quote.currency) as currency, sum(quote.total_minor)::text as total_minor
      from public.stay_items active_stay
      left join lateral (
        select sp.currency, sp.total_minor from public.stay_price_snapshots sp
        where sp.stay_item_id = active_stay.id and sp.property_id = r.property_id
        order by sp.reservation_revision desc limit 1
      ) quote on true
      where active_stay.reservation_id = r.id and active_stay.removed_at is null and il.reservation_id is null
      having count(*) = count(quote.currency) and count(distinct quote.currency) = 1
    ) price on true
    where r.property_id = p_property_id and r.status in ('pending', 'confirmed', 'in_house')
      and (r.source <> 'import' or il.reservation_id is not null)
      and (o.channel = p_origin or o.channel is null)
      and s.departure > (now() at time zone p.timezone)::date
      and not exists (select 1 from public.ota_reservation_links l where l.reservation_id = r.id)
  ), candidates as materialized (
    select local || score as candidate
    from local_bookings
    cross join lateral (select private.channel_switch_score(p_incoming, local) as score) s
  )
  select coalesce(jsonb_agg(candidate order by (candidate->>'score')::int desc, candidate->>'code', candidate->>'id'), '[]')
  from candidates where (candidate->>'plausible')::boolean;
$$;

create function private.channel_switch_store_link(
  p_property_id uuid, p_provider text, p_event jsonb, p_candidate jsonb, p_actor uuid, p_reason text
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_res uuid := (p_candidate->>'id')::uuid;
  v_ext text := btrim(p_event->>'externalReservationId');
  v_version bigint := (p_event->>'version')::bigint;
begin
  insert into public.ota_reservation_links (property_id, provider, external_reservation_id, reservation_id,
    external_version, external_status, ota_reservation_code, provider_booking_reference,
    reported_total_minor, reported_currency)
  values (p_property_id, p_provider, v_ext, v_res, v_version, p_event->>'status',
    nullif(p_event->>'otaReservationCode', ''), nullif(p_event->>'cmBookingId', ''),
    (p_event->>'totalMinor')::bigint, p_event->>'currency');
  update public.ota_reservation_conflicts set status = 'resolved', resolution = 'applied_later_event',
      resolved_at = now(), resolved_by = p_actor, updated_at = now()
    where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext
      and status = 'open' and external_version <= v_version
      and detail->>'code' is distinct from 'aiosell_revision_ambiguous';
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, p_actor, 'channel.switch_linked', 'reservation', v_res, jsonb_build_object(
    'provider', p_provider, 'externalId', v_ext, 'version', v_version, 'reason', p_reason,
    'differences', p_candidate->'differences', 'score', p_candidate->'score'));
  return v_res;
end;
$$;

create function private.channel_switch_record_references(
  p_property_id uuid, p_provider text, p_event jsonb, p_result jsonb
) returns void language sql volatile set search_path = '' as $$
  update public.ota_reservation_links
  set ota_reservation_code = coalesce(nullif(p_event->>'otaReservationCode', ''), ota_reservation_code),
    provider_booking_reference = coalesce(nullif(p_event->>'cmBookingId', ''), provider_booking_reference)
  where property_id = p_property_id and provider = p_provider
    and external_reservation_id = btrim(p_event->>'externalReservationId')
    and p_result->>'outcome' in ('created', 'modified', 'cancelled', 'already_cancelled')
    and external_version = (p_event->>'version')::bigint;
$$;

alter function private.ota_ingest_core(uuid, text, text, jsonb, boolean, uuid) rename to ota_apply_event;

-- Used by the existing OTA worker entry points and conflict retry. Aiosell keeps its
-- documented rank/receipt rules and Nestiz keeps its revision ordering.
create function private.ota_ingest_core(p_property_id uuid, p_provider text, p_key text, p_event jsonb,
  p_force boolean, p_actor uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ext text := btrim(p_event->>'externalReservationId');
  v_status text := p_event->>'status';
  v_origin text := private.channel_switch_origin(p_event->>'origin');
  v_version bigint;
  v_hash text := md5(p_event::text);
  v_receipt public.ota_reservation_events%rowtype;
  v_window uuid;
  v_previous private.channel_switch_bookings%rowtype;
  v_incoming jsonb;
  v_candidates jsonb := '[]'::jsonb;
  v_result jsonb;
  v_res uuid;
  v_outcome text;
  v_today date;
begin
  if p_provider not in ('aiosell', 'nestiz') or v_origin is null then
    return private.ota_apply_event(p_property_id, p_provider, p_key, p_event, p_force, p_actor);
  end if;
  if p_key is null or length(p_key) not between 8 and 1200 or v_ext is null
    or length(v_ext) not between 1 and 100 or v_status is null
    or v_status not in ('new', 'modified', 'cancelled')
    or coalesce(p_event->>'version', '') !~ '^\d{1,18}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid';
  end if;
  v_version := (p_event->>'version')::bigint;
  perform private.lock_inventory(p_property_id);
  select * into v_receipt from public.ota_reservation_events
    where property_id = p_property_id and provider = p_provider and idempotency_key = p_key;
  if found then
    if v_receipt.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused';
    end if;
    return v_receipt.result || '{"replayed":true}'::jsonb;
  end if;

  select id into v_window from private.channel_switch_windows
    where property_id = p_property_id and provider = p_provider and ended_at is null;
  select b.* into v_previous from private.channel_switch_bookings b
    join private.channel_switch_windows w on w.id = b.window_id
    where b.property_id = p_property_id and b.provider = p_provider and b.external_id = v_ext
    order by w.started_at desc limit 1;
  select (now() at time zone timezone)::date into v_today from public.properties where id = p_property_id;

  if exists (select 1 from public.ota_reservation_links
      where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext) then
    v_result := private.ota_apply_event(p_property_id, p_provider, p_key, p_event, p_force, p_actor);
    perform private.channel_switch_record_references(p_property_id, p_provider, p_event, v_result);
    return v_result;
  end if;

  if v_previous.status = 'discarded' or (v_previous.status = 'review' and
      (v_previous.version >= v_version or v_previous.event->>'status' = 'cancelled')) then
    v_outcome := case when v_previous.status = 'discarded' then 'switch_discarded' else 'switch_review' end;
  elsif v_window is not null or v_previous.status = 'review' then
    v_incoming := private.channel_switch_incoming(p_property_id, p_provider, p_event);
    if v_status = 'cancelled' then
      v_outcome := 'switch_review';
      v_candidates := coalesce(v_previous.candidates, '[]');
    elsif v_incoming->>'departure' > to_char(v_today, 'YYYY-MM-DD') then
      v_candidates := private.channel_switch_candidates(p_property_id, v_origin, v_incoming);
      if v_previous.status = 'review' then
        -- Once sent to an owner, an updated snapshot stays in review until explicitly resolved.
        v_outcome := 'switch_review';
      elsif jsonb_array_length(v_candidates) = 1 and (v_candidates->0->>'safe')::boolean then
        v_res := private.channel_switch_store_link(p_property_id, p_provider, p_event, v_candidates->0, p_actor,
          'Coincidencia segura durante el cambio');
        v_outcome := 'linked';
      elsif jsonb_array_length(v_candidates) > 0 then
        v_outcome := 'switch_review';
      end if;
    elsif v_previous.status = 'review' then
      v_outcome := 'switch_review';
    end if;
  end if;

  if v_outcome is null then
    v_result := private.ota_apply_event(p_property_id, p_provider, p_key, p_event, p_force, p_actor);
    v_outcome := v_result->>'outcome';
    v_res := (v_result->>'reservation_id')::uuid;
    perform private.channel_switch_record_references(p_property_id, p_provider, p_event, v_result);
  else
    v_result := jsonb_build_object('outcome', v_outcome, 'reservation_id', v_res,
      'external_reservation_id', v_ext, 'version', v_version);
    insert into public.ota_reservation_events (property_id, provider, idempotency_key, request_hash,
      external_reservation_id, external_version, event_status, outcome, reservation_id, result, actor_id)
    values (p_property_id, p_provider, p_key, v_hash, v_ext, v_version, v_status, v_outcome, v_res, v_result, p_actor);
  end if;

  if coalesce(v_window, v_previous.window_id) is not null and v_incoming is not null
    and v_outcome in ('linked', 'created', 'conflict', 'switch_review') then
    insert into private.channel_switch_bookings (window_id, property_id, provider, external_id,
      version, event, status, candidates, reservation_id)
    values (coalesce(v_window, v_previous.window_id), p_property_id, p_provider, v_ext, v_version, p_event,
      case when v_outcome = 'switch_review' then 'review' else v_outcome end, v_candidates, v_res)
    on conflict (window_id, external_id) do update
      set version = excluded.version, event = excluded.event, status = excluded.status,
        candidates = excluded.candidates, reservation_id = excluded.reservation_id, updated_at = now()
      where channel_switch_bookings.version <= excluded.version;
  end if;
  return v_result;
end;
$$;

create function private.channel_switch_require_owner(p_property_id uuid, p_provider text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.memberships where property_id = p_property_id
    and user_id = auth.uid() and active and role = 'owner')
    or not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if p_provider is null or p_provider not in ('aiosell', 'nestiz') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'provider_invalid';
  end if;
end;
$$;

-- One owner entry point for state changes. A reason is required on every mutation.
create function public.channel_switch_change(p_property_id uuid, p_provider text, p_action text,
  p_reason text, p_booking_id uuid default null, p_token text default null, p_reservation_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_window uuid;
  v_booking private.channel_switch_bookings%rowtype;
  v_candidates jsonb;
  v_candidate jsonb;
  v_res uuid;
  v_result jsonb;
  v_outcome text;
  v_reason text := btrim(p_reason);
  v_incoming jsonb;
begin
  perform private.channel_switch_require_owner(p_property_id, p_provider);
  if v_reason is null or length(v_reason) not between 3 and 500 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required';
  end if;
  perform private.lock_inventory(p_property_id);
  select id into v_window from private.channel_switch_windows
    where property_id = p_property_id and provider = p_provider and ended_at is null;

  if p_action = 'start' then
    if v_window is not null or not exists (
      select 1 from public.channel_accounts where property_id = p_property_id
        and channel = p_provider and provider = p_provider and enabled
    ) then
      raise exception using errcode = 'PT409', message = 'switch_start_unavailable';
    end if;
    insert into private.channel_switch_windows (property_id, provider)
      values (p_property_id, p_provider) returning id into v_window;
    -- An already-processed delivery will not necessarily be sent again. Bring its
    -- unresolved conflict into the window without applying any reservation changes.
    insert into private.channel_switch_bookings (window_id, property_id, provider, external_id,
      version, event, status)
    select v_window, c.property_id, c.provider, c.external_reservation_id, c.external_version, c.event, 'review'
    from public.ota_reservation_conflicts c
    join public.properties p on p.id = c.property_id
    where c.property_id = p_property_id and c.provider = p_provider and c.status = 'open'
      and private.channel_switch_origin(c.event->>'origin') is not null
      and (c.event->>'status' = 'cancelled' or exists (
        select 1 from jsonb_array_elements(c.event->'rooms') as room
        where room->>'departure' > to_char((now() at time zone p.timezone)::date, 'YYYY-MM-DD')
      ))
      and not exists (select 1 from public.ota_reservation_links l where l.property_id = c.property_id
        and l.provider = c.provider and l.external_reservation_id = c.external_reservation_id);
    v_outcome := 'started';
  elsif p_action = 'end' then
    if v_window is null or exists (select 1 from private.channel_switch_bookings
      where window_id = v_window and status = 'review') or exists (
        select 1 from public.channel_jobs where property_id = p_property_id and provider = p_provider
          and direction = 'inbound' and state in ('pending', 'leased', 'parked', 'failed', 'exhausted', 'needs_reconciliation')
          and kind in ('aiosell.reservation.notify', 'nestiz.booking.notify')
          and private.channel_switch_origin(normalized->>'origin') is not null
    ) then
      raise exception using errcode = 'PT409', message = 'switch_pending';
    end if;
    update private.channel_switch_windows set ended_at = clock_timestamp() where id = v_window;
    v_outcome := 'ended';
  elsif p_action in ('link', 'create', 'discard') then
    select * into v_booking from private.channel_switch_bookings
      where id = p_booking_id and property_id = p_property_id and provider = p_provider and window_id = v_window;
    if v_booking.id is null or v_booking.status <> 'review' or p_token is distinct from md5(v_booking.event::text)
      or exists (select 1 from public.ota_reservation_links where property_id = p_property_id
        and provider = p_provider and external_reservation_id = v_booking.external_id) then
      raise exception using errcode = 'PT409', message = 'switch_review_changed';
    end if;
    if p_action <> 'discard' and v_booking.event->>'status' = 'cancelled' then
      raise exception using errcode = 'PT409', message = 'switch_booking_cancelled';
    end if;
    if p_action = 'link' then
      v_incoming := private.channel_switch_incoming(p_property_id, p_provider, v_booking.event);
      v_candidates := private.channel_switch_candidates(p_property_id,
        private.channel_switch_origin(v_booking.event->>'origin'), v_incoming);
      select value into v_candidate from jsonb_array_elements(v_candidates) where value->>'id' = p_reservation_id::text;
      if v_candidate is null then
        raise exception using errcode = 'PT409', message = 'switch_candidate_changed';
      end if;
      v_res := private.channel_switch_store_link(p_property_id, p_provider, v_booking.event, v_candidate, auth.uid(), v_reason);
      v_candidates := jsonb_build_array(v_candidate);
      v_outcome := 'linked';
    elsif p_action = 'create' then
      v_result := private.ota_apply_event(p_property_id, p_provider, 'switch-create:' || gen_random_uuid()::text,
        v_booking.event, false, auth.uid());
      perform private.channel_switch_record_references(p_property_id, p_provider, v_booking.event, v_result);
      v_outcome := v_result->>'outcome';
      v_res := (v_result->>'reservation_id')::uuid;
    else
      v_outcome := 'discarded';
      update public.ota_reservation_conflicts set status = 'dismissed', resolution = 'dismissed_by_staff',
          resolution_reason = v_reason, resolved_by = auth.uid(), resolved_at = now(), updated_at = now()
        where property_id = p_property_id and provider = p_provider and external_reservation_id = v_booking.external_id
          and status = 'open';
    end if;
    update private.channel_switch_bookings set status = v_outcome, reservation_id = v_res,
      candidates = coalesce(v_candidates, candidates), updated_at = now() where id = v_booking.id;
  else
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'action_invalid';
  end if;

  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'channel.switch_' || p_action, 'channel_switch', v_window,
    jsonb_build_object('provider', p_provider, 'reason', v_reason, 'outcome', v_outcome,
      'bookingId', p_booking_id, 'externalId', v_booking.external_id, 'reservationId', v_res));
  return jsonb_build_object('outcome', v_outcome);
end;
$$;

create function public.channel_switch_status(p_property_id uuid, p_provider text, p_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_window private.channel_switch_windows%rowtype;
  v_rows jsonb;
  v_preview jsonb := '[]'::jsonb;
  v_counts jsonb;
  v_queued bigint;
begin
  perform private.channel_switch_require_owner(p_property_id, p_provider);
  select * into v_window from private.channel_switch_windows
    where property_id = p_property_id and provider = p_provider order by started_at desc limit 1;
  select count(*) into v_queued from public.channel_jobs
    where property_id = p_property_id and provider = p_provider and direction = 'inbound'
      and kind in ('aiosell.reservation.notify', 'nestiz.booking.notify')
      and private.channel_switch_origin(normalized->>'origin') is not null
      and state in ('pending', 'leased', 'parked', 'failed', 'exhausted', 'needs_reconciliation');

  with items as materialized (
    select b.*, private.channel_switch_incoming(p_property_id, p_provider, b.event) as incoming,
      c.id as conflict_id
    from private.channel_switch_bookings b
    left join public.ota_reservation_conflicts c on c.property_id = b.property_id
      and c.provider = b.provider and c.external_reservation_id = b.external_id and c.status = 'open'
    where b.window_id = v_window.id
  )
  select jsonb_build_object(
      'linked', count(*) filter (where status = 'linked'),
      'review', count(*) filter (where status = 'review'),
      'created', count(*) filter (where status = 'created'),
      'conflict', count(*) filter (where conflict_id is not null),
      'discarded', count(*) filter (where status = 'discarded')
    ),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'status', status, 'incoming', incoming, 'token', md5(event::text), 'conflict', conflict_id is not null,
      'candidates', case when status = 'review' and event->>'status' <> 'cancelled'
        then private.channel_switch_candidates(p_property_id, private.channel_switch_origin(event->>'origin'), incoming)
        else candidates end
    ) order by updated_at desc, id) filter (where status = 'review' or conflict_id is not null
      or (status = 'linked' and candidates->0->'differences' <> '[]')), '[]')
  into v_counts, v_rows from items;

  if p_preview then
    with received as (
      select j.normalized as event, j.created_at as received_at, false as in_conflict from public.channel_jobs j
      where j.property_id = p_property_id and j.provider = p_provider and j.direction = 'inbound'
        and j.kind in ('aiosell.reservation.notify', 'nestiz.booking.notify')
        and j.state in ('pending', 'leased', 'parked', 'failed', 'exhausted', 'needs_reconciliation')
      union all
      select c.event, c.updated_at, true from public.ota_reservation_conflicts c
      where c.property_id = p_property_id and c.provider = p_provider and c.status = 'open'
    ), latest as (
      select distinct on (event->>'externalReservationId') event,
        bool_or(in_conflict) over (partition by event->>'externalReservationId') as in_conflict
      from received
      where private.channel_switch_origin(event->>'origin') is not null
        and not exists (select 1 from public.ota_reservation_links l where l.property_id = p_property_id
          and l.provider = p_provider and l.external_reservation_id = event->>'externalReservationId')
        and not exists (select 1 from private.channel_switch_bookings b where b.property_id = p_property_id
          and b.provider = p_provider and b.external_id = event->>'externalReservationId' and b.status = 'discarded')
      order by event->>'externalReservationId', (event->>'version')::bigint desc, received_at desc, md5(event::text)
    ), compared as materialized (
      select incoming, case when event->>'status' = 'cancelled' then '[]'::jsonb
        else private.channel_switch_candidates(p_property_id, private.channel_switch_origin(event->>'origin'), incoming)
        end as candidates, event->>'externalReservationId' as external_id, in_conflict
      from latest cross join lateral (
        select private.channel_switch_incoming(p_property_id, p_provider, event) as incoming
      ) s
      where event->>'status' = 'cancelled'
        or incoming->>'departure' > (select to_char((now() at time zone timezone)::date, 'YYYY-MM-DD')
          from public.properties where id = p_property_id)
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', external_id, 'incoming', incoming,
      'status', case when incoming->>'status' = 'cancelled' or in_conflict then 'review'
        when jsonb_array_length(candidates) = 1 and (candidates->0->>'safe')::boolean then 'linked'
        when jsonb_array_length(candidates) > 0 then 'review' else 'created' end,
      'candidates', candidates) order by external_id), '[]')
    into v_preview from compared;
  end if;

  return jsonb_build_object('active', v_window.id is not null and v_window.ended_at is null,
    'startedAt', v_window.started_at, 'endedAt', v_window.ended_at, 'queued', v_queued,
    'counts', v_counts, 'rows', v_rows, 'preview', v_preview);
end;
$$;

-- The pre-existing Nestiz mirror preparation is independent of the inbound window.
-- Keep its confirm step from binding or mirroring the same bookings mid-window.
alter function public.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text)
  set schema private;
revoke all on function private.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text)
  from public, anon, authenticated, service_role, posada_runtime;

create function public.nestiz_prepare_cutover(
  p_property_id uuid, p_account_ref text, p_actor uuid,
  p_listings text[], p_remote jsonb, p_expected text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.lock_inventory(p_property_id);
  if p_expected is not null and exists (select 1 from private.channel_switch_windows
    where property_id = p_property_id and provider = 'nestiz' and ended_at is null) then
    raise exception using errcode = 'PT409', message = 'switch_active';
  end if;
  return private.nestiz_prepare_cutover(p_property_id, p_account_ref, p_actor, p_listings, p_remote, p_expected);
end;
$$;

revoke all on function public.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text)
  from public, anon, authenticated;
grant execute on function public.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text)
  to service_role, posada_runtime;

revoke all on function private.channel_switch_name(text), private.channel_switch_origin(text),
  private.channel_switch_incoming(uuid, text, jsonb), private.channel_switch_score(jsonb, jsonb),
  private.channel_switch_candidates(uuid, text, jsonb),
  private.channel_switch_store_link(uuid, text, jsonb, jsonb, uuid, text),
  private.channel_switch_record_references(uuid, text, jsonb, jsonb),
  private.ota_ingest_core(uuid, text, text, jsonb, boolean, uuid),
  private.channel_switch_require_owner(uuid, text) from public, anon, authenticated;
revoke all on function public.channel_switch_status(uuid, text, boolean),
  public.channel_switch_change(uuid, text, text, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.channel_switch_status(uuid, text, boolean),
  public.channel_switch_change(uuid, text, text, text, uuid, text, uuid) to authenticated;
