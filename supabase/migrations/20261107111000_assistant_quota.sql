-- A16/A17: durable admission BEFORE inference. Rolling 24 hours by the DB clock.
-- Every admitted attempt counts, including timeout, provider failure, crash or failed
-- audit completion. No automatic refunds; a retry must reserve another slot.
create table public.assistant_quota_reservations (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  actor_id uuid not null references auth.users(id),
  kind text not null check (kind in ('reply_draft','stay_summary','staff_answer')),
  subject_id uuid,
  provider text not null,
  model text not null,
  reserved_at timestamptz not null default clock_timestamp(),
  audit_id uuid unique references public.assistant_suggestions(id)
);
create index assistant_quota_property_time on public.assistant_quota_reservations(property_id, reserved_at);
alter table public.assistant_quota_reservations enable row level security;
revoke all on public.assistant_quota_reservations from public, anon, authenticated;
grant select on public.assistant_quota_reservations to authenticated;
create policy assistant_quota_read on public.assistant_quota_reservations for select to authenticated
  using ((select private.is_member(property_id)));

create function public.reserve_assistant_quota(
  p_property_id uuid, p_kind text, p_provider text, p_model text, p_subject_id uuid default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_limit integer; v_count bigint; v_id uuid; v_since timestamptz; v_permission text;
begin
  if auth.uid() is null then raise exception using errcode='PT401', message='not_authenticated'; end if;
  v_permission := case p_kind when 'reply_draft' then 'messages.send'
    when 'stay_summary' then 'reservations.view' when 'staff_answer' then 'reservations.view' end;
  if v_permission is null then raise exception using errcode='PT422', message='kind_invalid'; end if;
  if not private.has_permission(p_property_id, v_permission) or
    (p_kind = 'reply_draft' and not private.has_permission(p_property_id, 'messages.view')) then
    raise exception using errcode='PT403', message='permission_denied';
  end if;
  -- Stable per-property serialization, including properties with no settings row.
  perform 1 from public.properties where id=p_property_id for update;
  if not private.has_permission(p_property_id, v_permission) then
    raise exception using errcode='PT403', message='permission_denied';
  end if;
  select daily_request_limit into v_limit from public.assistant_settings where property_id=p_property_id;
  v_limit := coalesce(v_limit, 200);
  v_since := clock_timestamp() - interval '24 hours';
  select (select count(*) from public.assistant_quota_reservations where property_id=p_property_id and reserved_at > v_since)
    + (select count(*) from public.assistant_suggestions s where s.property_id=p_property_id
      and s.created_at > v_since and s.outcome <> 'limit_reached'
      and not exists(select 1 from public.assistant_quota_reservations r where r.audit_id=s.id)) into v_count;
  if v_count >= v_limit then return null; end if;
  insert into public.assistant_quota_reservations(property_id,actor_id,kind,subject_id,provider,model)
    values(p_property_id,auth.uid(),p_kind,p_subject_id,p_provider,p_model) returning id into v_id;
  return v_id;
end $$;

create function public.complete_assistant_quota(
  p_reservation_id uuid, p_property_id uuid, p_kind text, p_outcome text, p_provider text, p_model text,
  p_usage jsonb, p_reference_ids jsonb, p_flags jsonb, p_subject_id uuid default null,
  p_suggestion_sha256 text default null, p_suggestion_length integer default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.assistant_quota_reservations; v_id uuid;
begin
  select * into v_row from public.assistant_quota_reservations where id=p_reservation_id for update;
  if not found or v_row.actor_id is distinct from auth.uid() or v_row.property_id <> p_property_id
    or v_row.kind <> p_kind or v_row.provider <> p_provider or v_row.model <> p_model
    or v_row.subject_id is distinct from p_subject_id then
    raise exception using errcode='PT403', message='permission_denied';
  end if;
  -- Recheck current permissions even for an idempotent retry.
  if not private.has_permission(p_property_id, case p_kind when 'reply_draft' then 'messages.send' else 'reservations.view' end) then
    raise exception using errcode='PT403', message='permission_denied';
  end if;
  if v_row.audit_id is not null then return v_row.audit_id; end if;
  v_id := public.record_assistant_suggestion(p_property_id,p_kind,p_outcome,p_provider,p_model,
    p_usage,p_reference_ids,p_flags,p_subject_id,p_suggestion_sha256,p_suggestion_length);
  update public.assistant_quota_reservations set audit_id=v_id where id=p_reservation_id;
  return v_id;
end $$;
revoke all on function public.reserve_assistant_quota(uuid,text,text,text,uuid) from public,anon;
revoke all on function public.complete_assistant_quota(uuid,uuid,text,text,text,text,jsonb,jsonb,jsonb,uuid,text,integer) from public,anon;
grant execute on function public.reserve_assistant_quota(uuid,text,text,text,uuid) to authenticated;
grant execute on function public.complete_assistant_quota(uuid,uuid,text,text,text,text,jsonb,jsonb,jsonb,uuid,text,integer) to authenticated;
