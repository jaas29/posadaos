-- Latest means provider event time, falling back to recorded time. Delayed provider
-- history must not reopen a conversation already answered after that event.
-- Equal event times use recorded time, then UUID, for a total deterministic order.
create index messages_latest_for_inbox on public.messages
  (property_id, thread_id, (coalesce(provider_occurred_at, recorded_at)) desc,
   recorded_at desc, id desc) include (direction);

-- One JSON envelope keeps the exact count and page on the same statement snapshot,
-- including empty/out-of-range pages, without PostgREST's max_rows history truncation.
create function public.read_unanswered_threads(
  p_property_id uuid, p_limit integer default 50, p_offset integer default 0,
  p_channel text default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if not private.has_permission(p_property_id, 'messages.view') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if p_limit is null or p_limit not between 1 and 100
    or p_offset is null or p_offset < 0
    or (p_channel is not null and p_channel not in ('email','whatsapp','booking','expedia')) then
    raise exception using errcode = 'PT422', message = 'validation_failed';
  end if;
  with pending as materialized (
    select t.*, latest.event_at, latest.recorded_at as latest_recorded_at,
      latest.id as latest_id
    from public.message_threads t
    cross join lateral (
      select m.id, m.direction, coalesce(m.provider_occurred_at, m.recorded_at) as event_at,
        m.recorded_at
      from public.messages m
      where m.property_id = p_property_id and m.thread_id = t.id
      order by coalesce(m.provider_occurred_at, m.recorded_at) desc, m.recorded_at desc, m.id desc
      limit 1
    ) latest
    where t.property_id = p_property_id
      and (p_channel is null or t.channel = p_channel)
      and latest.direction = 'inbound'
  ), page as (
    select p.*, exists (
      select 1 from public.message_drafts d where d.property_id = p_property_id
        and d.thread_id = p.id and d.status = 'active'
    ) as has_draft
    from pending p
    order by p.event_at desc, p.latest_recorded_at desc, p.latest_id desc, p.id desc
    limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from pending),
    'threads', coalesce((select jsonb_agg(
      (to_jsonb(page) - 'event_at' - 'latest_recorded_at' - 'latest_id' - 'last_message_at')
        || jsonb_build_object('last_message_at', page.event_at)
      order by event_at desc, latest_recorded_at desc, latest_id desc, id desc)
      from page), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.read_unanswered_threads(uuid, integer, integer, text) from public, anon;
grant execute on function public.read_unanswered_threads(uuid, integer, integer, text) to authenticated;
