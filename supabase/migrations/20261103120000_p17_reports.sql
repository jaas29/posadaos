-- P17 owner reports: one read-only, owner-scoped fact reader. Every metric is computed
-- from these facts by the reporting module (src/modules/reporting, definitions in
-- docs/REPORTS.md); this function only selects recorded facts, never derives money.
--
-- Contract:
--  * Permission: reports.owner (owner by default; reception only with an explicit grant).
--  * p_from/p_to are property-local nights with [p_from, p_to) semantics, at most 366.
--  * p_on is the property-local operational date (arrivals/departures/in-house/readiness).
--  * Local dates of UTC instants use the property's IANA time zone.
--  * Amounts are int64 ledger values serialized as JSON strings; sums are not computed here.
--  * Pure: stable, no locks, no writes, no hold expiry, no audit rows (assistant-safe).

create function public.read_report_facts(p_property_id uuid, p_from date, p_to date, p_on date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text; v_name text; v_today date; v_lo date; v_hi date;
begin
  if not private.has_permission(p_property_id, 'reports.owner') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_from is null or p_to is null or p_on is null or p_to <= p_from or p_to - p_from > 366 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'report_range_invalid'; end if;
  select timezone, name into v_tz, v_name from public.properties where id = p_property_id;
  if not found then raise exception using errcode = 'PT404', message = 'property_not_found'; end if;
  v_today := (statement_timestamp() at time zone v_tz)::date;
  -- Stay window: every stay with a night in [from,to), or arriving/departing/in-house on p_on.
  v_lo := least(p_from, p_on);
  v_hi := greatest(p_to, p_on + 1);

  return (
    with scoped as (
      select distinct s.reservation_id
      from public.stay_items s
      where s.property_id = p_property_id and s.removed_at is null
        and s.arrival < v_hi and s.departure >= v_lo
    )
    select jsonb_build_object(
      'property', jsonb_build_object('id', p_property_id, 'name', v_name, 'timezone', v_tz, 'today', v_today),
      'from', p_from, 'to', p_to, 'on', p_on,
      'currencies', coalesce((select jsonb_agg(jsonb_build_object('currency', c.currency,
          'minor_unit_scale', c.minor_unit_scale) order by c.currency)
        from public.finance_currencies c where c.property_id = p_property_id), '[]'::jsonb),
      'room_types', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name)
          order by t.sort_order, t.code)
        from public.room_types t where t.property_id = p_property_id), '[]'::jsonb),
      'rooms', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name,
          'room_type_id', x.room_type_id, 'active', x.active) order by x.sort_order, x.code)
        from public.rooms x where x.property_id = p_property_id), '[]'::jsonb),
      'blocks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'room_id', b.room_id,
          'arrival', b.arrival, 'departure', b.departure,
          'released_on', case when b.released_at is null then null else (b.released_at at time zone v_tz)::date end)
          order by b.arrival, b.id)
        from public.inventory_blocks b
        where b.property_id = p_property_id and b.arrival < v_hi and b.departure > v_lo), '[]'::jsonb),
      'reservations', coalesce((select jsonb_agg(jsonb_build_object(
          'id', r.id, 'code', r.code, 'status', r.status, 'source', r.source, 'currency', r.currency,
          'created_on', (r.created_at at time zone v_tz)::date,
          'hold_expired', r.status = 'pending' and r.hold_expires_at is not null
            and r.hold_expires_at <= statement_timestamp(),
          'cancellation', (select jsonb_build_object('on', (a.occurred_at at time zone v_tz)::date,
              'kind', case when a.action = 'reservation.hold_expired' then 'hold_expired' else 'cancel' end)
            from public.audit_events a
            where a.property_id = p_property_id and a.record_type = 'reservation' and a.record_id = r.id
              and a.action in ('reservation.cancel', 'reservation.hold_expired')
            order by a.occurred_at, a.id limit 1)
        ) order by r.code)
        from public.reservations r join scoped on scoped.reservation_id = r.id), '[]'::jsonb),
      'stay_items', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'reservation_id', s.reservation_id,
          'room_type_id', s.room_type_id, 'arrival', s.arrival, 'departure', s.departure) order by s.arrival, s.id)
        from public.stay_items s join scoped on scoped.reservation_id = s.reservation_id
        where s.removed_at is null), '[]'::jsonb),
      'assignments', coalesce((select jsonb_agg(jsonb_build_object('stay_item_id', a.stay_item_id,
          'room_id', a.room_id, 'arrival', lower(a.nights), 'departure', upper(a.nights)) order by lower(a.nights), a.id)
        from public.room_assignments a join public.stay_items s on s.id = a.stay_item_id
          join scoped on scoped.reservation_id = s.reservation_id
        where a.released_at is null and s.removed_at is null), '[]'::jsonb),
      -- Latest accepted snapshot per stay item; nightly room_minor only (no derived totals).
      'prices', coalesce((select jsonb_agg(jsonb_build_object('stay_item_id', p.stay_item_id, 'currency', p.currency,
          'nightly', coalesce((select jsonb_agg(jsonb_build_object('date', l->>'date', 'room_minor', l->>'room_minor')
            order by l->>'date') from jsonb_array_elements(p.snapshot->'nightly') l), '[]'::jsonb)) order by p.stay_item_id)
        from (select distinct on (sp.stay_item_id) sp.*
              from public.stay_price_snapshots sp join public.stay_items s on s.id = sp.stay_item_id
                join scoped on scoped.reservation_id = s.reservation_id
              where sp.property_id = p_property_id and s.removed_at is null
              order by sp.stay_item_id, sp.reservation_revision desc) p), '[]'::jsonb),
      -- Ledger entries by property-local transaction date in [from,to).
      'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'folio_id', e.folio_id,
          'reservation_id', f.reservation_id, 'reservation_status', r.status, 'kind', e.kind,
          'amount_minor', e.amount_minor::text, 'currency', e.currency,
          'occurred_on', (e.occurred_at at time zone v_tz)::date,
          'reversed_kind', (select t.kind from public.financial_entries t where t.id = e.reverses_entry_id))
          order by e.occurred_at, e.id)
        from public.financial_entries e join public.folios f on f.id = e.folio_id
          join public.reservations r on r.id = f.reservation_id
        where e.property_id = p_property_id
          and (e.occurred_at at time zone v_tz)::date >= p_from
          and (e.occurred_at at time zone v_tz)::date < p_to), '[]'::jsonb),
      -- Current balances via the canonical P07 summary (missing/unreconciled = unknown).
      'balances', coalesce((select jsonb_agg(private.finance_summary(p_property_id, scoped.reservation_id)
          order by scoped.reservation_id) from scoped), '[]'::jsonb),
      'readiness', coalesce((select jsonb_agg(jsonb_build_object('room_id', x.id,
          'readiness', private.room_readiness(p_property_id, x.id, p_on)) order by x.sort_order, x.code)
        from public.rooms x where x.property_id = p_property_id and x.active), '[]'::jsonb),
      'open_tasks', coalesce((select jsonb_agg(jsonb_build_object('kind', t.kind, 'status', t.status,
          'due_date', t.due_date, 'room_id', t.room_id) order by t.due_date nulls last, t.id)
        from public.operations_tasks t
        where t.property_id = p_property_id and t.status in ('open', 'in_progress')), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.read_report_facts(uuid, date, date, date) from public, anon;
grant execute on function public.read_report_facts(uuid, date, date, date) to authenticated;
