-- Direct booking uses the existing reservation transaction and SQL quote engine.
alter type public.reservation_source add value 'direct_web';

-- Guest submissions have an explicit source and no staff identity.
alter table public.stay_price_snapshots alter column accepted_by drop not null;
alter table public.reservation_requests alter column actor_id drop not null;

create or replace function private.create_booking(
  p_property_id uuid, p_idempotency_key text, p_guest jsonb, p_items jsonb,
  p_source public.reservation_source, p_notes text, p_hold_expires_at timestamptz,
  p_web_status public.reservation_status
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_result jsonb; v_existing public.reservations%rowtype;
  v_items jsonb; v_item jsonb; v_raw jsonb; v_quote jsonb; v_quotes jsonb:='[]'::jsonb;
  v_guest_id uuid; v_reservation_id uuid; v_item_id uuid; v_code text; v_currency text; v_idx integer;
  v_name text:=nullif(btrim(p_guest->>'full_name'),'');
  v_email text:=nullif(lower(btrim(p_guest->>'email')),'');
  v_phone text:=nullif(btrim(p_guest->>'phone'),'');
begin
  if p_web_status is null then
    perform private.authorize_inventory(p_property_id,p_idempotency_key);
    if p_source = 'direct_web' then
      raise exception using errcode='PT403', message='permission_denied';
    end if;
  else
    -- Only the scoped web submit function can supply a web status.
    perform private.lock_inventory(p_property_id);
  end if;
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
      if p_web_status is not null and v_quote is distinct from v_raw->'web_quote' then
        raise exception using errcode='PT409',message='price_changed';
      end if;
    else
      v_quote:=null;
    end if;
    v_quotes:=v_quotes||jsonb_build_array(v_quote);
  end loop;
  perform private.expire_holds(p_property_id,null);
  insert into public.guests(property_id,full_name,email,phone) values(p_property_id,v_name,v_email,v_phone) returning id into v_guest_id;
  v_code:='R-'||lpad(nextval('public.reservation_code_seq')::text,6,'0');
  insert into public.reservations(property_id,code,status,source,primary_guest_id,currency,notes,idempotency_key,request_hash,created_by,hold_expires_at)
  values(p_property_id,v_code,coalesce(p_web_status, case when p_hold_expires_at is null then 'confirmed'::public.reservation_status else 'pending'::public.reservation_status end),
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
  values(p_property_id,auth.uid(),case when p_web_status is not null then 'reservation.web_created' when p_hold_expires_at is null then 'reservation.created' else 'reservation.hold_created' end,
    'reservation',v_reservation_id,jsonb_build_object('code',v_code,'source',p_source,'items',jsonb_array_length(v_items)));
  v_result:=jsonb_build_object('reservation_id',v_reservation_id,'code',v_code,'replayed',false);
  insert into public.reservation_requests(property_id,idempotency_key,request_hash,result,actor_id)
  values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
  return v_result;
exception when exclusion_violation then
  raise exception using errcode='PT409',message='room_unavailable';
end;
$$;


revoke all on function private.create_booking(uuid,text,jsonb,jsonb,public.reservation_source,text,timestamptz,public.reservation_status)
  from public, anon, authenticated, posada_runtime;

-- Preserve all existing staff entry points and permission checks.
create or replace function private.create_booking(
  p_property_id uuid, p_idempotency_key text, p_guest jsonb, p_items jsonb,
  p_source public.reservation_source, p_notes text, p_hold_expires_at timestamptz
) returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.create_booking(p_property_id,p_idempotency_key,p_guest,p_items,p_source,p_notes,p_hold_expires_at,null);
$$;

create table private.direct_booking_settings (
  property_id uuid primary key references public.properties(id),
  enabled boolean not null default false,
  booking_status public.reservation_status not null default 'pending' check (booking_status in ('pending','confirmed')),
  rate_plan_id uuid references public.rate_plans(id),
  max_rooms integer not null default 1 check (max_rooms between 1 and 8),
  max_nights integer not null default 14 check (max_nights between 1 and 60),
  policies jsonb not null default '{}',
  rooms jsonb not null default '{}',
  revision integer not null default 1
);

create table private.direct_booking_offers (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  settings_revision integer not null,
  arrival date not null,
  departure date not null,
  adults integer not null,
  children integer not null,
  room_count integer not null,
  options jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create index direct_booking_offers_expiry on private.direct_booking_offers(created_at);

create table private.direct_booking_consents (
  reservation_id uuid primary key references public.reservations(id),
  property_id uuid not null,
  form_id uuid not null unique,
  receipt uuid not null unique default gen_random_uuid(),
  request_hash bytea not null,
  country text not null,
  language text not null check (language in ('es','en')),
  privacy_notice text not null,
  marketing_opt_in boolean not null default false,
  marketing_notice text not null,
  email_queued boolean not null default false,
  collected_at timestamptz not null default now(),
  foreign key (reservation_id, property_id) references public.reservations(id, property_id)
);

create table private.direct_booking_limits (
  property_id uuid not null references public.properties(id),
  action text not null,
  window_start timestamptz not null,
  bucket text not null,
  hits integer not null,
  primary key (property_id, action, window_start, bucket)
);
create index direct_booking_limits_expiry on private.direct_booking_limits(window_start);

create table private.direct_booking_ip_key (
  singleton boolean primary key default true check (singleton),
  secret uuid not null default gen_random_uuid()
);
insert into private.direct_booking_ip_key default values;

alter table private.direct_booking_settings enable row level security;
alter table private.direct_booking_offers enable row level security;
alter table private.direct_booking_consents enable row level security;
alter table private.direct_booking_limits enable row level security;
alter table private.direct_booking_ip_key enable row level security;
revoke all on private.direct_booking_settings, private.direct_booking_offers,
  private.direct_booking_consents, private.direct_booking_limits, private.direct_booking_ip_key
  from public, anon, authenticated, posada_runtime;

create function private.direct_booking_owner(p_property_id uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists (select 1 from public.memberships where property_id=p_property_id
      and user_id=auth.uid() and active and role='owner') then
    raise exception using errcode='PT403', message='permission_denied';
  end if;
end;
$$;

create function public.read_direct_booking_settings(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.direct_booking_owner(p_property_id);
  return jsonb_build_object(
    'settings', (select to_jsonb(s)-'property_id' from private.direct_booking_settings s
      where s.property_id=p_property_id),
    'mode', coalesce((select mode from public.inventory_sources where property_id=p_property_id),'posadaos'),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by code),'[]')
      from public.rate_plans where property_id=p_property_id and active and currency='CRC'),
    'room_types', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'active',active) order by code),'[]')
      from public.room_types where property_id=p_property_id)
  );
end;
$$;

create function public.save_direct_booking_settings(
  p_property_id uuid, p_revision integer, p_enabled boolean, p_booking_status text,
  p_rate_plan_id uuid, p_max_rooms integer, p_max_nights integer, p_policies jsonb, p_rooms jsonb,
  p_acknowledge boolean
) returns void language plpgsql volatile security definer set search_path='' as $$
declare
  v_revision integer;
  v_lang text;
  v_policy text;
  v_room record;
begin
  perform private.direct_booking_owner(p_property_id);
  perform private.lock_inventory(p_property_id);
  select revision into v_revision from private.direct_booking_settings where property_id=p_property_id;
  if coalesce(v_revision,0) is distinct from p_revision then
    raise exception using errcode='PT409', message='stale_revision';
  end if;
  if p_enabled is null or p_booking_status is null or p_booking_status not in ('pending','confirmed')
    or p_max_rooms is null or p_max_rooms not between 1 and 8
    or p_max_nights is null or p_max_nights not between 1 and 60
    or jsonb_typeof(p_policies) is distinct from 'object' or jsonb_typeof(p_rooms) is distinct from 'object'
    or length(p_policies::text)>25000 or length(p_rooms::text)>80000 then
    raise exception using errcode='PT422', message='invalid_settings';
  end if;
  foreach v_lang in array array['es','en'] loop
    foreach v_policy in array array['cancellation','deposit','checkin','privacy'] loop
      if jsonb_typeof(p_policies->v_lang->v_policy) is distinct from 'string'
        or coalesce(length(p_policies->v_lang->>v_policy),0)>2500
        or (p_enabled and coalesce(length(btrim(p_policies->v_lang->>v_policy)),0)=0) then
        raise exception using errcode='PT422', message='policies_required';
      end if;
    end loop;
  end loop;
  for v_room in select key, value from jsonb_each(p_rooms) loop
    if not exists(select 1 from public.room_types t where t.property_id=p_property_id and t.id::text=v_room.key)
      or jsonb_typeof(v_room.value) is distinct from 'object'
      or jsonb_typeof(v_room.value->'sell') is distinct from 'boolean'
      or jsonb_typeof(v_room.value->'es') is distinct from 'string'
      or jsonb_typeof(v_room.value->'en') is distinct from 'string'
      or jsonb_typeof(v_room.value->'photo') is distinct from 'string'
      or coalesce(length(v_room.value->>'es'),0)>800 or coalesce(length(v_room.value->>'en'),0)>800
      or coalesce(length(v_room.value->>'photo'),0)>500
      or (coalesce(v_room.value->>'photo','')<>'' and v_room.value->>'photo' !~ '^https://[^[:space:]]+$') then
      raise exception using errcode='PT422', message='invalid_room';
    end if;
  end loop;
  if p_rate_plan_id is not null and not exists(select 1 from public.rate_plans
      where id=p_rate_plan_id and property_id=p_property_id and currency='CRC' and active) then
    raise exception using errcode='PT422', message='invalid_rate_plan';
  end if;
  if p_enabled and (p_acknowledge is distinct from true or p_rate_plan_id is null
    or not exists (select 1 from public.properties where id=p_property_id and default_currency='CRC')
    or exists (select 1 from public.inventory_sources where property_id=p_property_id and mode='cloudbeds')
    or not exists (select 1 from public.room_types t where t.property_id=p_property_id and t.active
      and p_rooms->t.id::text->'sell'='true'::jsonb)) then
    raise exception using errcode='PT422', message='activation_requirements';
  end if;
  insert into private.direct_booking_settings(property_id,enabled,booking_status,rate_plan_id,max_rooms,max_nights,policies,rooms)
    values(p_property_id,p_enabled,p_booking_status::public.reservation_status,p_rate_plan_id,p_max_rooms,p_max_nights,p_policies,p_rooms)
  on conflict(property_id) do update set enabled=excluded.enabled,booking_status=excluded.booking_status,
    rate_plan_id=excluded.rate_plan_id,max_rooms=excluded.max_rooms,max_nights=excluded.max_nights,
    policies=excluded.policies,rooms=excluded.rooms,revision=direct_booking_settings.revision+1;
  insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
    values(p_property_id,auth.uid(),'reservation.web_settings_saved','property',p_property_id,
      jsonb_build_object('enabled',p_enabled,'status',p_booking_status,'revision',coalesce(v_revision,0)+1));
end;
$$;

-- Property resolution applies to every public step, including replays and confirmation.
create function private.direct_booking_property(p_slug text) returns public.properties
language sql stable security definer set search_path='' as $$
  select p.* from public.properties p join private.direct_booking_settings s on s.property_id=p.id
    where p.slug=p_slug and s.enabled and p.default_currency='CRC'
    and not exists (select 1 from public.inventory_sources i where i.property_id=p.id and i.mode='cloudbeds');
$$;

create function private.direct_booking_page(p_slug text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('name',p.name,'timezone',p.timezone,'fixture',p.is_fixture,
    'max_rooms',s.max_rooms,'max_nights',s.max_nights,'status',s.booking_status,'policies',s.policies)
  from private.direct_booking_property(p_slug) p join private.direct_booking_settings s on s.property_id=p.id;
$$;

-- Fixed windows persist across instances. Charge the shared bucket first so traffic over
-- the property cap cannot create an unbounded number of IP rows. A denied call commits its counters.
create function private.direct_booking_limit(p_slug text, p_action text, p_ip inet) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare
  v_property uuid;
  v_window timestamptz;
  v_ip_bucket text;
  v_hits integer;
  v_property_cap integer := case p_action when 'search' then 240 else 60 end;
  v_ip_cap integer := case p_action when 'search' then 30 else 6 end;
begin
  if p_action is null or p_action not in ('search','submit') then return false; end if;
  select id into v_property from private.direct_booking_property(p_slug);
  if v_property is null then return false; end if;
  v_window:=date_bin(case p_action when 'search' then interval '1 minute' else interval '10 minutes' end,
    clock_timestamp(), '2000-01-01 00:00:00+00'::timestamptz);
  -- Group IPv6 privacy addresses by /64. Store only a keyed digest, never a raw address.
  select encode(sha256(convert_to(secret::text||':'||coalesce(
      case when family(p_ip)=6 then network(set_masklen(p_ip,64))::text else host(p_ip) end,'unknown'),'UTF8')),'hex')
    into v_ip_bucket from private.direct_booking_ip_key;
  delete from private.direct_booking_limits where window_start < v_window-interval '20 minutes';
  insert into private.direct_booking_limits as l values(v_property,p_action,v_window,'property',1)
    on conflict (property_id,action,window_start,bucket) do update set hits=least(l.hits+1,v_property_cap+1) returning hits into v_hits;
  if v_hits>v_property_cap then return false; end if;
  insert into private.direct_booking_limits as l values(v_property,p_action,v_window,v_ip_bucket,1)
    on conflict (property_id,action,window_start,bucket) do update set hits=least(l.hits+1,v_ip_cap+1) returning hits into v_hits;
  return v_hits<=v_ip_cap;
end;
$$;

create function private.direct_booking_search(
  p_slug text, p_arrival date, p_departure date, p_adults integer, p_children integer, p_rooms integer
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_property public.properties;
  v_settings private.direct_booking_settings;
  v_today date;
  v_options jsonb;
  v_id uuid;
begin
  v_property:=private.direct_booking_property(p_slug);
  if v_property.id is null then return null; end if;
  select * into v_settings from private.direct_booking_settings where property_id=v_property.id;
  v_today:=(now() at time zone v_property.timezone)::date;
  if p_arrival is null or p_departure is null or p_arrival < v_today or p_arrival > v_today+730
    or p_departure-p_arrival not between 1 and v_settings.max_nights
    or p_adults is null or p_adults not between 1 and 12 or p_children is null or p_children not between 0 and 12
    or p_rooms is null or p_rooms not between 1 and v_settings.max_rooms then
    raise exception using errcode='PT422', message='invalid_stay';
  end if;
  if not exists (select 1 from public.rate_plans where id=v_settings.rate_plan_id and
      property_id=v_property.id and active and currency='CRC') then
    return jsonb_build_object('options','[]'::jsonb);
  end if;
  with candidates as materialized (
    select t.id, t.code, t.name, v_settings.rooms->t.id::text as info,
      private.quote_stay_item(v_property.id,v_settings.rate_plan_id,t.id,p_arrival,p_departure,p_adults,p_children) as quote
    from public.room_types t
    where t.property_id=v_property.id and t.active and v_settings.rooms->t.id::text->'sell'='true'::jsonb
      and not exists (
        select 1 from generate_series(0,p_departure-p_arrival-1) days(offset_days)
        where p_rooms >
          (select count(*) from public.rooms r where r.property_id=v_property.id and r.room_type_id=t.id and r.active)
          - (select count(distinct b.room_id) from public.inventory_blocks b
            join public.rooms r on r.id=b.room_id and r.active and r.room_type_id=t.id
            where b.property_id=v_property.id and b.released_at is null and b.nights @> (p_arrival+days.offset_days))
          - (select count(*) from public.stay_items i join public.reservations r on r.id=i.reservation_id
            where i.property_id=v_property.id and i.room_type_id=t.id and i.removed_at is null and i.nights @> (p_arrival+days.offset_days)
              and r.status in ('pending','confirmed','in_house','checked_out')
              and not (r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()))
      )
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'info',info,'quote',quote) order by code),'[]'::jsonb)
    into v_options from candidates where quote->>'outcome'='quoted'
      and (quote->>'total_minor')::numeric <= 9223372036854775807;
  if v_options<>'[]'::jsonb then
    delete from private.direct_booking_offers where created_at<now()-interval '30 minutes';
    insert into private.direct_booking_offers(property_id,settings_revision,arrival,departure,adults,children,room_count,options)
      values(v_property.id,v_settings.revision,p_arrival,p_departure,p_adults,p_children,p_rooms,v_options) returning id into v_id;
  end if;
  return jsonb_build_object('id',v_id,'options',v_options);
end;
$$;

create function private.direct_booking_offer(p_slug text, p_id uuid, p_type uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('arrival',o.arrival,'departure',o.departure,'rooms',o.room_count,
    'adults',o.adults,'children',o.children,'option',candidate.value)
  from private.direct_booking_property(p_slug) p
  join private.direct_booking_settings s on s.property_id=p.id
  join private.direct_booking_offers o on o.property_id=p.id and o.settings_revision=s.revision,
    jsonb_array_elements(o.options) candidate
  where o.id=p_id and o.created_at>=now()-interval '30 minutes' and candidate.value->>'id'=p_type::text;
$$;

-- Use the existing outbound e-mail job contract, delivery state, and linked inbox thread.
alter table public.messages add column automated_kind text
  check (automated_kind is null or automated_kind='direct_booking_confirmation');
alter table public.messages drop constraint messages_check;
alter table public.messages add constraint messages_direction_actor_check check (
  (direction='inbound' and delivery_state='received' and sent_by is null and automated_kind is null)
  or (direction='outbound' and delivery_state<>'received' and (
    (sent_by is not null and automated_kind is null)
    or (sent_by is null and automated_kind='direct_booking_confirmation' and channel='email'
      and source_event_key like 'outbox:direct-booking:%')
  ) is true));

create function private.direct_booking_queue_email(
  p_reservation public.reservations, p_property_name text, p_recipient text,
  p_language text, p_account_ref text, p_mode text
) returns boolean language plpgsql volatile security definer set search_path='' as $$
declare
  v_account public.channel_accounts;
  v_message uuid:=gen_random_uuid();
  v_thread uuid;
  v_header text;
  v_subject text;
  v_body text;
  v_normalized jsonb;
  v_job jsonb;
begin
  if p_account_ref is null or p_mode is null or p_mode not in ('local','sandbox','live') then return false; end if;
  select * into v_account from public.channel_accounts where property_id=p_reservation.property_id
    and provider='email' and channel='email' and account_ref=p_account_ref
    and enabled and address is not null for share;
  if not found then return false; end if;
  v_header:='<'||v_message::text||'@'||split_part(v_account.address,'@',2)||'>';
  if p_language='en' then
    v_subject:='Booking '||p_reservation.code;
    v_body:=case when p_reservation.status='pending' then 'We received your request. Reception will confirm your stay.'
      else 'Your reservation is confirmed.' end || E'\nBooking code: '||p_reservation.code;
  else
    v_subject:='Reserva '||p_reservation.code;
    v_body:=case when p_reservation.status='pending' then 'Recibimos su solicitud. Recepción confirmará su estadía.'
      else 'Su reserva está confirmada.' end || E'\nCódigo de reserva: '||p_reservation.code;
  end if;
  insert into public.message_threads(property_id,channel,guest_id,reservation_id,external_conversation_id,subject,last_message_at)
    values(p_reservation.property_id,'email',p_reservation.primary_guest_id,p_reservation.id,v_header,v_subject,now())
    returning id into v_thread;
  v_normalized:=jsonb_build_object(
    'message_id',v_message,'thread_id',v_thread,'mode',p_mode,
    'from',jsonb_build_object('address',v_account.address,'name',p_property_name),
    'to',p_recipient,'subject',v_subject,'text',v_body,'message_id_header',v_header,
    'in_reply_to',null,'references','[]'::jsonb);
  v_job:=private.channel_enqueue(jsonb_build_object(
    'property_id',p_reservation.property_id,'direction','outbound','provider','email',
    'account_ref',p_account_ref,'kind','message.send',
    'dedupe_key','outbox:v1:email:'||p_account_ref||':direct-booking:'||p_reservation.id,
    'payload_version',1,'payload_hash',encode(sha256(convert_to(v_normalized::text,'UTF8')),'hex'),
    'normalized',v_normalized,'correlation_id',v_message,'causation_id',p_reservation.id,
    'retry_safety','reconcile_first','max_attempts',8));
  if v_job->>'status' is distinct from 'inserted' then
    raise exception using errcode='PT409', message='web_email_queue_conflict';
  end if;
  insert into public.messages(id,property_id,thread_id,channel,direction,body,sender_display,sender_address,
    external_message_id,source_event_key,source_event_hash,delivery_state,channel_job_id,automated_kind)
    values(v_message,p_reservation.property_id,v_thread,'email','outbound',v_body,p_property_name,v_account.address,
      v_header,'outbox:direct-booking:'||p_reservation.id,md5(v_normalized::text),'queued',
      (v_job->>'job_id')::uuid,'direct_booking_confirmation');
  return true;
end;
$$;

create function private.direct_booking_submit(
  p_slug text, p_form uuid, p_type uuid, p_guest jsonb, p_language text,
  p_account_ref text, p_email_mode text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_property public.properties;
  v_settings private.direct_booking_settings;
  v_offer private.direct_booking_offers;
  v_consent private.direct_booking_consents;
  v_reservation public.reservations;
  v_quote jsonb;
  v_item jsonb;
  v_items jsonb;
  v_result jsonb;
  v_request_hash bytea:=sha256(convert_to(jsonb_build_array(p_type,p_guest,p_language)::text,'UTF8'));
  v_email text:=lower(btrim(p_guest->>'email'));
  v_privacy text;
  v_marketing_notice text;
  v_queued boolean:=false;
begin
  v_property:=private.direct_booking_property(p_slug);
  if v_property.id is null then return null; end if;
  perform private.lock_inventory(v_property.id);
  v_property:=private.direct_booking_property(p_slug);
  if v_property.id is null then return null; end if;

  select * into v_consent from private.direct_booking_consents where property_id=v_property.id and form_id=p_form;
  if found then
    if v_request_hash is distinct from v_consent.request_hash then
      raise exception using errcode='PT409', message='idempotency_key_reused';
    end if;
    return jsonb_build_object('receipt',v_consent.receipt,'replayed',true);
  end if;

  select * into v_settings from private.direct_booking_settings where property_id=v_property.id;
  select * into v_offer from private.direct_booking_offers where id=p_form and property_id=v_property.id;
  if not found or v_offer.created_at < clock_timestamp()-interval '30 minutes'
    or v_offer.settings_revision<>v_settings.revision or v_offer.arrival<(now() at time zone v_property.timezone)::date then
    raise exception using errcode='PT409', message='offer_expired';
  end if;
  if v_offer.created_at > clock_timestamp()-interval '3 seconds' then
    raise exception using errcode='PT422', message='fill_time';
  end if;
  select value->'quote' into v_quote from jsonb_array_elements(v_offer.options) where value->>'id'=p_type::text;
  if v_quote is null or not exists(select 1 from public.room_types where id=p_type and property_id=v_property.id and active) then
    raise exception using errcode='PT409', message='offer_expired';
  end if;
  if p_language is null or p_language not in ('es','en') or jsonb_typeof(p_guest) is distinct from 'object'
    or p_guest->'privacy' is distinct from 'true'::jsonb or jsonb_typeof(p_guest->'marketing') is distinct from 'boolean'
    or coalesce(length(btrim(p_guest->>'name')),0) not between 1 and 200
    or coalesce(length(v_email),0) not between 3 and 254 or v_email !~ '^[^@[:space:]<>",;]+@[^@[:space:]<>",;]+\.[^@[:space:]<>",;]+$'
    or coalesce(p_guest->>'phone','') !~ '^[+0-9][0-9 ()+.-]{5,39}$'
    or length(regexp_replace(p_guest->>'phone','[^0-9]','','g'))<6
    or coalesce(length(btrim(p_guest->>'country')),0) not between 2 and 80
    or coalesce(length(p_guest->>'notes'),0)>2000 then
    raise exception using errcode='PT422', message='invalid_guest';
  end if;
  v_privacy:=v_settings.policies->p_language->>'privacy';
  v_marketing_notice:=case when p_language='en' then 'I would like to receive hotel news and offers.'
    else 'Quiero recibir noticias y ofertas del hotel.' end;
  v_item:=jsonb_build_object('room_type_id',p_type,'arrival',v_offer.arrival,'departure',v_offer.departure,
    'adults',v_offer.adults,'children',v_offer.children,'rate_plan_id',v_quote->>'rate_plan_id',
    'accepted_total_minor',v_quote->>'total_minor','accepted_rate_plan_revision',v_quote->'rate_plan_revision',
    'accepted_price_acknowledged',true,'web_quote',v_quote);
  select jsonb_agg(v_item) into v_items from generate_series(1,v_offer.room_count);
  v_result:=private.create_booking(v_property.id,'direct-web:'||p_form,
    jsonb_build_object('full_name',p_guest->>'name','email',v_email,'phone',p_guest->>'phone'),v_items,
    'direct_web',concat_ws(E'\n\n','País: '||btrim(p_guest->>'country'),nullif(btrim(p_guest->>'notes'),'')),null,v_settings.booking_status);
  select * into strict v_reservation from public.reservations where id=(v_result->>'reservation_id')::uuid;

  -- An unavailable or broken delivery path leaves a valid reservation for reception.
  begin
    v_queued:=private.direct_booking_queue_email(v_reservation,v_property.name,v_email,p_language,p_account_ref,p_email_mode);
  exception when others then
    insert into public.audit_events(property_id,action,record_type,record_id,details)
      values(v_property.id,'reservation.web_email_queue_failed','reservation',v_reservation.id,
        jsonb_build_object('sqlstate',sqlstate));
  end;
  insert into private.direct_booking_consents(property_id,reservation_id,form_id,request_hash,country,language,
    privacy_notice,marketing_opt_in,marketing_notice,email_queued)
    values(v_property.id,v_reservation.id,p_form,v_request_hash,btrim(p_guest->>'country'),p_language,v_privacy,
      (p_guest->>'marketing')::boolean,v_marketing_notice,v_queued)
    returning * into v_consent;
  delete from private.direct_booking_offers where id=p_form;
  return jsonb_build_object('receipt',v_consent.receipt,'replayed',false);
end;
$$;

create function private.direct_booking_receipt(p_slug text, p_receipt uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('code',r.code,'status',r.status)
  from private.direct_booking_property(p_slug) p
  join private.direct_booking_consents c on c.property_id=p.id
  join public.reservations r on r.id=c.reservation_id and r.property_id=p.id
  where c.receipt=p_receipt and c.collected_at>=now()-interval '24 hours';
$$;

-- Reception may confirm a web request. Its pending inventory was committed on creation.
create function public.confirm_direct_booking(p_property_id uuid,p_reservation_id uuid,p_revision integer) returns void
language plpgsql volatile security definer set search_path='' as $$
declare v_reservation public.reservations;
begin
  perform private.authorize_inventory(p_property_id);
  select * into v_reservation from public.reservations
    where id=p_reservation_id and property_id=p_property_id and source='direct_web' for update;
  if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
  if v_reservation.status='confirmed' then return; end if;
  if v_reservation.revision is distinct from p_revision or v_reservation.status<>'pending' then
    raise exception using errcode='PT409',message='stale_revision';
  end if;
  update public.reservations set status='confirmed',revision=revision+1,updated_at=now() where id=p_reservation_id;
  insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
    values(p_property_id,auth.uid(),'reservation.web_confirmed','reservation',p_reservation_id,
      jsonb_build_object('from','pending','to','confirmed','revision',p_revision+1));
end;
$$;

create function public.list_recent_direct_bookings(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_day date; v_timezone text;
begin
  if not private.has_permission(p_property_id,'reservations.view') then
    raise exception using errcode='PT403',message='permission_denied';
  end if;
  select timezone into v_timezone from public.properties where id=p_property_id;
  v_day:=(now() at time zone v_timezone)::date;
  return coalesce((select jsonb_agg(to_jsonb(a) order by a.pending desc,a.code desc) from (
    select r.id,r.code,r.status='pending' as pending,c.email_queued
      from private.direct_booking_consents c
      join public.reservations r on r.id=c.reservation_id and r.property_id=c.property_id
      where c.property_id=p_property_id
        and r.status in ('pending','confirmed','in_house','checked_out')
        and (c.collected_at>=v_day::timestamp at time zone v_timezone or r.status='pending')
      order by (r.status='pending') desc,c.collected_at desc limit 20
  ) a),'[]'::jsonb);
end;
$$;

revoke all on function private.direct_booking_owner(uuid), private.direct_booking_property(text),
  private.direct_booking_page(text), private.direct_booking_limit(text,text,inet),
  private.direct_booking_search(text,date,date,integer,integer,integer), private.direct_booking_offer(text,uuid,uuid),
  private.direct_booking_queue_email(public.reservations,text,text,text,text,text),
  private.direct_booking_submit(text,uuid,uuid,jsonb,text,text,text), private.direct_booking_receipt(text,uuid)
  from public, anon, authenticated, posada_runtime;
grant execute on function private.direct_booking_page(text), private.direct_booking_limit(text,text,inet),
  private.direct_booking_search(text,date,date,integer,integer,integer), private.direct_booking_offer(text,uuid,uuid),
  private.direct_booking_submit(text,uuid,uuid,jsonb,text,text,text), private.direct_booking_receipt(text,uuid)
  to posada_runtime;
revoke all on function public.read_direct_booking_settings(uuid),
  public.save_direct_booking_settings(uuid,integer,boolean,text,uuid,integer,integer,jsonb,jsonb,boolean),
  public.confirm_direct_booking(uuid,uuid,integer), public.list_recent_direct_bookings(uuid)
  from public, anon, authenticated, posada_runtime;
grant execute on function public.read_direct_booking_settings(uuid),
  public.save_direct_booking_settings(uuid,integer,boolean,text,uuid,integer,integer,jsonb,jsonb,boolean),
  public.confirm_direct_booking(uuid,uuid,integer), public.list_recent_direct_bookings(uuid)
  to authenticated;
