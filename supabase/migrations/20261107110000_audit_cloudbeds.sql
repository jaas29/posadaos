-- Per-property selling authority. Credentials and historical mirror rows never choose a mode.
create table public.inventory_sources (
  property_id uuid primary key references public.properties(id),
  mode text not null check(mode in ('posadaos','cloudbeds')),
  revision integer not null default 1
);
alter table public.inventory_sources enable row level security;
create policy inventory_sources_read on public.inventory_sources for select to authenticated
 using(private.has_permission(property_id,'reservations.view'));
revoke all on public.inventory_sources from public, anon, authenticated;
grant select on public.inventory_sources to authenticated;

create function public.set_inventory_source(p_property_id uuid, p_mode text,
 p_expected_revision integer, p_reason text, p_reconciled boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_mode text; v_revision integer;
begin
 perform private.cloudbeds_authorize(p_property_id);
 if not exists(select 1 from public.memberships where property_id=p_property_id and user_id=auth.uid() and active and role='owner') then
   raise exception using errcode='PT403',message='permission_denied'; end if;
 perform private.lock_inventory(p_property_id);
 select mode,revision into v_mode,v_revision from public.inventory_sources where property_id=p_property_id;
 v_mode:=coalesce(v_mode,'posadaos'); v_revision:=coalesce(v_revision,0);
 if p_expected_revision is distinct from v_revision then
   raise exception using errcode='PT409',message='stale_revision'; end if;
 if p_mode is null or p_mode not in ('posadaos','cloudbeds') or length(btrim(p_reason)) not between 3 and 500
    or p_reason is null or p_reconciled is distinct from true then
   raise exception using errcode='PT422',message='validation_failed',detail='source_reconciliation_required'; end if;
 if exists(select 1 from public.cloudbeds_sync_leases where property_id=p_property_id and expires_at>clock_timestamp()) then
   raise exception using errcode='PT409',message='sync_in_progress'; end if;
 insert into public.inventory_sources(property_id,mode,revision) values(p_property_id,p_mode,v_revision+1)
 on conflict(property_id) do update set mode=excluded.mode,revision=excluded.revision;
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),'inventory.source_changed','property',p_property_id,
 jsonb_build_object('previous',v_mode,'mode',p_mode,'reason',p_reason,'reconciled',true));
 return jsonb_build_object('mode',p_mode,'revision',v_revision+1);
end $$;

-- Same lock as reservation mutations: mode changes cannot race a local inventory commit.
create function private.guard_inventory_source() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_property uuid;
begin
 v_property:=case when TG_OP='DELETE' then OLD.property_id else NEW.property_id end;
 perform private.lock_inventory(v_property);
 if exists(select 1 from public.inventory_sources where property_id=v_property and mode='cloudbeds') then
   raise exception using errcode='PT422',message='validation_failed',detail='cloudbeds_authoritative'; end if;
 if TG_OP='DELETE' then return OLD; else return NEW; end if;
end $$;
create trigger source_reservation_insert before insert on public.reservations
 for each row execute function private.guard_inventory_source();
create trigger source_reservation_status before update of status on public.reservations
 for each row when (OLD.status is distinct from NEW.status) execute function private.guard_inventory_source();
create trigger source_stay before insert or update or delete on public.stay_items
 for each row execute function private.guard_inventory_source();
create trigger source_assignment before insert or update or delete on public.room_assignments
 for each row execute function private.guard_inventory_source();
create trigger source_room before insert or update of active, room_type_id or delete on public.rooms
 for each row execute function private.guard_inventory_source();
create trigger source_block before insert or update or delete on public.inventory_blocks
 for each row execute function private.guard_inventory_source();

-- A hard upper bound (50 x 20s requests + pacing) fits within this lease. An expired holder
-- cannot save; release requires its unguessable token. No network call precedes acquisition.
create table public.cloudbeds_sync_leases (
 property_id uuid primary key references public.properties(id),
 token uuid not null, expires_at timestamptz not null
);
alter table public.cloudbeds_sync_leases enable row level security;
revoke all on public.cloudbeds_sync_leases from public,anon,authenticated;
create function public.cloudbeds_claim_sync(p_property_id uuid,p_token uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 perform private.cloudbeds_authorize(p_property_id);
 perform private.lock_inventory(p_property_id);
 if not exists(select 1 from public.inventory_sources where property_id=p_property_id and mode='cloudbeds') then
   raise exception using errcode='PT422',message='cloudbeds_authoritative_required'; end if;
 insert into public.cloudbeds_sync_leases values(p_property_id,p_token,clock_timestamp()+interval '30 minutes')
 on conflict(property_id) do update set token=excluded.token,expires_at=excluded.expires_at
 where public.cloudbeds_sync_leases.expires_at<=clock_timestamp();
 return FOUND;
end $$;
create function public.cloudbeds_release_sync(p_property_id uuid,p_token uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform private.cloudbeds_authorize(p_property_id);
 delete from public.cloudbeds_sync_leases where property_id=p_property_id and token=p_token;
end $$;

-- Existing mirror amounts were unverified two-decimal guesses. Invalidate them explicitly.
alter table public.cloudbeds_reservations alter column balance_minor drop not null,
 alter column balance_minor drop default,
 add column balance_currency text check(balance_currency ~ '^[A-Z]{3}$'),
 add column balance_source text check(length(balance_source)<=100),
 add column source_currency text check(length(source_currency)<=20);
update public.cloudbeds_reservations set balance_minor=null;

-- Preserve the reservation-level balance on EVERY room row; consumers deduplicate by source ID.
-- This prevents a date-filtered/multi-room read losing the balance carrier room.
drop function public.cloudbeds_apply_sync(uuid,timestamptz,integer,jsonb);
create function public.cloudbeds_apply_sync(p_property_id uuid,p_cursor timestamptz,
 p_requests integer,p_rows jsonb,p_token uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_reservations integer;
begin
 perform private.cloudbeds_authorize(p_property_id);
 perform private.lock_inventory(p_property_id);
 if not exists(select 1 from public.cloudbeds_sync_leases where property_id=p_property_id
   and token=p_token and expires_at>clock_timestamp()) then
   raise exception using errcode='PT409',message='sync_lease_lost'; end if;
 if jsonb_typeof(p_rows)<>'array' or p_cursor is null or p_cursor>clock_timestamp()+interval '1 minute'
   or p_requests is null then raise exception using errcode='PT422',message='sync_invalid'; end if;
 -- Replace ALL rooms of changed reservations atomically, including removed rooms, never older data.
 delete from public.cloudbeds_reservations m where m.property_id=p_property_id
 and exists(select 1 from private.cloudbeds_rows(p_rows) i where i.cloudbeds_id=m.cloudbeds_id
   and i.date_modified>=m.date_modified);
 insert into public.cloudbeds_reservations(property_id,cloudbeds_id,sub_reservation_id,guest_name,
 status,arrival,departure,adults,children,room_type_name,room_name,room_canceled,source_name,
 balance_minor,balance_currency,balance_source,source_currency,date_modified)
 select p_property_id,i.cloudbeds_id,i.sub_reservation_id,i.guest_name,i.status,i.arrival,i.departure,
 i.adults,i.children,i.room_type_name,i.room_name,i.room_canceled,i.source_name,i.balance_minor,
 x->>'balance_currency',x->>'balance_source',x->>'source_currency',i.date_modified
 from jsonb_array_elements(p_rows) x cross join lateral private.cloudbeds_rows(jsonb_build_array(x)) i
 where not exists(select 1 from public.cloudbeds_reservations m
 where m.property_id=p_property_id and m.cloudbeds_id=i.cloudbeds_id);
 select count(distinct cloudbeds_id) into v_reservations from private.cloudbeds_rows(p_rows);
 insert into public.cloudbeds_sync_runs(property_id,status,requests,reservations,cursor_at)
 values(p_property_id,'ok',p_requests,v_reservations,p_cursor);
 return jsonb_build_object('reservations',v_reservations,'requests',p_requests);
end $$;
revoke all on function public.set_inventory_source(uuid,text,integer,text,boolean),
 public.cloudbeds_claim_sync(uuid,uuid),public.cloudbeds_release_sync(uuid,uuid),
 public.cloudbeds_apply_sync(uuid,timestamptz,integer,jsonb,uuid) from public,anon;
grant execute on function public.set_inventory_source(uuid,text,integer,text,boolean),
 public.cloudbeds_claim_sync(uuid,uuid),public.cloudbeds_release_sync(uuid,uuid),
 public.cloudbeds_apply_sync(uuid,timestamptz,integer,jsonb,uuid) to authenticated;
create function public.read_inventory_source(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_mode text; v_revision integer;
begin
 if not private.has_permission(p_property_id,'reservations.view') then
   raise exception using errcode='PT403',message='permission_denied'; end if;
 select mode,revision into v_mode,v_revision from public.inventory_sources where property_id=p_property_id;
 return jsonb_build_object('mode',coalesce(v_mode,'posadaos'),'revision',coalesce(v_revision,0));
end $$;
revoke all on function public.read_inventory_source(uuid) from public,anon;
grant execute on function public.read_inventory_source(uuid) to authenticated;
