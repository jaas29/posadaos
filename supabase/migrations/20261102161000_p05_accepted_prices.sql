-- Coordinator-owned atomic accepted-price validation and immutable snapshots.
-- Lock order is inventory authorization/lock, then rate_plans FOR SHARE.

create function private.accepted_rate_quote(
  p_property_id uuid,
  p_currency text,
  p_item jsonb,
  p_item_index integer
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_plan public.rate_plans%rowtype;
  v_quote jsonb;
  v_total numeric;
  v_revision integer;
  v_plan_id uuid;
begin
  if jsonb_typeof(p_item->'rate_plan_id') is distinct from 'string'
    or jsonb_typeof(p_item->'accepted_total_minor') is distinct from 'string'
    or jsonb_typeof(p_item->'accepted_rate_plan_revision') is distinct from 'number'
    or p_item->'accepted_price_acknowledged' is distinct from 'true'::jsonb
    or coalesce(p_item->>'accepted_total_minor', '') !~ '^[0-9]{1,19}$'
    or coalesce(p_item->>'accepted_rate_plan_revision', '') !~ '^[1-9][0-9]*$' then
    raise exception using errcode='PT422', message='validation_failed', detail='price_acceptance_invalid', hint=p_item_index::text;
  end if;
  begin
    v_plan_id := (p_item->>'rate_plan_id')::uuid;
    v_total := (p_item->>'accepted_total_minor')::numeric;
    v_revision := (p_item->>'accepted_rate_plan_revision')::integer;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode='PT422', message='validation_failed', detail='price_acceptance_invalid', hint=p_item_index::text;
  end;
  if v_total > 9223372036854775807 then
    raise exception using errcode='PT422', message='validation_failed', detail='price_acceptance_invalid', hint=p_item_index::text;
  end if;
  select * into v_plan from public.rate_plans
   where id=v_plan_id and property_id=p_property_id and active for share;
  if not found then
    raise exception using errcode='PT422', message='validation_failed', detail='price_unavailable', hint=p_item_index::text;
  end if;
  if v_plan.currency::text <> p_currency then
    raise exception using errcode='PT422', message='validation_failed', detail='price_currency_mismatch', hint=p_item_index::text;
  end if;
  if (p_item->>'departure')::date - (p_item->>'arrival')::date > 60 then
    raise exception using errcode='PT422', message='validation_failed', detail='price_unavailable', hint=p_item_index::text;
  end if;
  v_quote := private.quote_stay_item(
    p_property_id, v_plan.id, (p_item->>'room_type_id')::uuid,
    (p_item->>'arrival')::date, (p_item->>'departure')::date,
    (p_item->>'adults')::integer, (p_item->>'children')::integer
  );
  if v_quote->>'outcome' <> 'quoted' then
    raise exception using errcode='PT422', message='validation_failed', detail='price_unavailable', hint=p_item_index::text;
  end if;
  if (v_quote->>'total_minor')::numeric <> v_total
    or (v_quote->>'rate_plan_revision')::integer <> v_revision then
    raise exception using errcode='PT409', message='price_changed', detail='price_changed', hint=p_item_index::text;
  end if;
  return v_quote;
end;
$$;
revoke all on function private.accepted_rate_quote(uuid,text,jsonb,integer) from public, anon, authenticated;

create function private.store_stay_price_snapshot(
  p_property_id uuid,
  p_reservation_id uuid,
  p_stay_item_id uuid,
  p_reservation_revision integer,
  p_quote jsonb
) returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into public.stay_price_snapshots(
    property_id, reservation_id, stay_item_id, reservation_revision,
    rate_plan_id, rate_plan_revision, currency, total_minor, snapshot, accepted_by
  ) values (
    p_property_id, p_reservation_id, p_stay_item_id, p_reservation_revision,
    (p_quote->>'rate_plan_id')::uuid, (p_quote->>'rate_plan_revision')::integer,
    p_quote->>'currency', (p_quote->>'total_minor')::bigint, p_quote, auth.uid()
  );
end;
$$;
revoke all on function private.store_stay_price_snapshot(uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated;

create or replace function private.create_booking(
  p_property_id uuid, p_idempotency_key text, p_guest jsonb, p_items jsonb,
  p_source public.reservation_source, p_notes text, p_hold_expires_at timestamptz
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_result jsonb; v_existing public.reservations%rowtype;
  v_items jsonb; v_item jsonb; v_raw jsonb; v_quote jsonb; v_quotes jsonb:='[]'::jsonb;
  v_guest_id uuid; v_reservation_id uuid; v_item_id uuid; v_code text; v_currency text; v_idx integer;
  v_name text:=nullif(btrim(p_guest->>'full_name'),'');
  v_email text:=nullif(lower(btrim(p_guest->>'email')),'');
  v_phone text:=nullif(btrim(p_guest->>'phone'),'');
begin
  perform private.authorize_inventory(p_property_id,p_idempotency_key);
  v_hash:=md5(jsonb_build_object('guest',p_guest,'items',p_items,'source',p_source,'notes',p_notes)::text);
  if p_hold_expires_at is not null then v_hash:=md5(v_hash||p_hold_expires_at::text); end if;
  v_result:=private.replay_request(p_property_id,p_idempotency_key,v_hash);
  if v_result is not null then return v_result; end if;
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
  select default_currency into v_currency from public.properties where id=p_property_id;
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_idx:=(v_item->>'idx')::integer;
    v_raw:=p_items->v_idx;
    if v_raw ? 'rate_plan_id' or v_raw ? 'accepted_total_minor' or v_raw ? 'accepted_rate_plan_revision' then
      if not (v_raw ? 'rate_plan_id') then
        raise exception using errcode='PT422',message='validation_failed',detail='price_acceptance_invalid',hint=v_idx::text;
      end if;
      v_quote:=private.accepted_rate_quote(p_property_id,v_currency,v_raw,v_idx);
    else
      v_quote:=null;
    end if;
    v_quotes:=v_quotes||jsonb_build_array(v_quote);
  end loop;
  perform private.expire_holds(p_property_id,null);
  insert into public.guests(property_id,full_name,email,phone) values(p_property_id,v_name,v_email,v_phone) returning id into v_guest_id;
  v_code:='R-'||lpad(nextval('public.reservation_code_seq')::text,6,'0');
  insert into public.reservations(property_id,code,status,source,primary_guest_id,currency,notes,idempotency_key,request_hash,created_by,hold_expires_at)
  values(p_property_id,v_code,case when p_hold_expires_at is null then 'confirmed'::public.reservation_status else 'pending'::public.reservation_status end,
    p_source,v_guest_id,v_currency,nullif(btrim(p_notes),''),p_idempotency_key,v_hash,auth.uid(),p_hold_expires_at) returning id into v_reservation_id;
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_idx:=(v_item->>'idx')::integer;
    insert into public.stay_items(property_id,reservation_id,room_type_id,arrival,departure,adults,children)
    values(p_property_id,v_reservation_id,(v_item->>'room_type_id')::uuid,(v_item->>'arrival')::date,(v_item->>'departure')::date,
      (v_item->>'adults')::integer,(v_item->>'children')::integer) returning id into v_item_id;
    insert into public.room_assignments(property_id,stay_item_id,room_id,nights,created_by)
    values(p_property_id,v_item_id,(v_item->>'room_id')::uuid,daterange((v_item->>'arrival')::date,(v_item->>'departure')::date,'[)'),auth.uid());
    v_quote:=v_quotes->v_idx;
    if v_quote is not null and v_quote <> 'null'::jsonb then
      perform private.store_stay_price_snapshot(p_property_id,v_reservation_id,v_item_id,1,v_quote);
    end if;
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


-- Preserve-retained-allocation semantics from P02 plus atomic rate acceptance.
create or replace function public.mutate_reservation(
 p_property_id uuid,p_action text,p_reservation_id uuid,p_expected_revision integer,
 p_idempotency_key text,p_reason text,p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 v_hash text; v_result jsonb; v_reservation public.reservations%rowtype;
 v_before jsonb; v_items jsonb; v_item jsonb; v_raw jsonb; v_quotes jsonb:='[]'::jsonb;
 v_quote jsonb; v_previous_snapshot jsonb; v_has_snapshot boolean; v_basis_changed boolean; v_idx integer; v_id uuid;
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
   for v_item in select value from jsonb_array_elements(v_items) loop
     v_idx:=(v_item->>'idx')::integer;
     v_raw:=p_payload->'items'->v_idx;
     if v_raw ? 'rate_plan_id' or v_raw ? 'accepted_total_minor' or v_raw ? 'accepted_rate_plan_revision' then
       if not (v_raw ? 'rate_plan_id') then
         raise exception using errcode='PT422',message='validation_failed',detail='price_acceptance_invalid',hint=v_idx::text;
       end if;
       v_quote:=private.accepted_rate_quote(p_property_id,v_reservation.currency,v_raw,v_idx);
     else
       v_quote:=null;
     end if;
     v_quotes:=v_quotes||jsonb_build_array(v_quote);
   end loop;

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
     v_idx:=(v_item->>'idx')::integer;
     v_quote:=v_quotes->v_idx;
     if v_quote='null'::jsonb then v_quote:=null; end if;
     v_has_snapshot:=false; v_previous_snapshot:=null; v_basis_changed:=false;
     if v_id is not null then
       select * into v_stay from public.stay_items where id=v_id and reservation_id=p_reservation_id and removed_at is null for update;
       v_basis_changed:=v_stay.room_type_id is distinct from (v_item->>'room_type_id')::uuid
         or v_stay.arrival is distinct from (v_item->>'arrival')::date
         or v_stay.departure is distinct from (v_item->>'departure')::date
         or v_stay.adults is distinct from (v_item->>'adults')::integer
         or v_stay.children is distinct from (v_item->>'children')::integer;
       select snapshot into v_previous_snapshot from public.stay_price_snapshots
        where stay_item_id=v_id order by reservation_revision desc limit 1;
       v_has_snapshot:=found;
       if v_has_snapshot and v_basis_changed and v_quote is null then
         raise exception using errcode='PT422',message='validation_failed',detail='price_acceptance_required',hint=v_idx::text;
       end if;
     end if;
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
     if v_quote is not null and (not v_has_snapshot or v_previous_snapshot is distinct from v_quote) then
       perform private.store_stay_price_snapshot(p_property_id,p_reservation_id,v_id,v_reservation.revision+1,v_quote);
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
