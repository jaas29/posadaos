-- P02: append-only reservation history, durable requests and inventory reconciliation.
-- All writers acquire one property advisory lock, then inventory rows in type/night
-- order. This intentionally serializes a small property's mutations; no scheduler.

alter table public.stay_items add column removed_at timestamptz;
alter table public.reservations add column hold_expires_at timestamptz;
alter table public.room_assignments alter column room_id drop not null;
alter table public.room_assignments add constraint stay_assignment_no_overlap
  exclude using gist (stay_item_id with =, nights with &&) where (released_at is null);

-- Materialize explicit unassigned partitions for legacy P01 rows.
insert into public.room_assignments(property_id, stay_item_id, room_id, nights, created_by)
select s.property_id, s.id, null, s.nights, r.created_by
from public.stay_items s join public.reservations r on r.id=s.reservation_id
where r.status in ('pending','confirmed','in_house','checked_out')
  and not exists(select 1 from public.room_assignments a where a.stay_item_id=s.id and a.released_at is null);

create table public.reservation_requests (
  property_id uuid not null references public.properties(id),
  idempotency_key text not null check(length(idempotency_key) between 8 and 200),
  request_hash text not null,
  result jsonb not null,
  actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  primary key(property_id, idempotency_key)
);
create table public.inventory_blocks (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null,
  room_id uuid not null,
  arrival date not null,
  departure date not null check(departure > arrival and departure-arrival <= 366),
  nights daterange generated always as (daterange(arrival,departure,'[)')) stored,
  reason text not null check(length(btrim(reason)) between 1 and 1000),
  released_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key(room_id,property_id) references public.rooms(id,property_id)
);
create index inventory_blocks_property_nights on public.inventory_blocks using gist(property_id,nights);
alter table public.reservation_requests enable row level security;
alter table public.inventory_blocks enable row level security;
revoke all on public.reservation_requests,public.inventory_blocks from public, anon,authenticated;
grant select on public.inventory_blocks to authenticated;
create policy inventory_blocks_select on public.inventory_blocks for select to authenticated
 using((select private.has_permission(property_id,'reservations.view')));

create function private.lock_inventory(p_property_id uuid) returns void
language sql volatile security definer set search_path='' as $$
  select pg_advisory_xact_lock(hashtextextended('posada-inventory:'||p_property_id::text,0));
$$;

-- Counter values are derived from stays, never from assignment count. Retained
-- checked-out nights remain historical occupancy; cancellation/no-show releases.
create function private.reconcile_inventory(p_property_id uuid) returns void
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
  from (
    select n.room_type_id,n.night,n.committed previous,
      case when n.night<v_today then n.capacity else
        (select count(*) from public.rooms x where x.room_type_id=n.room_type_id and x.active)::int end capacity,
      (select count(*) from public.stay_items s join public.reservations r on r.id=s.reservation_id
        where s.room_type_id=n.room_type_id and s.removed_at is null and s.nights @> n.night
          and r.status in ('pending','confirmed','in_house','checked_out'))::int committed,
      case when n.night<v_today then n.blocked else
        (select count(distinct b.room_id) from public.inventory_blocks b join public.rooms x on x.id=b.room_id
          where x.room_type_id=n.room_type_id and x.active and b.released_at is null and b.nights @> n.night)::int end blocked
    from public.inventory_nights n where n.property_id=p_property_id
  ) q where q.committed+q.blocked>q.capacity;
  if v_shortage is not null then
    raise exception using errcode='PT409',message='inventory_unavailable',detail=v_shortage::text;
  end if;
  update public.inventory_nights n set
    capacity=case when n.night<v_today then n.capacity else
      (select count(*) from public.rooms x where x.room_type_id=n.room_type_id and x.active) end,
    committed=(select count(*) from public.stay_items s join public.reservations r on r.id=s.reservation_id
      where s.room_type_id=n.room_type_id and s.removed_at is null and s.nights @> n.night
        and r.status in ('pending','confirmed','in_house','checked_out')),
    blocked=case when n.night<v_today then n.blocked else
      (select count(distinct b.room_id) from public.inventory_blocks b join public.rooms x on x.id=b.room_id
        where x.room_type_id=n.room_type_id and x.active and b.released_at is null and b.nights @> n.night) end,
    updated_at=now()
  where n.property_id=p_property_id;
end;
$$;

-- Property/room configuration writers must obey the same lock and invariants.
create function private.room_inventory_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if TG_OP='DELETE' then
    perform private.lock_inventory(OLD.property_id);
    return OLD;
  end if;
  perform private.lock_inventory(NEW.property_id);
  if TG_OP='UPDATE' and (NEW.property_id<>OLD.property_id or NEW.room_type_id<>OLD.room_type_id) then
    raise exception using errcode='PT422',message='validation_failed',detail='room_type_immutable';
  end if;
  return NEW;
end;
$$;
create function private.room_inventory_refresh() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform private.reconcile_inventory(case when TG_OP='DELETE' then OLD.property_id else NEW.property_id end);
  return null;
end;
$$;
create trigger room_inventory_guard before insert or update or delete on public.rooms
  for each row execute function private.room_inventory_guard();
create trigger room_inventory_refresh after insert or update or delete on public.rooms
  for each row execute function private.room_inventory_refresh();

create function private.validate_stay_items(p_property_id uuid,p_items jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
 v_items jsonb:='[]'::jsonb; v_item jsonb; v_index integer:=0;
 v_type public.room_types%rowtype; v_arrival date; v_departure date;
 v_adults integer; v_children integer; v_room_id uuid; v_local_today date;
begin
 select (now() at time zone timezone)::date into v_local_today from public.properties where id=p_property_id;
  -- Item validation.
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception using errcode='PT422',message='validation_failed',detail='items_required';
  end if;
  if jsonb_array_length(p_items) not between 1 and 10 then
    raise exception using errcode = 'PT422', message = 'validation_failed',
      detail = 'items_required';
  end if;


  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_arrival := (v_item ->> 'arrival')::date;
      v_departure := (v_item ->> 'departure')::date;
      v_adults := coalesce((v_item ->> 'adults')::integer, 0);
      v_children := coalesce((v_item ->> 'children')::integer, 0);
      v_room_id := nullif(v_item ->> 'room_id', '')::uuid;
    exception when invalid_datetime_format or datetime_field_overflow
                    or invalid_text_representation or numeric_value_out_of_range then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'item_malformed', hint = v_index::text;
    end;

    if coalesce(v_item->>'arrival','') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(v_item->>'departure','') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception using errcode='PT422',message='validation_failed',detail='item_malformed',hint=v_index::text;
    end if;
    if v_arrival is null or v_departure is null then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'dates_required', hint = v_index::text;
    end if;
    if v_departure <= v_arrival then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'departure_not_after_arrival', hint = v_index::text;
    end if;
    if v_departure - v_arrival > 90 then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'stay_too_long', hint = v_index::text;
    end if;
    if v_arrival < v_local_today then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'arrival_in_past', hint = v_index::text;
    end if;

    select * into v_type
    from public.room_types
    where id = nullif(v_item ->> 'room_type_id', '')::uuid
      and property_id = p_property_id
      and active;
    if not found then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'room_type_invalid', hint = v_index::text;
    end if;

    if v_adults < 1 or v_children < 0 then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'occupants_invalid', hint = v_index::text;
    end if;
    if v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed',
        detail = 'occupancy_exceeded', hint = v_index::text;
    end if;

    if v_room_id is not null then
      perform 1
      from public.rooms
      where id = v_room_id and property_id = p_property_id
        and room_type_id = v_type.id and active;
      if not found then
        raise exception using errcode = 'PT422', message = 'validation_failed',
          detail = 'room_invalid', hint = v_index::text;
      end if;
    end if;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'idx', v_index, 'id', nullif(v_item ->> 'id', '')::uuid,
      'room_type_id', v_type.id,
      'arrival', v_arrival,
      'departure', v_departure,
      'adults', v_adults,
      'children', v_children,
      'room_id', v_room_id
    ));
    v_index := v_index + 1;
  end loop;

  return v_items;
exception when invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='PT422',message='validation_failed',detail='item_malformed';
end;
$$;

-- Never granted to API roles. Public entry points check current permission before
-- consulting a request receipt; the same key cannot be reused across operations.
create function private.authorize_inventory(p_property_id uuid,p_key text default null,p_reason text default null)
returns void language plpgsql volatile security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception using errcode='PT401',message='not_authenticated'; end if;
 if not private.has_permission(p_property_id,'reservations.manage') then
   raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_key is not null and length(p_key) not between 8 and 200 then
   raise exception using errcode='PT422',message='validation_failed',detail='idempotency_key_invalid'; end if;
 if p_reason is not null and length(btrim(p_reason)) not between 1 and 1000 then
   raise exception using errcode='PT422',message='validation_failed',detail='reason_invalid'; end if;
 perform private.lock_inventory(p_property_id);
end;
$$;
create function private.replay_request(p_property_id uuid,p_key text,p_hash text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_request public.reservation_requests%rowtype;
begin
 if p_key is null then raise exception using errcode='PT422',message='validation_failed',detail='idempotency_key_invalid'; end if;
 select * into v_request from public.reservation_requests where property_id=p_property_id and idempotency_key=p_key;
 if found then
   if v_request.request_hash<>p_hash then raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
   return v_request.result || '{"replayed":true}'::jsonb;
 end if;
 return null;
end;
$$;
create function private.reservation_snapshot(p_reservation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('reservation',to_jsonb(r),'items',coalesce((select jsonb_agg(
   jsonb_build_object('item',to_jsonb(s),'assignments',coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at,a.id)
   from public.room_assignments a where a.stay_item_id=s.id),'[]'::jsonb)) order by s.id)
   from public.stay_items s where s.reservation_id=r.id),'[]'::jsonb))
 from public.reservations r where r.id=p_reservation_id;
$$;
create index reservations_hold_expiry on public.reservations(property_id,hold_expires_at,id)
 where status='pending' and hold_expires_at is not null;

-- NULL limit is private opportunistic recovery for normal booking operations.
-- Public recovery is bounded and restart-safe, and records the actual staff actor.
create function private.expire_holds(p_property_id uuid,p_limit integer,p_exclude uuid default null) returns integer
language plpgsql volatile security definer set search_path='' as $$
declare v_id uuid; v_count integer:=0; v_before jsonb;
begin
 for v_id in select id from public.reservations where property_id=p_property_id
   and status='pending' and hold_expires_at<=clock_timestamp() and id is distinct from p_exclude
   order by hold_expires_at,id limit p_limit for update
 loop
   v_before:=private.reservation_snapshot(v_id);
   update public.room_assignments set released_at=now() where released_at is null
     and stay_item_id in(select id from public.stay_items where reservation_id=v_id);
   update public.reservations set status='cancelled',revision=revision+1,updated_at=now() where id=v_id;
   insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
   values(p_property_id,auth.uid(),'reservation.hold_expired','reservation',v_id,
     jsonb_build_object('reason','hold_expired','before',v_before,'after',private.reservation_snapshot(v_id)));
   v_count:=v_count+1;
 end loop;
 if v_count>0 then perform private.reconcile_inventory(p_property_id); end if;
 return v_count;
end;
$$;
create function public.release_expired_holds(p_property_id uuid,p_limit integer default 100) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_count integer;
begin
 perform private.authorize_inventory(p_property_id);
 if p_limit is null or p_limit not between 1 and 100 then
   raise exception using errcode='PT422',message='validation_failed',detail='limit_invalid'; end if;
 v_count:=private.expire_holds(p_property_id,p_limit);
 return jsonb_build_object('released',v_count,'has_more',exists(select 1 from public.reservations
   where property_id=p_property_id and status='pending' and hold_expires_at<=clock_timestamp()));
end;
$$;

create function private.create_booking(
 p_property_id uuid,p_idempotency_key text,p_guest jsonb,p_items jsonb,
 p_source public.reservation_source,p_notes text,p_hold_expires_at timestamptz
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 v_hash text; v_result jsonb; v_existing public.reservations%rowtype; v_items jsonb; v_item jsonb;
 v_guest_id uuid; v_reservation_id uuid; v_item_id uuid; v_code text; v_currency text;
 v_name text:=nullif(btrim(p_guest->>'full_name'),'');
 v_email text:=nullif(lower(btrim(p_guest->>'email')),'');
 v_phone text:=nullif(btrim(p_guest->>'phone'),'');
begin
 perform private.authorize_inventory(p_property_id,p_idempotency_key);
 v_hash:=md5(jsonb_build_object('guest',p_guest,'items',p_items,'source',p_source,'notes',p_notes)::text);
 if p_hold_expires_at is not null then v_hash:=md5(v_hash||p_hold_expires_at::text); end if;
 v_result:=private.replay_request(p_property_id,p_idempotency_key,v_hash);
 if v_result is not null then return v_result; end if;
 -- P01 requests remain replayable after migration and later revision changes.
 select * into v_existing from public.reservations where property_id=p_property_id and idempotency_key=p_idempotency_key;
 if found then
   if v_existing.request_hash<>v_hash then raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
   return jsonb_build_object('reservation_id',v_existing.id,'code',v_existing.code,'replayed',true);
 end if;
 if p_hold_expires_at is not null and (p_hold_expires_at<=clock_timestamp() or p_hold_expires_at>clock_timestamp()+interval '24 hours') then
   raise exception using errcode='PT422',message='validation_failed',detail='hold_expiry_invalid'; end if;
 if jsonb_typeof(p_guest) is distinct from 'object' or v_name is null or length(v_name)>200 then
   raise exception using errcode='PT422',message='validation_failed',detail='guest_name_required'; end if;
 if v_email is not null and v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
   raise exception using errcode='PT422',message='validation_failed',detail='guest_email_invalid'; end if;
 if v_phone is not null and length(v_phone)>40 then
   raise exception using errcode='PT422',message='validation_failed',detail='guest_phone_invalid'; end if;
 if p_notes is not null and length(p_notes)>4000 then
   raise exception using errcode='PT422',message='validation_failed',detail='notes_too_long'; end if;
 v_items:=private.validate_stay_items(p_property_id,p_items);
 if exists(select 1 from jsonb_array_elements(v_items) i where i->>'id' is not null) then
   raise exception using errcode='PT422',message='validation_failed',detail='item_malformed'; end if;
 perform private.expire_holds(p_property_id,null);
 select default_currency into v_currency from public.properties where id=p_property_id;
 insert into public.guests(property_id,full_name,email,phone) values(p_property_id,v_name,v_email,v_phone) returning id into v_guest_id;
 v_code:='R-'||lpad(nextval('public.reservation_code_seq')::text,6,'0');
 insert into public.reservations(property_id,code,status,source,primary_guest_id,currency,notes,idempotency_key,request_hash,created_by,hold_expires_at)
 values(p_property_id,v_code,case when p_hold_expires_at is null then 'confirmed'::public.reservation_status else 'pending' end,
   p_source,v_guest_id,v_currency,nullif(btrim(p_notes),''),p_idempotency_key,v_hash,auth.uid(),p_hold_expires_at) returning id into v_reservation_id;
 for v_item in select value from jsonb_array_elements(v_items) loop
   insert into public.stay_items(property_id,reservation_id,room_type_id,arrival,departure,adults,children)
   values(p_property_id,v_reservation_id,(v_item->>'room_type_id')::uuid,(v_item->>'arrival')::date,(v_item->>'departure')::date,
     (v_item->>'adults')::integer,(v_item->>'children')::integer) returning id into v_item_id;
   insert into public.room_assignments(property_id,stay_item_id,room_id,nights,created_by)
   values(p_property_id,v_item_id,(v_item->>'room_id')::uuid,daterange((v_item->>'arrival')::date,(v_item->>'departure')::date,'[)'),auth.uid());
 end loop;
 perform private.reconcile_inventory(p_property_id);
 insert into public.folios(property_id,reservation_id,currency) values(p_property_id,v_reservation_id,v_currency);
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),case when p_hold_expires_at is null then 'reservation.created' else 'reservation.hold_created' end,
   'reservation',v_reservation_id,jsonb_build_object('code',v_code,'source',p_source,'items',jsonb_array_length(v_items)));
 v_result:=jsonb_build_object('reservation_id',v_reservation_id,'code',v_code,'replayed',false);
 insert into public.reservation_requests(property_id,idempotency_key,request_hash,result,actor_id)
 values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
exception when exclusion_violation then
 raise exception using errcode='PT409',message='room_unavailable';
end;
$$;
create or replace function public.create_reservation(
 p_property_id uuid,p_idempotency_key text,p_guest jsonb,p_items jsonb,
 p_source public.reservation_source default 'direct',p_notes text default null
) returns jsonb language sql volatile security definer set search_path='' as $$
 select private.create_booking(p_property_id,p_idempotency_key,p_guest,p_items,p_source,p_notes,null);
$$;
create function public.create_reservation_hold(
 p_property_id uuid,p_idempotency_key text,p_guest jsonb,p_items jsonb,p_expires_at timestamptz,
 p_source public.reservation_source default 'direct',p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
 if p_expires_at is null then raise exception using errcode='PT422',message='validation_failed',detail='hold_expiry_invalid'; end if;
 return private.create_booking(p_property_id,p_idempotency_key,p_guest,p_items,p_source,p_notes,p_expires_at);
end;
$$;

create function public.mutate_reservation(
 p_property_id uuid,p_action text,p_reservation_id uuid,p_expected_revision integer,
 p_idempotency_key text,p_reason text,p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 v_hash text; v_result jsonb; v_reservation public.reservations%rowtype;
 v_before jsonb; v_items jsonb; v_item jsonb; v_id uuid;
 v_stay public.stay_items%rowtype; v_segment jsonb; v_cursor date; v_arrival date; v_departure date; v_room uuid;
begin
 perform private.authorize_inventory(p_property_id,p_idempotency_key,p_reason);
 if p_reason is null or p_expected_revision is null or p_expected_revision<1
   or p_action is null or p_action not in ('change','cancel','assign','confirm_hold') then
   raise exception using errcode='PT422',message='validation_failed',detail='mutation_invalid'; end if;
 v_hash:=md5(jsonb_build_object('action',p_action,'reservation_id',p_reservation_id,
   'expected_revision',p_expected_revision,'reason',p_reason,'payload',p_payload)::text);
 v_result:=private.replay_request(p_property_id,p_idempotency_key,v_hash);
 if v_result is not null then return v_result; end if;
 if exists(select 1 from public.reservations where property_id=p_property_id and idempotency_key=p_idempotency_key) then
   raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
 select * into v_reservation from public.reservations where id=p_reservation_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
 if v_reservation.revision<>p_expected_revision then raise exception using errcode='PT409',message='stale_revision'; end if;
 if v_reservation.status not in ('pending','confirmed') and not(p_action='assign' and v_reservation.status='in_house') then
   raise exception using errcode='PT422',message='validation_failed',detail='transition_invalid'; end if;
 if p_action<>'cancel' and v_reservation.status='pending' and v_reservation.hold_expires_at<=clock_timestamp() then
   raise exception using errcode='PT422',message='validation_failed',detail='hold_expired'; end if;
 -- Reclaim other expired holds before assignment exclusions and type checks.
 -- Excluding the target preserves the status/revision checked above.
 perform private.expire_holds(p_property_id,null,p_reservation_id);
 v_before:=private.reservation_snapshot(p_reservation_id);

 if p_action='change' then
   v_items:=private.validate_stay_items(p_property_id,p_payload->'items');
   if length(p_payload->>'notes')>4000 then
     raise exception using errcode='PT422',message='validation_failed',detail='notes_too_long'; end if;
   if (select count(*) from jsonb_array_elements(v_items) i where i->>'id' is not null)<>
      (select count(distinct i->>'id') from jsonb_array_elements(v_items) i) then
     raise exception using errcode='PT422',message='validation_failed',detail='stay_item_invalid'; end if;
   if exists(select 1 from jsonb_array_elements(v_items) i where i->>'id' is not null and not exists(
      select 1 from public.stay_items s where s.id=(i->>'id')::uuid and s.reservation_id=p_reservation_id and s.removed_at is null)) then
     raise exception using errcode='PT422',message='validation_failed',detail='stay_item_invalid'; end if;
   update public.room_assignments set released_at=now() where released_at is null and stay_item_id in(
     select id from public.stay_items where reservation_id=p_reservation_id and removed_at is null);
   update public.stay_items set removed_at=now() where reservation_id=p_reservation_id and removed_at is null
     and id not in(select (i->>'id')::uuid from jsonb_array_elements(v_items) i where i->>'id' is not null);
   for v_item in select value from jsonb_array_elements(v_items) loop
     v_id:=(v_item->>'id')::uuid;
     if v_id is null then
       insert into public.stay_items(property_id,reservation_id,room_type_id,arrival,departure,adults,children)
       values(p_property_id,p_reservation_id,(v_item->>'room_type_id')::uuid,(v_item->>'arrival')::date,(v_item->>'departure')::date,
         (v_item->>'adults')::integer,(v_item->>'children')::integer) returning id into v_id;
     else
       update public.stay_items set room_type_id=(v_item->>'room_type_id')::uuid,arrival=(v_item->>'arrival')::date,
         departure=(v_item->>'departure')::date,adults=(v_item->>'adults')::integer,children=(v_item->>'children')::integer where id=v_id;
     end if;
     insert into public.room_assignments(property_id,stay_item_id,room_id,nights,created_by)
     values(p_property_id,v_id,(v_item->>'room_id')::uuid,daterange((v_item->>'arrival')::date,(v_item->>'departure')::date,'[)'),auth.uid());
   end loop;
   update public.reservations set notes=case when p_payload ? 'notes' then nullif(btrim(p_payload->>'notes'),'') else notes end where id=p_reservation_id;
 elsif p_action='cancel' then
   update public.room_assignments set released_at=now() where released_at is null and stay_item_id in(select id from public.stay_items where reservation_id=p_reservation_id);
   update public.reservations set status='cancelled' where id=p_reservation_id;
 elsif p_action='assign' then
   select * into v_stay from public.stay_items where id=(p_payload->>'stay_item_id')::uuid and reservation_id=p_reservation_id and removed_at is null;
   if not found then raise exception using errcode='PT422',message='validation_failed',detail='stay_item_invalid'; end if;
   if jsonb_typeof(p_payload->'segments') is distinct from 'array' then
     raise exception using errcode='PT422',message='validation_failed',detail='segments_invalid'; end if;
   if jsonb_array_length(p_payload->'segments') not between 1 and 90 then
     raise exception using errcode='PT422',message='validation_failed',detail='segments_invalid'; end if;
   v_cursor:=v_stay.arrival;
   update public.room_assignments set released_at=now() where stay_item_id=v_stay.id and released_at is null;
   for v_segment in select value from jsonb_array_elements(p_payload->'segments') loop
     if not(v_segment ? 'room_id') or coalesce(v_segment->>'arrival','') !~ '^\d{4}-\d{2}-\d{2}$'
       or coalesce(v_segment->>'departure','') !~ '^\d{4}-\d{2}-\d{2}$' then
       raise exception using errcode='PT422',message='validation_failed',detail='segments_invalid'; end if;
     v_arrival:=(v_segment->>'arrival')::date; v_departure:=(v_segment->>'departure')::date; v_room:=(v_segment->>'room_id')::uuid;
     if v_arrival is distinct from v_cursor or v_departure is null or v_departure<=v_arrival or v_departure>v_stay.departure then
       raise exception using errcode='PT422',message='validation_failed',detail='segments_invalid'; end if;
     if v_room is not null and not exists(select 1 from public.rooms where id=v_room and property_id=p_property_id and room_type_id=v_stay.room_type_id and active) then
       raise exception using errcode='PT422',message='validation_failed',detail='room_invalid'; end if;
     insert into public.room_assignments(property_id,stay_item_id,room_id,nights,created_by)
     values(p_property_id,v_stay.id,v_room,daterange(v_arrival,v_departure,'[)'),auth.uid());
     v_cursor:=v_departure;
   end loop;
   if v_cursor<>v_stay.departure then raise exception using errcode='PT422',message='validation_failed',detail='segments_invalid'; end if;
 elsif p_action='confirm_hold' then
   if v_reservation.status<>'pending' or v_reservation.hold_expires_at is null then
     raise exception using errcode='PT422',message='validation_failed',detail='transition_invalid'; end if;
   update public.reservations set status='confirmed' where id=p_reservation_id;
 end if;
 perform private.reconcile_inventory(p_property_id);
 update public.reservations set revision=revision+1,updated_at=now() where id=p_reservation_id;
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),'reservation.'||p_action,'reservation',p_reservation_id,
   jsonb_build_object('reason',p_reason,'before',v_before,'after',private.reservation_snapshot(p_reservation_id)));
 v_result:=jsonb_build_object('reservation_id',p_reservation_id,'revision',v_reservation.revision+1,'replayed',false);
 insert into public.reservation_requests(property_id,idempotency_key,request_hash,result,actor_id)
 values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
exception when exclusion_violation then
 raise exception using errcode='PT409',message='room_unavailable';
 when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
 raise exception using errcode='PT422',message='validation_failed',detail='mutation_invalid';
end;
$$;

-- A block's identity survives release. Independent overlapping blocks are kept;
-- blocked capacity counts distinct active rooms, so releasing one cannot clear another.
create function public.set_inventory_block(
 p_property_id uuid,p_idempotency_key text,p_reason text,p_blocked boolean,
 p_room_id uuid default null,p_arrival date default null,p_departure date default null,p_block_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_hash text; v_result jsonb; v_block public.inventory_blocks%rowtype; v_id uuid;
begin
 perform private.authorize_inventory(p_property_id,p_idempotency_key,p_reason);
 if p_reason is null or p_blocked is null then
   raise exception using errcode='PT422',message='validation_failed',detail='block_invalid'; end if;
 v_hash:=md5(jsonb_build_object('action','block','blocked',p_blocked,'reason',p_reason,'room_id',p_room_id,
   'arrival',p_arrival,'departure',p_departure,'block_id',p_block_id)::text);
 v_result:=private.replay_request(p_property_id,p_idempotency_key,v_hash);
 if v_result is not null then return v_result; end if;
 if exists(select 1 from public.reservations where property_id=p_property_id and idempotency_key=p_idempotency_key) then
   raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
 perform private.expire_holds(p_property_id,null);
 if p_blocked then
   if p_block_id is not null or p_arrival is null or p_departure is null or p_departure<=p_arrival or p_departure-p_arrival>366
     or p_arrival<(select (now() at time zone timezone)::date from public.properties where id=p_property_id)
     or not exists(select 1 from public.rooms where id=p_room_id and property_id=p_property_id and active) then
     raise exception using errcode='PT422',message='validation_failed',detail='block_invalid'; end if;
   insert into public.inventory_blocks(property_id,room_id,arrival,departure,reason,created_by)
   values(p_property_id,p_room_id,p_arrival,p_departure,p_reason,auth.uid()) returning id into v_id;
 else
   select * into v_block from public.inventory_blocks where id=p_block_id and property_id=p_property_id for update;
   if not found then raise exception using errcode='PT404',message='block_not_found'; end if;
   if v_block.released_at is not null then raise exception using errcode='PT422',message='validation_failed',detail='block_released'; end if;
   v_id:=v_block.id;
   update public.inventory_blocks set released_at=now() where id=v_id;
 end if;
 perform private.reconcile_inventory(p_property_id);
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),case when p_blocked then 'inventory.block_created' else 'inventory.block_released' end,
   'inventory_block',v_id,jsonb_build_object('reason',p_reason,'before',to_jsonb(v_block),'after',
   (select to_jsonb(b) from public.inventory_blocks b where id=v_id)));
 v_result:=jsonb_build_object('block_id',v_id,'replayed',false);
 insert into public.reservation_requests(property_id,idempotency_key,request_hash,result,actor_id)
 values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
end;
$$;

-- Search remains user-scoped and bounded even if called without the TS layer.
-- strpos implements literal substring matching, avoiding PostgREST filter injection.
create function public.search_reservations(
 p_property_id uuid,p_query text,p_status public.reservation_status default null,
 p_from date default null,p_to date default null,p_limit integer default 25
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_ids jsonb; v_count integer;
begin
 if not private.has_permission(p_property_id,'reservations.view') then
   raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_query is null or length(p_query)>200 or p_limit is null or p_limit not between 1 and 100
   or ((p_from is null)<>(p_to is null)) or p_to<=p_from then
   raise exception using errcode='PT422',message='validation_failed',detail='search_invalid'; end if;
 select coalesce(jsonb_agg(q.id order by q.created_at desc,q.id),'[]'::jsonb),count(*) into v_ids,v_count
 from (select r.id,r.created_at from public.reservations r join public.guests g on g.id=r.primary_guest_id
   where r.property_id=p_property_id and (p_status is null or r.status=p_status)
     and (p_from is null or exists(select 1 from public.stay_items s where s.reservation_id=r.id
       and s.removed_at is null and s.arrival<p_to and s.departure>p_from))
     and (strpos(lower(r.code),lower(btrim(p_query)))>0 or strpos(lower(coalesce(r.source_reference,'')),lower(btrim(p_query)))>0
       or strpos(lower(g.full_name),lower(btrim(p_query)))>0 or strpos(lower(coalesce(g.email,'')),lower(btrim(p_query)))>0
       or strpos(lower(coalesce(g.phone,'')),lower(btrim(p_query)))>0)
   order by r.created_at desc,r.id limit p_limit+1) q;
 return jsonb_build_object('ids',v_ids,'has_more',v_count>p_limit);
end;
$$;

-- Private definer functions are deliberately not callable over RPC or by staff.
revoke all on function private.lock_inventory(uuid),private.reconcile_inventory(uuid),
 private.room_inventory_guard(),private.room_inventory_refresh(),private.validate_stay_items(uuid,jsonb),
 private.authorize_inventory(uuid,text,text),private.replay_request(uuid,text,text),
 private.reservation_snapshot(uuid),private.expire_holds(uuid,integer,uuid),
 private.create_booking(uuid,text,jsonb,jsonb,public.reservation_source,text,timestamptz)
 from public,anon,authenticated;
revoke all on function public.create_reservation_hold(uuid,text,jsonb,jsonb,timestamptz,public.reservation_source,text),
 public.mutate_reservation(uuid,text,uuid,integer,text,text,jsonb),
 public.set_inventory_block(uuid,text,text,boolean,uuid,date,date,uuid),
 public.release_expired_holds(uuid,integer),
 public.search_reservations(uuid,text,public.reservation_status,date,date,integer) from public,anon;
grant execute on function public.create_reservation_hold(uuid,text,jsonb,jsonb,timestamptz,public.reservation_source,text),
 public.mutate_reservation(uuid,text,uuid,integer,text,text,jsonb),
 public.set_inventory_block(uuid,text,text,boolean,uuid,date,date,uuid),
 public.release_expired_holds(uuid,integer),
 public.search_reservations(uuid,text,public.reservation_status,date,date,integer) to authenticated;

-- Read-only projection. Suggestion-only AI may use getters: no expiry writes,
-- revision/audit changes, or implicit recovery are allowed on this path.
-- Historical capacity/blocks preserve recorded nightly evidence; active rooms
-- determine today's/future capacity. Unknown past capacity cannot be reconstructed.
create function public.read_reservation_calendar(p_property_id uuid,p_from date,p_to date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_today date; v_inventory jsonb; v_live_ids jsonb;
begin
 if not private.has_permission(p_property_id,'reservations.view') then
   raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>62 then
   raise exception using errcode='PT422',message='validation_failed',detail='calendar_range_invalid'; end if;
 select (now() at time zone timezone)::date into v_today from public.properties where id=p_property_id;
 select coalesce(jsonb_agg(jsonb_build_object('room_type_id',q.room_type_id,'night',q.night,
   'capacity',q.capacity,'committed',q.committed,'blocked',q.blocked) order by q.room_type_id,q.night),'[]'::jsonb)
 into v_inventory from (
   select t.id room_type_id,d::date night,
     case when d::date<v_today and n.capacity is not null then n.capacity else
       (select count(*) from public.rooms x where x.room_type_id=t.id and x.active) end capacity,
     (select count(*) from public.stay_items s join public.reservations r on r.id=s.reservation_id
       where s.room_type_id=t.id and s.removed_at is null and s.nights @> d::date
         and r.status in ('pending','confirmed','in_house','checked_out')
         and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=statement_timestamp())) committed,
     case when d::date<v_today and n.blocked is not null then n.blocked else
       (select count(distinct b.room_id) from public.inventory_blocks b join public.rooms x on x.id=b.room_id
         where x.room_type_id=t.id and x.active and b.released_at is null and b.nights @> d::date) end blocked
   from public.room_types t cross join generate_series(p_from,p_to-1,interval '1 day') d
     left join public.inventory_nights n on n.room_type_id=t.id and n.night=d::date
   where t.property_id=p_property_id and t.active
 ) q;
 select coalesce(jsonb_agg(s.id order by s.id),'[]'::jsonb) into v_live_ids
 from public.stay_items s join public.reservations r on r.id=s.reservation_id
 where s.property_id=p_property_id and s.removed_at is null and s.arrival<p_to and s.departure>p_from
   and r.status in ('pending','confirmed','in_house','checked_out')
   and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=statement_timestamp());
 return jsonb_build_object('inventory',v_inventory,'live_stay_ids',v_live_ids);
end;
$$;
revoke all on function public.read_reservation_calendar(uuid,date,date) from public,anon;
grant execute on function public.read_reservation_calendar(uuid,date,date) to authenticated;
