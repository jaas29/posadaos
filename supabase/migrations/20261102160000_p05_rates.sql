-- Canonical P05 migration — dated rates, restrictions, quotes and accepted-price records.
-- C3 reservation acceptance validation is implemented in the following migration.
-- Worker rehearsal evidence is recorded in docs/reports/P05.md. This migration must be
-- applied only to the explicitly local demo databases during development.
--
-- Mirrors src/modules/rates (TypeScript engine + unit tests). Same rules:
--   * nights are property-local dates in [arrival, departure); departure date only
--     contributes its closed_to_departure flag;
--   * money = bigint minor units + explicit plan currency; never mixed;
--   * percentages in basis points, rounded half up per night per component;
--   * included components extracted (fixed first, then remainder*bp/(10000+Σbp));
--   * restriction precedence: blocking rule > missing configuration > quoted;
--   * charges_status='pending' or any missing night -> pending, never a zero price.
--
-- Lock order (consistent with P02): property inventory advisory lock FIRST
-- (private.lock_inventory), then rate_plans row. change_rates takes only the
-- rate_plans row lock (FOR UPDATE), so it can never wait on inventory while holding it.

-- ===========================================================================
-- A. Schema
-- ===========================================================================

create type public.rate_charge_kind as enum ('tax', 'fee');
create type public.rate_charge_calc as enum
  ('percent_of_room', 'fixed_per_night', 'fixed_per_person_night', 'fixed_per_stay');
create type public.stay_length_basis as enum ('arrival_night', 'every_night');

create table public.rate_plans (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  code text not null check (code ~ '^[A-Z0-9_-]{1,16}$'),
  name text not null check (length(btrim(name)) between 1 and 120),
  -- Explicit; never defaulted from properties.default_currency.
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  revision integer not null default 1 check (revision >= 1),
  charges_status text not null default 'pending' check (charges_status in ('configured', 'pending')),
  stay_length_basis public.stay_length_basis not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (property_id, code),
  unique (id, property_id)
);

create table public.rate_plan_charges (
  rate_plan_id uuid not null,
  property_id uuid not null,
  code text not null check (code ~ '^[a-z0-9_]{1,40}$'),
  label text not null check (length(btrim(label)) between 1 and 120),
  kind public.rate_charge_kind not null,
  calculation public.rate_charge_calc not null,
  basis_points integer check (basis_points between 0 and 10000),
  amount_minor bigint check (amount_minor >= 0),
  included boolean not null,
  sort_order integer not null default 0,
  primary key (rate_plan_id, code),
  foreign key (rate_plan_id, property_id) references public.rate_plans (id, property_id),
  check ((calculation = 'percent_of_room') = (basis_points is not null)),
  check ((calculation <> 'percent_of_room') = (amount_minor is not null)),
  check (not (calculation = 'fixed_per_stay' and included))
);

create table public.rate_nights (
  rate_plan_id uuid not null,
  property_id uuid not null,
  room_type_id uuid not null,
  night date not null,
  amount_minor bigint check (amount_minor >= 0),          -- null = no price set
  included_occupancy integer not null default 2 check (included_occupancy between 1 and 20),
  extra_adult_minor bigint not null default 0 check (extra_adult_minor >= 0),
  extra_child_minor bigint not null default 0 check (extra_child_minor >= 0),
  min_stay integer check (min_stay between 1 and 365),
  max_stay integer check (max_stay between 1 and 365),
  stop_sell boolean not null default false,
  closed_to_arrival boolean not null default false,
  closed_to_departure boolean not null default false,
  max_occupancy integer check (max_occupancy between 1 and 20),
  revision integer not null,
  primary key (rate_plan_id, room_type_id, night),
  foreign key (rate_plan_id, property_id) references public.rate_plans (id, property_id),
  foreign key (room_type_id, property_id) references public.room_types (id, property_id),
  check (min_stay is null or max_stay is null or min_stay <= max_stay)
);

-- Idempotency receipts + change evidence (who/why/what/revision) for both nightly
-- changes (kind='nights') and plan configuration (kind='plan'). Append-only.
create table public.rate_change_requests (
  property_id uuid not null references public.properties (id),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  kind text not null check (kind in ('nights', 'plan')),
  rate_plan_id uuid not null,
  request_hash text not null,
  revision integer not null,
  room_type_id uuid,
  nights daterange,
  weekdays integer[] not null default '{}',
  patch jsonb not null,
  changed_nights date[] not null default '{}',
  reason text not null check (length(btrim(reason)) between 3 and 500),
  actor_id uuid not null references auth.users (id),
  occurred_at timestamptz not null default now(),
  primary key (property_id, idempotency_key),
  foreign key (rate_plan_id, property_id) references public.rate_plans (id, property_id),
  check ((kind = 'nights') = (room_type_id is not null and nights is not null))
);
create index rate_change_requests_plan_time on public.rate_change_requests (rate_plan_id, occurred_at desc);

alter table public.rate_plans enable row level security;
alter table public.rate_plan_charges enable row level security;
alter table public.rate_nights enable row level security;
alter table public.rate_change_requests enable row level security;
revoke all on public.rate_plans, public.rate_plan_charges, public.rate_nights,
  public.rate_change_requests from public, anon, authenticated;
grant select on public.rate_plans, public.rate_plan_charges, public.rate_nights to authenticated;
grant select on public.rate_change_requests to authenticated;

create policy rate_plans_select on public.rate_plans for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy rate_plan_charges_select on public.rate_plan_charges for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy rate_nights_select on public.rate_nights for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy rate_change_requests_select on public.rate_change_requests for select to authenticated
  using ((select private.has_permission(property_id, 'rates.manage'))
      or (select private.has_permission(property_id, 'reports.owner')));

-- ===========================================================================
-- B. Owner change (rates.manage, reason, expected revision, idempotency, audit)
-- ===========================================================================
-- p_patch keys (all optional, at least one): amount_minor (text|null), included_occupancy,
-- extra_adult_minor (text), extra_child_minor (text), min_stay|null, max_stay|null,
-- stop_sell, closed_to_arrival, closed_to_departure, max_occupancy|null.
-- Errors follow P01/P02 codes: PT401, PT403, PT404 rate_plan_not_found,
-- PT409 stale_revision / idempotency_key_reused, PT422 validation_failed + detail.

create function public.change_rates(
  p_property_id uuid, p_rate_plan_id uuid, p_room_type_id uuid,
  p_from date, p_to date, p_weekdays integer[], p_expected_revision integer,
  p_idempotency_key text, p_reason text, p_patch jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_plan public.rate_plans%rowtype;
  v_type public.room_types%rowtype;
  v_hash text;
  v_prior public.rate_change_requests%rowtype;
  v_revision integer;
  v_changed date[];
  v_key text;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'rates.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 366 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'range_invalid'; end if;
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'patch_empty'; end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('amount_minor', 'included_occupancy', 'extra_adult_minor', 'extra_child_minor',
        'min_stay', 'max_stay', 'stop_sell', 'closed_to_arrival', 'closed_to_departure', 'max_occupancy') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'patch_unknown_field';
    end if;
  end loop;

  -- Serialize changes to one plan; stale check happens under the lock.
  select * into v_plan from public.rate_plans
   where id = p_rate_plan_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'rate_plan_not_found'; end if;
  select * into v_type from public.room_types
   where id = p_room_type_id and property_id = p_property_id and active;
  if not found then raise exception using errcode = 'PT404', message = 'room_type_not_found'; end if;

  v_hash := md5(jsonb_build_object('type', p_room_type_id, 'from', p_from, 'to', p_to,
    'weekdays', coalesce((select jsonb_agg(distinct w order by w) from unnest(p_weekdays) w), '[]'::jsonb),
    'expected', p_expected_revision, 'reason', btrim(p_reason), 'patch', p_patch)::text);
  select * into v_prior from public.rate_change_requests
   where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_prior.kind <> 'nights' or v_prior.rate_plan_id <> p_rate_plan_id or v_prior.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return jsonb_build_object('rate_plan_id', p_rate_plan_id, 'revision', v_prior.revision,
      'changed_nights', to_jsonb(v_prior.changed_nights), 'replayed', true);
  end if;

  if p_expected_revision is distinct from v_plan.revision then
    raise exception using errcode = 'PT409', message = 'stale_revision',
      detail = jsonb_build_object('current_revision', v_plan.revision)::text;
  end if;
  if (p_patch ? 'max_occupancy' and (p_patch->>'max_occupancy')::integer > v_type.max_occupancy)
     or (p_patch ? 'included_occupancy' and (p_patch->>'included_occupancy')::integer > v_type.max_occupancy) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_above_room_type';
  end if;

  v_revision := v_plan.revision + 1;

  with target as (
    select gs::date as night from generate_series(p_from, p_to - 1, interval '1 day') gs
    where coalesce(cardinality(p_weekdays), 0) = 0 or extract(dow from gs)::integer = any (p_weekdays)
  ), upserted as (
    insert into public.rate_nights as rn (rate_plan_id, property_id, room_type_id, night,
      amount_minor, included_occupancy, extra_adult_minor, extra_child_minor, min_stay, max_stay,
      stop_sell, closed_to_arrival, closed_to_departure, max_occupancy, revision)
    select p_rate_plan_id, p_property_id, p_room_type_id, t.night,
      (p_patch->>'amount_minor')::bigint,
      coalesce((p_patch->>'included_occupancy')::integer, least(2, v_type.max_occupancy)),
      coalesce((p_patch->>'extra_adult_minor')::bigint, 0),
      coalesce((p_patch->>'extra_child_minor')::bigint, 0),
      (p_patch->>'min_stay')::integer, (p_patch->>'max_stay')::integer,
      coalesce((p_patch->>'stop_sell')::boolean, false),
      coalesce((p_patch->>'closed_to_arrival')::boolean, false),
      coalesce((p_patch->>'closed_to_departure')::boolean, false),
      (p_patch->>'max_occupancy')::integer, v_revision
    from target t
    on conflict (rate_plan_id, room_type_id, night) do update set
      amount_minor = case when p_patch ? 'amount_minor' then excluded.amount_minor else rn.amount_minor end,
      included_occupancy = case when p_patch ? 'included_occupancy' then excluded.included_occupancy else rn.included_occupancy end,
      extra_adult_minor = case when p_patch ? 'extra_adult_minor' then excluded.extra_adult_minor else rn.extra_adult_minor end,
      extra_child_minor = case when p_patch ? 'extra_child_minor' then excluded.extra_child_minor else rn.extra_child_minor end,
      min_stay = case when p_patch ? 'min_stay' then excluded.min_stay else rn.min_stay end,
      max_stay = case when p_patch ? 'max_stay' then excluded.max_stay else rn.max_stay end,
      stop_sell = case when p_patch ? 'stop_sell' then excluded.stop_sell else rn.stop_sell end,
      closed_to_arrival = case when p_patch ? 'closed_to_arrival' then excluded.closed_to_arrival else rn.closed_to_arrival end,
      closed_to_departure = case when p_patch ? 'closed_to_departure' then excluded.closed_to_departure else rn.closed_to_departure end,
      max_occupancy = case when p_patch ? 'max_occupancy' then excluded.max_occupancy else rn.max_occupancy end,
      revision = excluded.revision
    returning night
  )
  select coalesce(array_agg(night order by night), '{}') into v_changed from upserted;
  -- min<=max is enforced by the table check (raises check_violation -> mapped below).

  if cardinality(v_changed) = 0 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'no_nights_selected';
  end if;

  update public.rate_plans set revision = v_revision where id = p_rate_plan_id;
  insert into public.rate_change_requests (property_id, kind, rate_plan_id, idempotency_key, request_hash,
    revision, room_type_id, nights, weekdays, patch, changed_nights, reason, actor_id)
  values (p_property_id, 'nights', p_rate_plan_id, p_idempotency_key, v_hash, v_revision, p_room_type_id,
    daterange(p_from, p_to, '[)'), coalesce(p_weekdays, '{}'), p_patch, v_changed, btrim(p_reason), auth.uid());
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'rates.changed', 'rate_plan', p_rate_plan_id,
    jsonb_build_object('revision', v_revision, 'room_type_id', p_room_type_id, 'from', p_from, 'to', p_to,
      'nights', cardinality(v_changed), 'fields', (select jsonb_agg(k) from jsonb_object_keys(p_patch) k)));

  return jsonb_build_object('rate_plan_id', p_rate_plan_id, 'revision', v_revision,
    'changed_nights', to_jsonb(v_changed), 'replayed', false);
exception
  when check_violation then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'min_above_max_stay';
  when invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'patch_malformed';
end;
$$;

revoke all on function public.change_rates(uuid, uuid, uuid, date, date, integer[], integer, text, text, jsonb)
  from public, anon;
grant execute on function public.change_rates(uuid, uuid, uuid, date, date, integer[], integer, text, text, jsonb)
  to authenticated;


-- B2. Plan configuration: explicit currency (immutable after creation), tax/fee
-- components, stay-length basis and whether the charge treatment is confirmed.
-- p_plan: {code, name, currency, charges_status, stay_length_basis,
--          charges: [{code, label, kind, included, calculation, basis_points|amount_minor}]}
create function public.configure_rate_plan(
  p_property_id uuid, p_rate_plan_id uuid, p_expected_revision integer,
  p_idempotency_key text, p_reason text, p_plan jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_plan public.rate_plans%rowtype; v_hash text; v_prior public.rate_change_requests%rowtype;
  v_charge jsonb; v_index integer := 0; v_created boolean;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'rates.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
  if jsonb_typeof(p_plan) is distinct from 'object' or jsonb_typeof(p_plan->'charges') is distinct from 'array' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'plan_malformed'; end if;

  v_hash := md5(jsonb_build_object('plan_id', p_rate_plan_id, 'expected', p_expected_revision,
    'reason', btrim(p_reason), 'plan', p_plan)::text);
  select * into v_prior from public.rate_change_requests
   where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_prior.kind <> 'plan' or v_prior.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return jsonb_build_object('rate_plan_id', v_prior.rate_plan_id, 'revision', v_prior.revision,
      'created', p_rate_plan_id is null, 'replayed', true);
  end if;

  v_created := p_rate_plan_id is null;
  if v_created then
    insert into public.rate_plans (property_id, code, name, currency, revision, charges_status, stay_length_basis)
    values (p_property_id, p_plan->>'code', p_plan->>'name', p_plan->>'currency', 1,
      p_plan->>'charges_status', (p_plan->>'stay_length_basis')::public.stay_length_basis)
    returning * into v_plan;
  else
    select * into v_plan from public.rate_plans
     where id = p_rate_plan_id and property_id = p_property_id for update;
    if not found then raise exception using errcode = 'PT404', message = 'rate_plan_not_found'; end if;
    if p_expected_revision is distinct from v_plan.revision then
      raise exception using errcode = 'PT409', message = 'stale_revision',
        detail = jsonb_build_object('current_revision', v_plan.revision)::text;
    end if;
    if (p_plan->>'currency') is distinct from v_plan.currency::text then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_immutable';
    end if;
    update public.rate_plans set code = p_plan->>'code', name = p_plan->>'name',
      charges_status = p_plan->>'charges_status',
      stay_length_basis = (p_plan->>'stay_length_basis')::public.stay_length_basis,
      revision = v_plan.revision + 1
     where id = v_plan.id returning * into v_plan;
    delete from public.rate_plan_charges where rate_plan_id = v_plan.id;
  end if;

  for v_charge in select value from jsonb_array_elements(p_plan->'charges') loop
    insert into public.rate_plan_charges (rate_plan_id, property_id, code, label, kind, calculation,
      basis_points, amount_minor, included, sort_order)
    values (v_plan.id, p_property_id, v_charge->>'code', v_charge->>'label',
      (v_charge->>'kind')::public.rate_charge_kind, (v_charge->>'calculation')::public.rate_charge_calc,
      (v_charge->>'basis_points')::integer, (v_charge->>'amount_minor')::bigint,
      (v_charge->>'included')::boolean, v_index);
    v_index := v_index + 1;
  end loop;

  insert into public.rate_change_requests (property_id, kind, rate_plan_id, idempotency_key, request_hash,
    revision, patch, reason, actor_id)
  values (p_property_id, 'plan', v_plan.id, p_idempotency_key, v_hash, v_plan.revision, p_plan, btrim(p_reason), auth.uid());
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), case when v_created then 'rates.plan_created' else 'rates.plan_configured' end,
    'rate_plan', v_plan.id, jsonb_build_object('revision', v_plan.revision, 'currency', v_plan.currency,
      'charges_status', v_plan.charges_status, 'charges', jsonb_array_length(p_plan->'charges')));
  return jsonb_build_object('rate_plan_id', v_plan.id, 'revision', v_plan.revision, 'created', v_created, 'replayed', false);
exception
  when unique_violation then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'plan_code_taken';
  when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'plan_invalid';
end;
$$;
revoke all on function public.configure_rate_plan(uuid, uuid, integer, text, text, jsonb) from public, anon;
grant execute on function public.configure_rate_plan(uuid, uuid, integer, text, text, jsonb) to authenticated;

-- ===========================================================================
-- C. SQL quote authority and immutable accepted-price snapshot storage.
-- ===========================================================================
-- Goal: A06 "accepted reservation prices remain stable" without P05 writing P02 tables.
--
-- C1. Authoritative SQL quote. A staff member with reservations.manage can call the
--     reservation RPC directly, so a client-computed price is not trusted. This private
--     function is the database's quote; the TS engine is the preview and must agree
--     (parity integration test over the same fixture nights, proposed for P05 follow-up).
create function private.quote_stay_item(
  p_property_id uuid, p_rate_plan_id uuid, p_room_type_id uuid,
  p_arrival date, p_departure date, p_adults integer, p_children integer
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_plan public.rate_plans%rowtype; v_type public.room_types%rowtype;
  v_rule public.rate_nights%rowtype; v_charge public.rate_plan_charges%rowtype;
  v_len integer := p_departure - p_arrival; v_occ integer := p_adults + p_children;
  v_night date; v_violations jsonb := '[]'::jsonb; v_missing jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
  v_room numeric; v_incl_fixed numeric; v_rem numeric; v_incl_bp numeric; v_amt numeric;
  v_added numeric; v_comps jsonb; v_room_total numeric := 0; v_added_total numeric := 0;
  v_ea integer; v_ec integer;
begin
  select * into v_plan from public.rate_plans where id = p_rate_plan_id and property_id = p_property_id and active;
  if not found then raise exception using errcode = 'PT404', message = 'rate_plan_not_found'; end if;
  select * into v_type from public.room_types where id = p_room_type_id and property_id = p_property_id;
  if not found then raise exception using errcode = 'PT404', message = 'room_type_not_found'; end if;
  if v_len < 1 or v_len > 60 or p_adults < 1 or p_children < 0 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'quote_input_invalid'; end if;

  -- Restrictions (blocking rule wins over missing configuration).
  if v_occ > v_type.max_occupancy then
    v_violations := v_violations || jsonb_build_object('code', 'occupancy_room_type', 'date', null, 'limit', v_type.max_occupancy); end if;
  select * into v_rule from public.rate_nights where rate_plan_id = p_rate_plan_id and room_type_id = p_room_type_id and night = p_arrival;
  if found and v_rule.closed_to_arrival then
    v_violations := v_violations || jsonb_build_object('code', 'closed_to_arrival', 'date', p_arrival); end if;
  if found and v_plan.stay_length_basis = 'arrival_night' then
    if v_rule.min_stay is not null and v_len < v_rule.min_stay then
      v_violations := v_violations || jsonb_build_object('code', 'min_stay', 'date', p_arrival, 'limit', v_rule.min_stay); end if;
    if v_rule.max_stay is not null and v_len > v_rule.max_stay then
      v_violations := v_violations || jsonb_build_object('code', 'max_stay', 'date', p_arrival, 'limit', v_rule.max_stay); end if;
  end if;
  select * into v_rule from public.rate_nights where rate_plan_id = p_rate_plan_id and room_type_id = p_room_type_id and night = p_departure;
  if found and v_rule.closed_to_departure then
    v_violations := v_violations || jsonb_build_object('code', 'closed_to_departure', 'date', p_departure); end if;
  for v_rule in select * from public.rate_nights where rate_plan_id = p_rate_plan_id and room_type_id = p_room_type_id
      and night >= p_arrival and night < p_departure order by night loop
    if v_rule.stop_sell then v_violations := v_violations || jsonb_build_object('code', 'stop_sell', 'date', v_rule.night); end if;
    if v_rule.max_occupancy is not null and v_occ > v_rule.max_occupancy then
      v_violations := v_violations || jsonb_build_object('code', 'occupancy_rule', 'date', v_rule.night, 'limit', v_rule.max_occupancy); end if;
    if v_plan.stay_length_basis = 'every_night' then
      if v_rule.min_stay is not null and v_len < v_rule.min_stay then
        v_violations := v_violations || jsonb_build_object('code', 'min_stay', 'date', v_rule.night, 'limit', v_rule.min_stay); end if;
      if v_rule.max_stay is not null and v_len > v_rule.max_stay then
        v_violations := v_violations || jsonb_build_object('code', 'max_stay', 'date', v_rule.night, 'limit', v_rule.max_stay); end if;
    end if;
  end loop;
  if jsonb_array_length(v_violations) > 0 then
    return jsonb_build_object('outcome', 'restricted', 'rate_plan_revision', v_plan.revision, 'violations', v_violations); end if;

  if v_plan.charges_status <> 'configured' then
    v_missing := v_missing || jsonb_build_object('code', 'charges_pending', 'date', null); end if;
  for v_night in select gs::date from generate_series(p_arrival, p_departure - 1, interval '1 day') gs loop
    if not exists (select 1 from public.rate_nights where rate_plan_id = p_rate_plan_id and room_type_id = p_room_type_id
        and night = v_night and amount_minor is not null) then
      v_missing := v_missing || jsonb_build_object('code', 'rate_missing', 'date', v_night); end if;
  end loop;
  if jsonb_array_length(v_missing) > 0 then
    return jsonb_build_object('outcome', 'pending_configuration', 'rate_plan_revision', v_plan.revision, 'missing', v_missing); end if;

  select coalesce(sum(basis_points), 0) into v_incl_bp from public.rate_plan_charges
   where rate_plan_id = p_rate_plan_id and included and calculation = 'percent_of_room';
  for v_rule in select * from public.rate_nights where rate_plan_id = p_rate_plan_id and room_type_id = p_room_type_id
      and night >= p_arrival and night < p_departure order by night loop
    v_ea := greatest(0, p_adults - v_rule.included_occupancy);
    v_ec := greatest(0, p_children - greatest(0, v_rule.included_occupancy - p_adults));
    v_room := v_rule.amount_minor + v_ea * v_rule.extra_adult_minor + v_ec * v_rule.extra_child_minor;
    v_comps := '[]'::jsonb; v_incl_fixed := 0; v_added := 0;
    for v_charge in select * from public.rate_plan_charges where rate_plan_id = p_rate_plan_id and included
        and calculation in ('fixed_per_night', 'fixed_per_person_night') order by sort_order, code loop
      v_amt := v_charge.amount_minor * case when v_charge.calculation = 'fixed_per_person_night' then v_occ else 1 end;
      v_incl_fixed := v_incl_fixed + v_amt;
      v_comps := v_comps || jsonb_build_object('code', v_charge.code, 'included', true, 'amount_minor', v_amt::text);
    end loop;
    if v_incl_fixed > v_room then
      v_missing := v_missing || jsonb_build_object('code', 'included_exceeds_rate', 'date', v_rule.night);
      continue;
    end if;
    v_rem := v_room - v_incl_fixed;
    for v_charge in select * from public.rate_plan_charges where rate_plan_id = p_rate_plan_id and included
        and calculation = 'percent_of_room' order by sort_order, code loop
      v_amt := div(v_rem * v_charge.basis_points * 2 + (10000 + v_incl_bp), 2 * (10000 + v_incl_bp));
      v_comps := v_comps || jsonb_build_object('code', v_charge.code, 'included', true, 'amount_minor', v_amt::text);
    end loop;
    for v_charge in select * from public.rate_plan_charges where rate_plan_id = p_rate_plan_id and not included
        and calculation <> 'fixed_per_stay' order by sort_order, code loop
      v_amt := case v_charge.calculation
        when 'percent_of_room' then div(v_room * v_charge.basis_points * 2 + 10000, 20000)
        when 'fixed_per_night' then v_charge.amount_minor
        else v_charge.amount_minor * v_occ end;
      v_added := v_added + v_amt;
      v_comps := v_comps || jsonb_build_object('code', v_charge.code, 'included', false, 'amount_minor', v_amt::text);
    end loop;
    v_room_total := v_room_total + v_room; v_added_total := v_added_total + v_added;
    v_lines := v_lines || jsonb_build_object('date', v_rule.night, 'room_minor', v_room::text,
      'total_minor', (v_room + v_added)::text, 'components', v_comps, 'rule_revision', v_rule.revision);
  end loop;
  if jsonb_array_length(v_missing) > 0 then
    return jsonb_build_object('outcome', 'pending_configuration', 'rate_plan_revision', v_plan.revision, 'missing', v_missing); end if;
  select v_added_total + coalesce(sum(amount_minor), 0) into v_added_total from public.rate_plan_charges
   where rate_plan_id = p_rate_plan_id and not included and calculation = 'fixed_per_stay';

  return jsonb_build_object('outcome', 'quoted', 'rate_plan_id', p_rate_plan_id, 'rate_plan_revision', v_plan.revision,
    'currency', v_plan.currency, 'nightly', v_lines, 'room_total_minor', v_room_total::text,
    'added_total_minor', v_added_total::text, 'total_minor', (v_room_total + v_added_total)::text);
end;
$$;
revoke all on function private.quote_stay_item(uuid, uuid, uuid, date, date, integer, integer) from public, anon, authenticated;

-- C2. Immutable accepted snapshot, one row per stay item per accepted reservation revision.
create table public.stay_price_snapshots (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  reservation_id uuid not null references public.reservations (id),
  stay_item_id uuid not null references public.stay_items (id),
  reservation_revision integer not null,
  rate_plan_id uuid not null,
  rate_plan_revision integer not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  total_minor bigint not null check (total_minor >= 0),
  snapshot jsonb not null,               -- output of private.quote_stay_item (outcome='quoted')
  accepted_by uuid not null references auth.users (id),
  accepted_at timestamptz not null default now(),
  unique (stay_item_id, reservation_revision)
);
alter table public.stay_price_snapshots enable row level security;
revoke all on public.stay_price_snapshots from public, anon, authenticated;
grant select on public.stay_price_snapshots to authenticated;
create policy stay_price_snapshots_select on public.stay_price_snapshots for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create function private.reject_snapshot_mutation() returns trigger language plpgsql as $$
begin raise exception using errcode = 'PT409', message = 'price_snapshot_immutable'; end; $$;
create trigger stay_price_snapshots_immutable before update or delete on public.stay_price_snapshots
  for each row execute function private.reject_snapshot_mutation();

-- C3. Reservation transaction acceptance is implemented by the next coordinator migration;
--     following approved constraints apply:
--     P05 does NOT edit P02 files). Each stay item JSON in create/mutate may carry
--       "rate_plan_id": uuid, "accepted_total_minor": "<decimal string>",
--       "accepted_rate_plan_revision": integer
--     Inside the booking transaction, per priced item:
--       1. private.authorize_inventory(...) FIRST (inventory lock), then
--          select ... from public.rate_plans where id = rate_plan_id for share;
--       2. v_quote := private.quote_stay_item(...item...)   -- SQL is the price authority;
--       3. outcome <> 'quoted' -> PT422 validation_failed detail 'price_unavailable'
--          (hint = item index; violations/missing returned for the form);
--       4. currency, total_minor AND rate_plan_revision must equal the accepted values,
--          otherwise PT409 'price_changed' (staff re-accept; never silently re-price);
--          reservation currency mismatch -> PT422 'price_currency_mismatch';
--       5. insert one immutable public.stay_price_snapshots row for each NEWLY accepted
--          or REPRICED stay item at the new reservation revision.
--     Never rewrite snapshots on later rate edits (immutable trigger) or on unrelated
--     note/assignment changes. Legacy/import prices stay separate evidence; no rate plan
--     is fabricated for them. Items without rate_plan_id keep current behaviour.
--     Error mapping additions (src/modules/reservations/errors.ts, coordinator):
--     price_changed (conflict), price_unavailable / price_currency_mismatch (validation).
--     TS/SQL parity is checked by tests/integration/rates-proposal.test.ts.
