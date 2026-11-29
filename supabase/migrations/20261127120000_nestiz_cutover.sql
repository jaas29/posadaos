-- A staff read exposes operational conflict fields only. Existing owner policies remain intact.
create function public.nestiz_open_conflicts(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'reservations.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'receivedAt', c.updated_at,
      'externalId', c.external_reservation_id, 'origin', c.event->>'origin',
      'code', c.event->>'otaReservationCode', 'totalMinor', c.event->>'totalMinor',
      'currency', c.event->>'currency', 'rooms', coalesce((
        select jsonb_agg(jsonb_build_object(
          'arrival', s->>'arrival', 'departure', s->>'departure',
          'adults', s->'adults', 'children', s->'children', 'listing', s->>'externalRoomId',
          'roomType', (select t.name from public.ota_product_mappings m
            join public.room_types t on t.id = m.room_type_id and t.property_id = m.property_id
            where m.property_id = c.property_id and m.provider = 'nestiz'
              and m.external_room_id = s->>'externalRoomId'
            limit 1))) from jsonb_array_elements(c.event->'rooms') s
      ), '[]'::jsonb)) order by c.updated_at desc, c.id)
    from public.ota_reservation_conflicts c
    where c.property_id = p_property_id and c.provider = 'nestiz' and c.status = 'open'
  ), '[]'::jsonb);
end;
$$;

create function public.nestiz_resolve_conflict(p_property_id uuid, p_conflict_id uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  if not exists (select 1 from public.memberships
    where property_id = p_property_id and user_id = auth.uid() and active and role = 'owner') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if not exists (select 1 from public.ota_reservation_conflicts
    where property_id = p_property_id and id = p_conflict_id and provider = 'nestiz') then
    raise exception using errcode = 'PT404', message = 'conflict_not_found';
  end if;
  return public.ota_conflict_resolve(p_property_id, p_conflict_id, 'dismiss', p_reason);
end;
$$;

revoke all on function public.nestiz_open_conflicts(uuid),
  public.nestiz_resolve_conflict(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.nestiz_open_conflicts(uuid),
  public.nestiz_resolve_conflict(uuid, uuid, text) to authenticated;

-- One link per reservation and provider. During migration the old provider's lineage is kept.
alter table public.ota_reservation_links
  drop constraint ota_reservation_links_reservation_id_key,
  add unique (reservation_id, provider);

create table private.nestiz_cutover_mirror (
  property_id uuid not null,
  reservation_id uuid primary key,
  account_ref text not null,
  foreign key (reservation_id, property_id) references public.reservations (id, property_id) on delete cascade
);
revoke all on private.nestiz_cutover_mirror from public, anon, authenticated;

-- Keep the existing durable mirror planner for opted-in stays, including subsequent changes
-- and cancellations. Nestiz OTA links never become direct mirrors.
create or replace function public.nestiz_mirror_plan(p_property_id uuid default null) returns jsonb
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
        'guestName', case when c.reservation_id is null then 'Reserva directa ' || r.code else r.code end,
        'reference', r.code) as desired
    from public.stay_items s
    join public.reservations r on r.id = s.reservation_id
    left join private.nestiz_cutover_mirror c on c.reservation_id = r.id
      and c.property_id = r.property_id and c.account_ref = v_acc.account_ref
    join (select distinct room_type_id, external_room_id from public.ota_product_mappings
          where property_id = v_acc.property_id and provider = 'nestiz') m on m.room_type_id = s.room_type_id
    where s.property_id = v_acc.property_id and s.removed_at is null and s.departure > v_from
      and r.status in ('pending', 'confirmed', 'in_house')
      and (
        (r.source in ('direct', 'phone', 'email', 'walk_in', 'other')
         and not exists (select 1 from public.ota_reservation_links l where l.reservation_id = r.id))
        or (c.reservation_id is not null and not exists (select 1 from public.ota_reservation_links l
              where l.reservation_id = r.id and l.provider = 'nestiz'))
      )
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

-- The web server supplies a validated, property-scoped Nestiz snapshot. Staff cannot
-- invoke this trusted function directly or provide the snapshot through a form.
create function public.nestiz_prepare_cutover(
  p_property_id uuid, p_account_ref text, p_actor uuid,
  p_listings text[], p_remote jsonb, p_expected text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date; v_plan jsonb; v_key text; v_summary jsonb; v_work jsonb; v_applied boolean := false;
begin
  if not exists (
    select 1 from public.memberships m
    join public.role_permissions rp on rp.role = m.role and rp.permission = 'integrations.manage'
    where m.property_id = p_property_id and m.user_id = p_actor and m.active and m.role = 'owner'
  ) then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  perform private.ota_require_account(p_property_id, 'nestiz', p_account_ref);
  perform private.lock_inventory(p_property_id);
  perform pg_advisory_xact_lock(hashtextextended('nestiz-mirror-plan:' || p_property_id::text, 0));
  select (now() at time zone timezone)::date into v_today from public.properties where id = p_property_id;
  if p_listings is distinct from array(
    select distinct external_room_id collate "C" from public.ota_product_mappings
    where property_id = p_property_id and provider = 'nestiz' order by 1
  ) then
    raise exception using errcode = 'PT409', message = 'mapping_changed';
  end if;

  with remote as (
    select * from jsonb_to_recordset(p_remote) as b(
      id text, code text, platform text, status text, listing text,
      arrival date, departure date, rooms integer, revision bigint
    )
  ), local as (
    select r.id, r.code, r.revision, r.source, r.source_reference,
      exists (select 1 from public.ota_reservation_links n
        where n.reservation_id = r.id and n.provider = 'nestiz') as already_linked,
      array(select l.external_reservation_id from public.ota_reservation_links l
        where l.reservation_id = r.id and l.provider <> 'nestiz') as prior_refs,
      count(*) filter (where s.departure > v_today) as nights_items,
      count(*) filter (where s.departure > v_today and m.external_room_id is not null) as mapped_items,
      count(distinct (m.external_room_id, greatest(s.arrival, v_today), s.departure))
        filter (where s.departure > v_today) as shapes,
      min(m.external_room_id) filter (where s.departure > v_today) as listing,
      min(greatest(s.arrival, v_today)) filter (where s.departure > v_today) as arrival,
      min(s.departure) filter (where s.departure > v_today) as departure,
      count(*) filter (where s.departure > v_today and dm.active
        and dm.nestiz_booking_id is not null and dm.last_result = 'ok') as mirrored,
      count(*) filter (where s.departure > v_today and dm.active) as planned,
      bool_or(approval.reservation_id is not null) as approved,
      private.ota_sha256(jsonb_agg(jsonb_build_array(s.id, m.external_room_id, s.arrival, s.departure,
        s.adults, s.children) order by s.id)::text) as stay_hash
    from public.reservations r
    join public.stay_items s on s.property_id = r.property_id and s.reservation_id = r.id
    left join (select distinct room_type_id, external_room_id from public.ota_product_mappings
      where property_id = p_property_id and provider = 'nestiz') m on m.room_type_id = s.room_type_id
    left join public.nestiz_direct_mirrors dm on dm.property_id = r.property_id
      and dm.source_kind = 'stay_item' and dm.source_id = s.id
    left join private.nestiz_cutover_mirror approval on approval.reservation_id = r.id
      and approval.account_ref = p_account_ref
    where r.property_id = p_property_id and r.status in ('pending', 'confirmed', 'in_house')
      and s.removed_at is null and s.departure >= v_today
      and r.idempotency_key not like 'ota:nestiz:%'
    group by r.id
  ), matches as (
    select l.*, b.id as remote_id, b.revision as remote_revision, b.status as remote_status,
      b.listing as remote_listing, greatest(b.arrival, v_today) as remote_arrival,
      b.departure as remote_departure, b.rooms as remote_rooms,
      count(b.id) over (partition by l.id) as matches,
      count(*) over (partition by b.id) as local_matches,
      linked.reservation_id as linked_id
    from local l left join remote b on not l.already_linked and (b.code = l.source_reference or b.code = any(l.prior_refs)
      or b.id = l.source_reference or b.id = any(l.prior_refs))
      and (l.source not in ('booking_com', 'expedia')
        or l.source::text = case b.platform when 'booking' then 'booking_com' else b.platform end)
    left join public.ota_reservation_links linked on linked.property_id = p_property_id
      and linked.provider = 'nestiz' and linked.external_reservation_id = b.id
  ), decisions as (
    select distinct on (id) id, revision, stay_hash, remote_id, remote_revision, case
      when already_linked then 'ya_vinculada'
      when nights_items = 0 then 'salida_hoy'
      when mapped_items <> nights_items then 'sin_mapeo'
      when matches > 1 or (remote_id is not null and local_matches > 1) then 'referencia_ambigua'
      when linked_id is not null then 'ya_vinculada_a_otra'
      when remote_id is not null and planned > 0 then 'requiere_conciliacion'
      when remote_id is not null and (
        remote_status <> 'confirmed' or shapes <> 1 or remote_listing <> listing
        or remote_arrival <> arrival or remote_departure <> departure or remote_rooms <> nights_items
      ) then 'diferencias_nestiz'
      when remote_id is not null then 'vincular'
      when mirrored = nights_items then 'ya_reflejada'
      when planned = nights_items and approved then 'en_proceso'
      else 'reflejar'
    end as decision
    from matches order by id, remote_id
  )
  select coalesce(jsonb_agg(to_jsonb(d) order by id), '[]'::jsonb) into v_plan from decisions d;

  v_key := private.ota_sha256(jsonb_build_object('account', p_account_ref, 'day', v_today,
    'listings', p_listings, 'plan', v_plan)::text);
  select coalesce(jsonb_object_agg(decision, total), '{}'::jsonb) into v_summary
    from (select item->>'decision' as decision, count(*) as total
      from jsonb_array_elements(v_plan) item group by 1) counts;

  if p_expected is not null and p_expected <> v_key then
    return jsonb_build_object('counts', v_summary, 'token', v_key, 'changed', true);
  end if;
  if p_expected is not null and (v_summary ? 'vincular' or v_summary ? 'reflejar') then
    insert into public.ota_reservation_links (
      property_id, provider, external_reservation_id, reservation_id, external_version, external_status
    )
    select p_property_id, 'nestiz', item->>'remote_id', (item->>'id')::uuid,
      (item->>'remote_revision')::bigint, 'new'
    from jsonb_array_elements(v_plan) item where item->>'decision' = 'vincular';

    insert into private.nestiz_cutover_mirror (property_id, reservation_id, account_ref)
    select p_property_id, (item->>'id')::uuid, p_account_ref
    from jsonb_array_elements(v_plan) item where item->>'decision' = 'reflejar'
    on conflict (reservation_id) do update set account_ref = excluded.account_ref;
    v_work := public.nestiz_mirror_plan(p_property_id);
    -- Invalidate Nestiz ARI only. The worker's next cycle publishes the current snapshot.
    perform public.nestiz_full_resync(p_property_id);
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, p_actor, 'channel.nestiz_cutover', 'property', p_property_id,
      jsonb_build_object('account_ref', p_account_ref, 'counts', v_summary, 'work', v_work,
        'plan', v_plan));
    v_applied := true;
  end if;
  return jsonb_build_object('counts', v_summary, 'token', v_key, 'applied', v_applied,
    'queued', coalesce((v_work->>'enqueued')::integer, 0));
end;
$$;

revoke all on function public.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text)
  from public, anon, authenticated;
grant execute on function public.nestiz_prepare_cutover(uuid, text, uuid, text[], jsonb, text) to service_role, posada_runtime;
