-- One online invocation at a time across serverless instances. Job leases remain the
-- authority for delivery and recovery, even if a separate process worker is also active.
create table private.online_worker (
  id boolean primary key default true check (id),
  token uuid,
  lease_expires_at timestamptz,
  last_success_at timestamptz,
  last_tick_at bigint,
  check ((token is null) = (lease_expires_at is null))
);
insert into private.online_worker default values;
revoke all on private.online_worker from public, anon, authenticated, posada_runtime;
grant select, update (token, lease_expires_at, last_success_at, last_tick_at) on private.online_worker to posada_runtime;

create function public.online_worker_status(p_property_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_backlog bigint;
  v_attention bigint;
begin
  if not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = '42501', message = 'No tiene permiso para consultar el trabajador.';
  end if;
  select count(*) filter (where state in ('pending', 'leased')),
         count(*) filter (where state in ('parked', 'exhausted', 'needs_reconciliation', 'failed'))
    into v_backlog, v_attention
    from public.channel_jobs
    where property_id = p_property_id and state in
      ('pending', 'leased', 'parked', 'exhausted', 'needs_reconciliation', 'failed');
  return (select jsonb_build_object(
    'last_success_at', last_success_at,
    'stale', last_success_at < now() - interval '15 minutes',
    'backlog', v_backlog,
    'attention', v_attention
  ) from private.online_worker where id);
end;
$$;
revoke all on function public.online_worker_status(uuid) from public, anon, authenticated;
grant execute on function public.online_worker_status(uuid) to authenticated;
