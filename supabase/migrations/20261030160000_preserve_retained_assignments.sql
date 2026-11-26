-- Coordinator P02/P03 integration correction. Applied migrations stay immutable.
-- Preserve allocations during notes/occupancy edits; current grants remain narrow.

create or replace function public.mutate_reservation(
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
   -- An unchanged retained item with no explicit new room keeps its complete
   -- allocation partition. Explicit unassignment uses assignReservation.
   update public.room_assignments a set released_at=now()
   where a.released_at is null and a.stay_item_id in(
     select id from public.stay_items where reservation_id=p_reservation_id and removed_at is null)
   and not exists (
     select 1 from jsonb_array_elements(v_items) i
     join public.stay_items s on s.id=(i->>'id')::uuid
     where s.id=a.stay_item_id and (i->>'room_id') is null
       and s.room_type_id=(i->>'room_type_id')::uuid
       and s.arrival=(i->>'arrival')::date and s.departure=(i->>'departure')::date
   );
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
     if not exists(select 1 from public.room_assignments where stay_item_id=v_id and released_at is null) then
       insert into public.room_assignments(property_id,stay_item_id,room_id,nights,created_by)
       values(p_property_id,v_id,(v_item->>'room_id')::uuid,daterange((v_item->>'arrival')::date,(v_item->>'departure')::date,'[)'),auth.uid());
     end if;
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
