-- P14: direct OTA channel module (first provider: Booking.com) on top of the P13 channel jobs,
-- the P11 channel_accounts configuration, the P02 reservation/inventory invariants, the P05
-- rates and the P10/P11 conversation model. P15 widens the provider domain to Expedia.
--
-- NOTHING here talks to a provider and nothing here is certified. Provider payload shapes live
-- in TypeScript adapters (src/modules/channels/providers/*) and are marked verified/assumed in
-- docs/reports/P14.md. Without credentials the worker resolves the provider as unconfigured
-- and every outbound job parks (provider_unconfigured): an explicit needs-access outcome.
--
-- Module ownership:
--   * Channel/OTA module (this file's tables): non-secret per-provider settings and sync status,
--     product (room type + rate plan) mappings, external reservation lineage, an idempotent
--     reservation event receipt log, staff-visible reservation conflicts and the ARI planner
--     state. Account identity (provider account -> property) is public.channel_accounts (P11).
--   * Reservation module: private.ota_create_reservation / private.ota_apply_items /
--     the cancellation branch of private.ota_ingest_core are the reservation-side writers for
--     channel bookings, written like P16's private.import_booking. They run under the property
--     inventory lock (private.lock_inventory) and private.reconcile_inventory rechecks the
--     type-capacity invariant; an overbooking is NEVER written and never dropped: it becomes
--     an open conflict row that staff see and resolve.
--   * Messaging module: inbound OTA messages go through private.ingest_message_event (P10);
--     an explicit staff send queues one outbound message + one P13 job in one transaction,
--     mirroring P11 request_send. A trigger maps the job state onto the message row.
--
-- LOCK ORDER (P13 contract): business locks (inventory advisory lock, reservation rows,
-- messaging request lock, draft/thread rows, the ARI planner advisory lock) are always taken
-- BEFORE channel scope locks/rows. The ARI planner enqueues several scoped jobs, so it calls
-- private.channel_lock_scopes(all scopes) before its first enqueue and enqueues in ascending
-- (direction, dedupe_key) order. The delivery trigger touches an outbound message row after a
-- channel_jobs row exactly like P11's e-mail trigger (same cycle-freedom argument: the message
-- row and its job are created in one transaction and no business path locks an existing
-- outbound OTA message row and then waits on a channel_jobs row).
--
-- Error contract as P01/P02: PT401/PT403/PT404/PT409 message=code; PT422 detail=reason.

-- ---------------------------------------------------------------------------
-- Provider domain (P15 adds 'expedia')
-- ---------------------------------------------------------------------------
create domain public.ota_provider as text constraint ota_provider_known check (value in ('booking'));

create function private.ota_provider_known(p_provider text) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if p_provider is null then return false; end if;
  perform p_provider::public.ota_provider;
  return true;
exception when check_violation then
  return false;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- Access axis follows docs/INTEGRATIONS.md §1. Below test_access the UI shows "needs-access".
create table public.ota_channel_settings (
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null,
  access_state text not null default 'application_prepared' check (access_state in (
    'unknown', 'application_prepared', 'submitted_by_owner', 'provider_review', 'test_access',
    'live_approved', 'denied')),
  -- Booking.com asks partners to load at least a full year of ARI (connectivity overview).
  ari_window_days integer not null default 365 check (ari_window_days between 1 and 730),
  last_ari_plan_at timestamptz,
  last_pull_at timestamptz,
  last_pull_ok_at timestamptz,
  last_pull_code text check (last_pull_code is null or length(last_pull_code) <= 64),
  updated_at timestamptz not null default now(),
  primary key (property_id, provider)
);

create table public.ota_product_mappings (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null,
  room_type_id uuid not null,
  rate_plan_id uuid not null,
  external_room_id text not null check (external_room_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  external_rate_id text not null check (external_rate_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  unique (property_id, provider, room_type_id, rate_plan_id),
  unique (property_id, provider, external_room_id, external_rate_id),
  foreign key (room_type_id, property_id) references public.room_types (id, property_id),
  foreign key (rate_plan_id, property_id) references public.rate_plans (id, property_id)
);

-- External reservation lineage: one channel booking -> one PosadaOS reservation.
create table public.ota_reservation_links (
  property_id uuid not null,
  provider public.ota_provider not null,
  external_reservation_id text not null check (length(external_reservation_id) between 1 and 100),
  reservation_id uuid not null unique,
  -- Monotonic provider version (adapter-normalized, e.g. last-modified epoch ms).
  external_version bigint not null check (external_version >= 0),
  external_status text not null check (external_status in ('new', 'modified', 'cancelled')),
  -- Provider-reported totals are evidence only: never a ledger entry, never a charge.
  reported_total_minor bigint,
  reported_currency char(3) check (reported_currency is null or reported_currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (property_id, provider, external_reservation_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
);

-- Idempotent receipt per processed event (key = the P13 inbox job's idempotency key).
create table public.ota_reservation_events (
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null,
  idempotency_key text not null check (length(idempotency_key) between 8 and 1200),
  request_hash text not null,
  external_reservation_id text not null,
  external_version bigint not null,
  event_status text not null,
  outcome text not null,
  reservation_id uuid,
  conflict_id uuid,
  result jsonb not null,
  actor_id uuid references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (property_id, provider, idempotency_key)
);
create index ota_reservation_events_ext on public.ota_reservation_events
  (property_id, provider, external_reservation_id, created_at);

-- A channel booking PosadaOS could not apply. Kept (with the provider's normalized event) and
-- shown to staff until resolved; one open conflict per external reservation.
create table public.ota_reservation_conflicts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null,
  external_reservation_id text not null check (length(external_reservation_id) between 1 and 100),
  kind text not null check (kind in ('overbooking', 'unmapped_product', 'invalid_reservation',
    'modified_after_cancel', 'stay_in_progress', 'unknown_cancellation')),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  external_version bigint not null,
  event jsonb not null check (jsonb_typeof(event) = 'object'),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  reservation_id uuid,
  occurrences integer not null default 1 check (occurrences >= 1),
  resolution text check (resolution is null or resolution in ('cancelled_by_provider',
    'applied_later_event', 'retried_by_staff', 'dismissed_by_staff')),
  resolution_reason text check (resolution_reason is null or length(resolution_reason) <= 500),
  resolved_by uuid references auth.users (id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'open') = (resolution is null))
);
create unique index ota_reservation_conflicts_one_open on public.ota_reservation_conflicts
  (property_id, provider, external_reservation_id) where status = 'open';

-- ARI planner memory: last enqueued snapshot hash/revision per scope (coalescing).
create table public.ota_ari_state (
  scope_key text primary key,
  property_id uuid not null references public.properties (id),
  provider public.ota_provider not null,
  kind text not null check (kind in ('inventory.publish', 'rates.publish', 'restrictions.publish')),
  last_hash text not null,
  last_revision bigint not null,
  updated_at timestamptz not null default now()
);
create sequence public.ota_ari_revision_seq;

alter table public.ota_channel_settings enable row level security;
alter table public.ota_product_mappings enable row level security;
alter table public.ota_reservation_links enable row level security;
alter table public.ota_reservation_events enable row level security;
alter table public.ota_reservation_conflicts enable row level security;
alter table public.ota_ari_state enable row level security;
revoke all on public.ota_channel_settings, public.ota_product_mappings, public.ota_reservation_links,
  public.ota_reservation_events, public.ota_reservation_conflicts, public.ota_ari_state
  from public, anon, authenticated;
revoke all on sequence public.ota_ari_revision_seq from public, anon, authenticated;
grant select on public.ota_channel_settings, public.ota_product_mappings, public.ota_reservation_links,
  public.ota_reservation_conflicts, public.ota_ari_state to authenticated;
grant select (property_id, provider, external_reservation_id, external_version, event_status, outcome,
  reservation_id, conflict_id, created_at) on public.ota_reservation_events to authenticated;
create policy ota_channel_settings_read on public.ota_channel_settings for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy ota_product_mappings_read on public.ota_product_mappings for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy ota_reservation_links_read on public.ota_reservation_links for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy ota_reservation_events_read on public.ota_reservation_events for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy ota_reservation_conflicts_read on public.ota_reservation_conflicts for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy ota_ari_state_read on public.ota_ari_state for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.ota_authorize(p_property_id uuid, p_permission text, p_reason text)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, p_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required'; end if;
  return btrim(p_reason);
end;
$$;

create function private.ota_require_provider(p_provider text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if not private.ota_provider_known(p_provider) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'provider_invalid'; end if;
end;
$$;

-- Trusted account -> property mapping (P11 S4). Inbound work is accepted only for an enabled
-- channel account of that provider and property.
create function private.ota_require_account(p_property_id uuid, p_provider text, p_account_ref text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.ota_require_provider(p_provider);
  if not exists (select 1 from public.channel_accounts a where a.property_id = p_property_id
      and a.channel = p_provider and a.provider = p_provider and a.account_ref = p_account_ref and a.enabled) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'account_unknown'; end if;
end;
$$;

create function private.ota_enabled_account(p_property_id uuid, p_provider text) returns text
language sql stable security definer set search_path = '' as $$
  select a.account_ref from public.channel_accounts a where a.property_id = p_property_id
    and a.channel = p_provider and a.provider = p_provider and a.enabled limit 1;
$$;

create function private.ota_sha256(p_text text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
$$;

-- ---------------------------------------------------------------------------
-- Owner configuration (integrations.manage, audited). No secret is accepted or stored.
-- ---------------------------------------------------------------------------
create function public.ota_account_configure(
  p_property_id uuid, p_provider text, p_account_ref text, p_enabled boolean,
  p_access_state text, p_ari_window_days integer, p_reason text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_account public.channel_accounts%rowtype; v_ref text := nullif(btrim(p_account_ref), '');
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  perform private.ota_require_provider(p_provider);
  if v_ref is not null and v_ref !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'account_ref_invalid'; end if;
  if p_access_state is not null and p_access_state not in ('unknown', 'application_prepared',
      'submitted_by_owner', 'provider_review', 'test_access', 'live_approved', 'denied') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'access_state_invalid'; end if;
  if p_ari_window_days is not null and p_ari_window_days not between 1 and 730 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'ari_window_invalid'; end if;

  select * into v_account from public.channel_accounts a
    where a.property_id = p_property_id and a.channel = p_provider and a.provider = p_provider
    order by a.enabled desc, a.updated_at desc limit 1 for update;
  begin
    if v_account.id is null and v_ref is not null then
      insert into public.channel_accounts (property_id, channel, provider, account_ref, enabled)
        values (p_property_id, p_provider, p_provider, v_ref, coalesce(p_enabled, false))
        returning * into v_account;
    elsif v_account.id is not null then
      update public.channel_accounts set account_ref = coalesce(v_ref, account_ref),
          enabled = coalesce(p_enabled, enabled), updated_at = now()
        where id = v_account.id returning * into v_account;
    end if;
  exception when unique_violation then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'account_ref_in_use';
  end;

  insert into public.ota_channel_settings (property_id, provider, access_state, ari_window_days)
    values (p_property_id, p_provider, coalesce(p_access_state, 'application_prepared'), coalesce(p_ari_window_days, 365))
  on conflict (property_id, provider) do update set
    access_state = coalesce(p_access_state, public.ota_channel_settings.access_state),
    ari_window_days = coalesce(p_ari_window_days, public.ota_channel_settings.ari_window_days),
    updated_at = now();
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.account_configured', 'channel_account', v_account.id,
      jsonb_build_object('provider', p_provider, 'account_ref', v_account.account_ref, 'enabled', v_account.enabled,
        'access_state', p_access_state, 'ari_window_days', p_ari_window_days, 'reason', v_reason));
  return jsonb_build_object('account_id', v_account.id, 'account_ref', v_account.account_ref,
    'enabled', coalesce(v_account.enabled, false));
end;
$$;

create function public.ota_mapping_set(
  p_property_id uuid, p_provider text, p_room_type_id uuid, p_rate_plan_id uuid,
  p_external_room_id text, p_external_rate_id text, p_reason text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_id uuid; v_room text := btrim(p_external_room_id); v_rate text := btrim(p_external_rate_id);
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  perform private.ota_require_provider(p_provider);
  if coalesce(v_room, '') !~ '^[A-Za-z0-9._:-]{1,64}$' or coalesce(v_rate, '') !~ '^[A-Za-z0-9._:-]{1,64}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'external_id_invalid'; end if;
  if not exists (select 1 from public.room_types where id = p_room_type_id and property_id = p_property_id and active) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_invalid'; end if;
  if not exists (select 1 from public.rate_plans where id = p_rate_plan_id and property_id = p_property_id) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'rate_plan_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ota-mapping:' || p_property_id::text || ':' || p_provider, 0));
  -- One provider room per room type and vice versa (inventory is published per room).
  if exists (select 1 from public.ota_product_mappings m where m.property_id = p_property_id
      and m.provider = p_provider and ((m.room_type_id = p_room_type_id and m.external_room_id <> v_room)
        or (m.room_type_id <> p_room_type_id and m.external_room_id = v_room))) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_mapping_inconsistent'; end if;
  begin
    insert into public.ota_product_mappings (property_id, provider, room_type_id, rate_plan_id,
        external_room_id, external_rate_id, created_by)
      values (p_property_id, p_provider, p_room_type_id, p_rate_plan_id, v_room, v_rate, auth.uid())
    on conflict (property_id, provider, room_type_id, rate_plan_id) do update
      set external_room_id = excluded.external_room_id, external_rate_id = excluded.external_rate_id
    returning id into v_id;
  exception when unique_violation then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'external_id_in_use';
  end;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.mapping_set', 'ota_product_mapping', v_id,
      jsonb_build_object('provider', p_provider, 'room_type_id', p_room_type_id, 'rate_plan_id', p_rate_plan_id,
        'external_room_id', v_room, 'external_rate_id', v_rate, 'reason', v_reason));
  return jsonb_build_object('mapping_id', v_id);
end;
$$;

create function public.ota_mapping_remove(p_property_id uuid, p_mapping_id uuid, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v public.ota_product_mappings%rowtype;
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  delete from public.ota_product_mappings where id = p_mapping_id and property_id = p_property_id returning * into v;
  if v.id is null then raise exception using errcode = 'PT404', message = 'mapping_not_found'; end if;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.mapping_removed', 'ota_product_mapping', v.id,
      jsonb_build_object('provider', v.provider, 'external_room_id', v.external_room_id,
        'external_rate_id', v.external_rate_id, 'reason', v_reason));
  return jsonb_build_object('mapping_id', v.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- ARI snapshots (read P02 inventory and P05 rates; never write them)
-- ---------------------------------------------------------------------------
-- Sellable units per local night: active rooms - out-of-service rooms - committed stays.
create function private.ota_inventory_nights(p_property_id uuid, p_room_type_id uuid, p_from date, p_days integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('date', to_char(d.night, 'YYYY-MM-DD'),
      'available', greatest(cap.n - blk.n - com.n, 0)) order by d.night), '[]'::jsonb)
  from (select gs::date as night from generate_series(p_from, p_from + p_days - 1, interval '1 day') gs) d
  cross join lateral (select count(*)::int n from public.rooms x
    where x.room_type_id = p_room_type_id and x.property_id = p_property_id and x.active) cap
  cross join lateral (select count(distinct b.room_id)::int n from public.inventory_blocks b
    join public.rooms x on x.id = b.room_id
    where x.room_type_id = p_room_type_id and x.active and b.released_at is null and b.nights @> d.night) blk
  cross join lateral (select count(*)::int n from public.stay_items s join public.reservations r on r.id = s.reservation_id
    where s.room_type_id = p_room_type_id and s.property_id = p_property_id and s.removed_at is null
      and s.nights @> d.night and r.status in ('pending', 'confirmed', 'in_house', 'checked_out')) com;
$$;

-- Nightly room amount (for the plan's included occupancy) in integer minor units as a string.
create function private.ota_rate_nights(p_rate_plan_id uuid, p_room_type_id uuid, p_from date, p_days integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('date', to_char(d.night, 'YYYY-MM-DD'),
      'amountMinor', case when p.active then rn.amount_minor::text end,
      'includedOccupancy', coalesce(rn.included_occupancy, 2)) order by d.night), '[]'::jsonb)
  from (select gs::date as night from generate_series(p_from, p_from + p_days - 1, interval '1 day') gs) d
  join public.rate_plans p on p.id = p_rate_plan_id
  left join public.rate_nights rn on rn.rate_plan_id = p_rate_plan_id and rn.room_type_id = p_room_type_id
    and rn.night = d.night;
$$;

-- A night without a price (or an inactive plan) is published closed rather than guessed.
create function private.ota_restriction_nights(p_rate_plan_id uuid, p_room_type_id uuid, p_from date, p_days integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('date', to_char(d.night, 'YYYY-MM-DD'),
      'closed', (not p.active) or rn.amount_minor is null or coalesce(rn.stop_sell, false),
      'minStay', rn.min_stay, 'maxStay', rn.max_stay,
      'closedToArrival', coalesce(rn.closed_to_arrival, false),
      'closedToDeparture', coalesce(rn.closed_to_departure, false)) order by d.night), '[]'::jsonb)
  from (select gs::date as night from generate_series(p_from, p_from + p_days - 1, interval '1 day') gs) d
  join public.rate_plans p on p.id = p_rate_plan_id
  left join public.rate_nights rn on rn.rate_plan_id = p_rate_plan_id and rn.room_type_id = p_room_type_id
    and rn.night = d.night;
$$;

-- Planner (worker, service role). For every enabled OTA account, computes full-state snapshots
-- per scope and enqueues a revisioned P13 job only when the snapshot changed since the last
-- enqueue. A burst of changes between two runs therefore yields ONE job carrying the latest
-- state; jobs enqueued by earlier runs and not yet dispatched are superseded by P13 and the
-- published watermark only moves forward.
create function public.ota_ari_plan(p_property_id uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_acc record; v_m record; v_from date; v_cands jsonb; v_c jsonb; v_changed jsonb;
  v_norm jsonb; v_hash text; v_rev bigint; v_scopes text[];
  v_enqueued integer := 0; v_unchanged integer := 0; v_prefix text; v_scale integer;
begin
  for v_acc in
    select a.property_id, a.provider, a.account_ref, coalesce(s.ari_window_days, 365) as days
    from public.channel_accounts a
    left join public.ota_channel_settings s on s.property_id = a.property_id and s.provider = a.provider
    where a.enabled and a.channel = a.provider and (p_property_id is null or a.property_id = p_property_id)
    order by a.property_id, a.provider
  loop
    if not private.ota_provider_known(v_acc.provider) then continue; end if;
    -- Business-level serialization of planning per account (before any channel lock), so
    -- revision numbers follow snapshot order.
    perform pg_advisory_xact_lock(hashtextextended('ota-ari-plan:' || v_acc.property_id::text || ':' || v_acc.provider, 0));
    select (now() at time zone timezone)::date into v_from from public.properties where id = v_acc.property_id;
    v_prefix := 'scope:v1:' || v_acc.provider || ':' || v_acc.account_ref || ':' || v_acc.property_id::text || ':';
    v_cands := '[]'::jsonb;

    for v_m in select distinct m.room_type_id, m.external_room_id from public.ota_product_mappings m
        where m.property_id = v_acc.property_id and m.provider = v_acc.provider order by 1, 2 loop
      v_norm := jsonb_build_object('kind', 'inventory.publish', 'hotelId', v_acc.account_ref,
        'externalRoomId', v_m.external_room_id, 'roomTypeId', v_m.room_type_id,
        'from', to_char(v_from, 'YYYY-MM-DD'), 'days', v_acc.days,
        'nights', private.ota_inventory_nights(v_acc.property_id, v_m.room_type_id, v_from, v_acc.days));
      v_cands := v_cands || jsonb_build_array(jsonb_build_object('kind', 'inventory.publish',
        'scope', v_prefix || v_m.room_type_id::text || ':-:inventory', 'normalized', v_norm));
    end loop;

    for v_m in select m.room_type_id, m.rate_plan_id, m.external_room_id, m.external_rate_id, p.currency
        from public.ota_product_mappings m join public.rate_plans p on p.id = m.rate_plan_id
        where m.property_id = v_acc.property_id and m.provider = v_acc.provider order by 1, 2 loop
      select coalesce((select f.minor_unit_scale from public.finance_currencies f
        where f.property_id = v_acc.property_id and f.currency = v_m.currency), 2) into v_scale;
      v_norm := jsonb_build_object('kind', 'rates.publish', 'hotelId', v_acc.account_ref,
        'externalRoomId', v_m.external_room_id, 'externalRateId', v_m.external_rate_id,
        'roomTypeId', v_m.room_type_id, 'ratePlanId', v_m.rate_plan_id,
        'currency', v_m.currency, 'minorUnitScale', v_scale,
        'from', to_char(v_from, 'YYYY-MM-DD'), 'days', v_acc.days,
        'nights', private.ota_rate_nights(v_m.rate_plan_id, v_m.room_type_id, v_from, v_acc.days));
      v_cands := v_cands || jsonb_build_array(jsonb_build_object('kind', 'rates.publish',
        'scope', v_prefix || v_m.room_type_id::text || ':' || v_m.rate_plan_id::text || ':rates', 'normalized', v_norm));
      v_norm := jsonb_build_object('kind', 'restrictions.publish', 'hotelId', v_acc.account_ref,
        'externalRoomId', v_m.external_room_id, 'externalRateId', v_m.external_rate_id,
        'roomTypeId', v_m.room_type_id, 'ratePlanId', v_m.rate_plan_id,
        'from', to_char(v_from, 'YYYY-MM-DD'), 'days', v_acc.days,
        'nights', private.ota_restriction_nights(v_m.rate_plan_id, v_m.room_type_id, v_from, v_acc.days));
      v_cands := v_cands || jsonb_build_array(jsonb_build_object('kind', 'restrictions.publish',
        'scope', v_prefix || v_m.room_type_id::text || ':' || v_m.rate_plan_id::text || ':restrictions', 'normalized', v_norm));
    end loop;

    -- Keep only changed snapshots; assign revisions; build dedupe keys.
    v_changed := '[]'::jsonb;
    for v_c in select value from jsonb_array_elements(v_cands) loop
      v_hash := private.ota_sha256((v_c->'normalized')::text);
      if exists (select 1 from public.ota_ari_state st where st.scope_key = v_c->>'scope' and st.last_hash = v_hash) then
        v_unchanged := v_unchanged + 1;
        continue;
      end if;
      v_rev := nextval('public.ota_ari_revision_seq');
      v_changed := v_changed || jsonb_build_array(v_c || jsonb_build_object('hash', v_hash, 'rev', v_rev,
        'dedupe', 'outbox:v1:' || v_acc.provider || ':' || v_acc.account_ref || ':ari:'
          || md5(v_c->>'scope') || ':' || lpad(v_rev::text, 19, '0')));
    end loop;
    if jsonb_array_length(v_changed) > 0 then
      select array_agg(value->>'scope') into v_scopes from jsonb_array_elements(v_changed);
      perform private.channel_lock_scopes(v_scopes);
      for v_c in select value from jsonb_array_elements(v_changed) order by value->>'dedupe' loop
        perform private.channel_enqueue(jsonb_build_object(
          'property_id', v_acc.property_id, 'direction', 'outbound', 'provider', v_acc.provider,
          'account_ref', v_acc.account_ref, 'kind', v_c->>'kind', 'dedupe_key', v_c->>'dedupe',
          'payload_version', 1, 'payload_hash', v_c->>'hash', 'normalized', v_c->'normalized',
          'correlation_id', 'ari-' || (v_c->>'rev'), 'causation_id', 'ota_ari_plan',
          'scope_key', v_c->>'scope', 'source_revision', (v_c->>'rev')::bigint,
          -- Full-state snapshot: resending the same revision is safe.
          'retry_safety', 'provider_idempotent', 'max_attempts', 8));
        insert into public.ota_ari_state (scope_key, property_id, provider, kind, last_hash, last_revision)
          values (v_c->>'scope', v_acc.property_id, v_acc.provider, v_c->>'kind', v_c->>'hash', (v_c->>'rev')::bigint)
        on conflict (scope_key) do update set last_hash = excluded.last_hash,
          last_revision = excluded.last_revision, updated_at = now();
        v_enqueued := v_enqueued + 1;
      end loop;
    end if;
    insert into public.ota_channel_settings (property_id, provider, last_ari_plan_at)
      values (v_acc.property_id, v_acc.provider, now())
    on conflict (property_id, provider) do update set last_ari_plan_at = now();
  end loop;
  return jsonb_build_object('enqueued', v_enqueued, 'unchanged', v_unchanged);
end;
$$;

-- Owner: forget what was enqueued so the next planner run republishes every scope.
create function public.ota_ari_request_full_sync(p_property_id uuid, p_provider text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v_count integer;
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  perform private.ota_require_provider(p_provider);
  delete from public.ota_ari_state where property_id = p_property_id and provider = p_provider;
  get diagnostics v_count = row_count;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.ari_full_sync_requested', 'ota_channel', null,
      jsonb_build_object('provider', p_provider, 'scopes_reset', v_count, 'reason', v_reason));
  return jsonb_build_object('scopes_reset', v_count);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reservation ingest (reservation-module writers for channel bookings)
-- ---------------------------------------------------------------------------
-- rooms: [{externalRoomId, externalRateId?, arrival, departure, adults, children}] ->
-- [{room_type_id, arrival, departure, adults, children}]. PT422 detail on any problem.
create function private.ota_resolve_items(p_property_id uuid, p_provider text, p_rooms jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_room jsonb; v_out jsonb := '[]'::jsonb; v_type public.room_types%rowtype; v_type_id uuid;
  v_arrival date; v_departure date; v_adults integer; v_children integer;
begin
  if jsonb_typeof(p_rooms) is distinct from 'array' or jsonb_array_length(p_rooms) not between 1 and 10 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'rooms_invalid'; end if;
  for v_room in select value from jsonb_array_elements(p_rooms) loop
    if coalesce(v_room->>'arrival', '') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(v_room->>'departure', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid'; end if;
    begin
      v_arrival := (v_room->>'arrival')::date; v_departure := (v_room->>'departure')::date;
      v_adults := (v_room->>'adults')::integer; v_children := coalesce((v_room->>'children')::integer, 0);
    exception when others then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_malformed';
    end;
    if v_departure <= v_arrival or v_departure - v_arrival > 90 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'stay_dates_invalid'; end if;
    if v_adults is null or v_adults not between 1 and 20 or v_children not between 0 and 20 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupants_invalid'; end if;
    select m.room_type_id into v_type_id from public.ota_product_mappings m
      where m.property_id = p_property_id and m.provider = p_provider
        and m.external_room_id = v_room->>'externalRoomId'
      order by (m.external_rate_id = coalesce(v_room->>'externalRateId', '')) desc, m.created_at limit 1;
    select * into v_type from public.room_types where id = v_type_id and property_id = p_property_id and active;
    if v_type.id is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'unmapped_product'; end if;
    if v_adults + v_children > v_type.max_occupancy then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'occupancy_exceeded'; end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('room_type_id', v_type.id,
      'arrival', to_char(v_arrival, 'YYYY-MM-DD'), 'departure', to_char(v_departure, 'YYYY-MM-DD'),
      'adults', v_adults, 'children', v_children));
  end loop;
  return v_out;
end;
$$;

-- Caller holds the inventory lock and runs private.reconcile_inventory afterwards.
create function private.ota_create_reservation(p_property_id uuid, p_provider text, p_event jsonb,
  p_items jsonb, p_hash text, p_actor uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ext text := btrim(p_event->>'externalReservationId');
  v_name text := nullif(btrim(p_event->'guest'->>'fullName'), '');
  v_email text := nullif(lower(btrim(p_event->'guest'->>'email')), '');
  v_phone text := nullif(btrim(p_event->'guest'->>'phone'), '');
  v_notes text := left(nullif(btrim(p_event->>'notes'), ''), 4000);
  v_source public.reservation_source := (case p_provider when 'booking' then 'booking_com' else 'expedia' end)::public.reservation_source;
  v_item jsonb; v_guest uuid; v_reservation uuid; v_stay uuid; v_code text; v_currency text;
begin
  if v_name is null or length(v_name) > 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'guest_name_required'; end if;
  if v_email is not null and (v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 320) then v_email := null; end if;
  if v_phone is not null and length(v_phone) > 40 then v_phone := null; end if;
  insert into public.guests (property_id, full_name, email, phone, source, source_reference)
    values (p_property_id, v_name, v_email, v_phone, v_source, v_ext) returning id into v_guest;
  select default_currency into v_currency from public.properties where id = p_property_id;
  v_code := 'R-' || lpad(nextval('public.reservation_code_seq')::text, 6, '0');
  insert into public.reservations (property_id, code, status, source, source_reference, primary_guest_id,
      currency, notes, idempotency_key, request_hash, created_by)
    values (p_property_id, v_code, 'confirmed', v_source, v_ext, v_guest, v_currency, v_notes,
      'ota:' || p_provider || ':' || v_ext, p_hash, p_actor)
    returning id into v_reservation;
  for v_item in select value from jsonb_array_elements(p_items) loop
    insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
      values (p_property_id, v_reservation, (v_item->>'room_type_id')::uuid, (v_item->>'arrival')::date,
        (v_item->>'departure')::date, (v_item->>'adults')::integer, (v_item->>'children')::integer)
      returning id into v_stay;
    -- Type-level allocation; staff assign a physical room as for any reservation.
    insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
      values (p_property_id, v_stay, null, daterange((v_item->>'arrival')::date, (v_item->>'departure')::date, '[)'), p_actor);
  end loop;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, p_actor, 'reservation.channel_created', 'reservation', v_reservation,
      jsonb_build_object('code', v_code, 'provider', p_provider, 'external_reservation_id', v_ext,
        'version', p_event->'version', 'after', private.reservation_snapshot(v_reservation)));
  return jsonb_build_object('reservation_id', v_reservation, 'code', v_code);
end;
$$;

-- Full-state modification of a pending/confirmed channel reservation. Unchanged room
-- types/dates keep their stay items (and physical assignments); only occupancy is updated.
create function private.ota_apply_items(p_property_id uuid, p_reservation_id uuid, p_items jsonb, p_actor uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_cur jsonb; v_new jsonb; v_item jsonb; v_stay uuid;
begin
  select coalesce(jsonb_agg(jsonb_build_array(room_type_id::text, arrival::text, departure::text)
      order by room_type_id::text, arrival::text, departure::text, id::text), '[]'::jsonb) into v_cur
    from public.stay_items where reservation_id = p_reservation_id and removed_at is null;
  select coalesce(jsonb_agg(jsonb_build_array(value->>'room_type_id', value->>'arrival', value->>'departure')
      order by value->>'room_type_id', value->>'arrival', value->>'departure'), '[]'::jsonb) into v_new
    from jsonb_array_elements(p_items);
  if v_cur = v_new then
    with cur as (
      select id, row_number() over (order by room_type_id::text, arrival::text, departure::text, id::text) n
      from public.stay_items where reservation_id = p_reservation_id and removed_at is null
    ), nw as (
      select value v, row_number() over (order by value->>'room_type_id', value->>'arrival', value->>'departure',
        value->>'adults', value->>'children') n from jsonb_array_elements(p_items)
    )
    update public.stay_items s set adults = (nw.v->>'adults')::integer, children = (nw.v->>'children')::integer
      from cur join nw using (n) where s.id = cur.id;
    return false;
  end if;
  update public.room_assignments set released_at = now() where released_at is null
    and stay_item_id in (select id from public.stay_items where reservation_id = p_reservation_id);
  update public.stay_items set removed_at = now() where reservation_id = p_reservation_id and removed_at is null;
  for v_item in select value from jsonb_array_elements(p_items) loop
    insert into public.stay_items (property_id, reservation_id, room_type_id, arrival, departure, adults, children)
      values (p_property_id, p_reservation_id, (v_item->>'room_type_id')::uuid, (v_item->>'arrival')::date,
        (v_item->>'departure')::date, (v_item->>'adults')::integer, (v_item->>'children')::integer)
      returning id into v_stay;
    insert into public.room_assignments (property_id, stay_item_id, room_id, nights, created_by)
      values (p_property_id, v_stay, null, daterange((v_item->>'arrival')::date, (v_item->>'departure')::date, '[)'), p_actor);
  end loop;
  return true;
end;
$$;

-- Upserts the single open conflict of an external reservation (latest event wins).
create function private.ota_conflict(p_property_id uuid, p_provider text, p_ext text, p_kind text,
  p_version bigint, p_event jsonb, p_detail jsonb, p_reservation_id uuid, p_actor uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.ota_reservation_conflicts (property_id, provider, external_reservation_id, kind,
      external_version, event, detail, reservation_id)
    values (p_property_id, p_provider, p_ext, p_kind, p_version, p_event, coalesce(p_detail, '{}'::jsonb), p_reservation_id)
  on conflict (property_id, provider, external_reservation_id) where status = 'open' do update set
    kind = excluded.kind, external_version = excluded.external_version, event = excluded.event,
    detail = excluded.detail, reservation_id = coalesce(excluded.reservation_id, public.ota_reservation_conflicts.reservation_id),
    occurrences = public.ota_reservation_conflicts.occurrences + 1, updated_at = now()
  returning id into v_id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, p_actor, 'channel.reservation_conflict', 'ota_reservation_conflict', v_id,
      jsonb_build_object('provider', p_provider, 'external_reservation_id', p_ext, 'kind', p_kind,
        'version', p_version, 'detail', p_detail));
  return v_id;
end;
$$;

-- Provider-specific step after a channel booking is created (P15 replaces it for Expedia).
create function private.ota_after_reservation_created(p_property_id uuid, p_provider text,
  p_reservation_id uuid, p_code text, p_external_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  -- Booking.com: retrieval acknowledgement is done by the adapter after the event is durably
  -- stored in the P13 inbox; nothing else is sent back.
  return;
end;
$$;

-- Core of reservation ingest. p_event (adapter-normalized, see src/modules/channels/ota/types.ts):
--   {externalReservationId, version (integer), status: new|modified|cancelled,
--    guest:{fullName,email?,phone?}, rooms:[...], totalMinor?, currency?, notes?}
-- new/modified carry the FULL current state. Outcomes: created | modified | unchanged | stale
-- | cancelled | already_cancelled | cancel_resolved | conflict. Replays (same key) return the
-- stored result with replayed=true; the same key with a different event is PT409.
create function private.ota_ingest_core(p_property_id uuid, p_provider text, p_key text, p_event jsonb,
  p_force boolean, p_actor uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_prev public.ota_reservation_events%rowtype; v_link public.ota_reservation_links%rowtype;
  v_res public.reservations%rowtype;
  v_ext text := btrim(p_event->>'externalReservationId'); v_status text := p_event->>'status';
  v_version bigint; v_items jsonb; v_outcome text; v_reservation uuid; v_conflict uuid;
  v_created jsonb; v_msg text; v_detail text; v_before jsonb; v_result jsonb; v_total bigint; v_currency text;
begin
  perform private.ota_require_provider(p_provider);
  if p_key is null or length(p_key) not between 8 and 1200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  if jsonb_typeof(p_event) is distinct from 'object' or v_ext is null or length(v_ext) not between 1 and 100
     or v_status is null or v_status not in ('new', 'modified', 'cancelled')
     or coalesce(p_event->>'version', '') !~ '^\d{1,18}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid'; end if;
  v_version := (p_event->>'version')::bigint;
  if coalesce(p_event->>'totalMinor', '') ~ '^-?\d{1,18}$' and coalesce(p_event->>'currency', '') ~ '^[A-Z]{3}$' then
    v_total := (p_event->>'totalMinor')::bigint; v_currency := p_event->>'currency';
  end if;

  -- Business lock first: serializes every reservation/inventory writer of the property.
  perform private.lock_inventory(p_property_id);
  v_hash := md5(p_event::text);
  select * into v_prev from public.ota_reservation_events
    where property_id = p_property_id and provider = p_provider and idempotency_key = p_key;
  if found then
    if v_prev.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_prev.result || '{"replayed":true}'::jsonb;
  end if;

  select * into v_link from public.ota_reservation_links
    where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext for update;

  if v_link.reservation_id is not null
     and (v_version < v_link.external_version or (v_version = v_link.external_version and not p_force)) then
    -- Out-of-order or repeated delivery of an older/same provider version: nothing changes.
    v_outcome := case when v_version < v_link.external_version then 'stale' else 'unchanged' end;
    v_reservation := v_link.reservation_id;

  elsif v_status = 'cancelled' then
    if v_link.reservation_id is null then
      update public.ota_reservation_conflicts set status = 'resolved', resolution = 'cancelled_by_provider',
          resolved_at = now(), resolved_by = p_actor, updated_at = now()
        where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext
          and status = 'open'
        returning id into v_conflict;
      if v_conflict is not null then
        v_outcome := 'cancel_resolved';
      else
        v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext, 'unknown_cancellation', v_version,
          p_event, '{}'::jsonb, null, p_actor);
        v_outcome := 'conflict';
      end if;
    else
      select * into v_res from public.reservations where id = v_link.reservation_id for update;
      v_reservation := v_res.id;
      if v_res.status = 'cancelled' then
        v_outcome := 'already_cancelled';
      elsif v_res.status in ('pending', 'confirmed') then
        v_before := private.reservation_snapshot(v_res.id);
        update public.room_assignments set released_at = now() where released_at is null
          and stay_item_id in (select id from public.stay_items where reservation_id = v_res.id);
        update public.reservations set status = 'cancelled', revision = revision + 1, updated_at = now()
          where id = v_res.id;
        perform private.reconcile_inventory(p_property_id);
        -- A cancellation never authorizes a refund: no finance entry is created here.
        insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
          values (p_property_id, p_actor, 'reservation.channel_cancelled', 'reservation', v_res.id,
            jsonb_build_object('provider', p_provider, 'external_reservation_id', v_ext, 'version', v_version,
              'before', v_before, 'after', private.reservation_snapshot(v_res.id)));
        v_outcome := 'cancelled';
      else
        v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext, 'stay_in_progress', v_version,
          p_event, jsonb_build_object('reservation_status', v_res.status), v_res.id, p_actor);
        v_outcome := 'conflict';
      end if;
    end if;

  else
    begin
      v_items := private.ota_resolve_items(p_property_id, p_provider, p_event->'rooms');
    exception when sqlstate 'PT422' then
      get stacked diagnostics v_detail = pg_exception_detail;
      v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext,
        case when v_detail = 'unmapped_product' then 'unmapped_product' else 'invalid_reservation' end,
        v_version, p_event, jsonb_build_object('code', v_detail), v_link.reservation_id, p_actor);
      v_outcome := 'conflict';
    end;

    if v_outcome is null and v_link.reservation_id is null then
      begin
        v_created := private.ota_create_reservation(p_property_id, p_provider, p_event, v_items, v_hash, p_actor);
        perform private.reconcile_inventory(p_property_id);
        v_reservation := (v_created->>'reservation_id')::uuid;
        insert into public.ota_reservation_links (property_id, provider, external_reservation_id, reservation_id,
            external_version, external_status, reported_total_minor, reported_currency)
          values (p_property_id, p_provider, v_ext, v_reservation, v_version, v_status, v_total, v_currency);
        perform private.ota_after_reservation_created(p_property_id, p_provider, v_reservation,
          v_created->>'code', v_ext);
        v_outcome := 'created';
      exception when sqlstate 'PT409' or sqlstate 'PT422' then
        -- The subtransaction is rolled back: no partial reservation, no inventory consumed.
        get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
        v_reservation := null;
        v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext,
          case when v_msg in ('inventory_unavailable', 'room_unavailable') then 'overbooking' else 'invalid_reservation' end,
          v_version, p_event, jsonb_build_object('code', case when v_msg = 'validation_failed' then v_detail else v_msg end,
            'shortage', case when v_msg = 'inventory_unavailable' then v_detail end), null, p_actor);
        v_outcome := 'conflict';
      end;
    elsif v_outcome is null then
      select * into v_res from public.reservations where id = v_link.reservation_id for update;
      v_reservation := v_res.id;
      if v_res.status = 'cancelled' then
        v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext, 'modified_after_cancel', v_version,
          p_event, '{}'::jsonb, v_res.id, p_actor);
        v_outcome := 'conflict';
      elsif v_res.status not in ('pending', 'confirmed') then
        v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext, 'stay_in_progress', v_version,
          p_event, jsonb_build_object('reservation_status', v_res.status), v_res.id, p_actor);
        v_outcome := 'conflict';
      else
        begin
          v_before := private.reservation_snapshot(v_res.id);
          perform private.ota_apply_items(p_property_id, v_res.id, v_items, p_actor);
          perform private.reconcile_inventory(p_property_id);
          update public.reservations set revision = revision + 1, updated_at = now(),
              notes = coalesce(left(nullif(btrim(p_event->>'notes'), ''), 4000), notes)
            where id = v_res.id;
          insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
            values (p_property_id, p_actor, 'reservation.channel_modified', 'reservation', v_res.id,
              jsonb_build_object('provider', p_provider, 'external_reservation_id', v_ext, 'version', v_version,
                'before', v_before, 'after', private.reservation_snapshot(v_res.id)));
          v_outcome := 'modified';
        exception when sqlstate 'PT409' then
          -- The reservation stays exactly as it was; the provider's newer state is retained.
          get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
          v_conflict := private.ota_conflict(p_property_id, p_provider, v_ext, 'overbooking', v_version, p_event,
            jsonb_build_object('code', v_msg, 'shortage', case when v_msg = 'inventory_unavailable' then v_detail end,
              'on', 'modification'), v_res.id, p_actor);
          v_outcome := 'conflict';
        end;
      end if;
    end if;
  end if;

  if v_outcome in ('modified', 'cancelled', 'already_cancelled') then
    update public.ota_reservation_links set external_version = greatest(external_version, v_version),
        external_status = v_status, reported_total_minor = coalesce(v_total, reported_total_minor),
        reported_currency = coalesce(v_currency, reported_currency), updated_at = now()
      where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext;
  end if;
  if v_outcome in ('created', 'modified', 'cancelled', 'already_cancelled') then
    update public.ota_reservation_conflicts set status = 'resolved', resolution = 'applied_later_event',
        resolved_at = now(), resolved_by = p_actor, updated_at = now()
      where property_id = p_property_id and provider = p_provider and external_reservation_id = v_ext
        and status = 'open';
  end if;

  v_result := jsonb_build_object('outcome', v_outcome, 'reservation_id', v_reservation, 'conflict_id', v_conflict,
    'external_reservation_id', v_ext, 'version', v_version);
  insert into public.ota_reservation_events (property_id, provider, idempotency_key, request_hash,
      external_reservation_id, external_version, event_status, outcome, reservation_id, conflict_id, result, actor_id)
    values (p_property_id, p_provider, p_key, v_hash, v_ext, v_version, v_status, v_outcome, v_reservation,
      v_conflict, v_result, p_actor);
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;

-- Worker inbound handler entry (service role). The account must be an enabled channel account
-- of this property (trusted configuration), never a value taken from the provider payload.
create function public.ota_ingest_reservation(p_property_id uuid, p_provider text, p_account_ref text,
  p_idempotency_key text, p_event jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.ota_require_account(p_property_id, p_provider, p_account_ref);
  return private.ota_ingest_core(p_property_id, p_provider, p_idempotency_key, p_event, false, null);
end;
$$;

-- Staff resolution of an open conflict: retry the retained provider event (after freeing
-- capacity or fixing a mapping) or dismiss it with a reason. Both audited.
create function public.ota_conflict_resolve(p_property_id uuid, p_conflict_id uuid, p_action text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text; v public.ota_reservation_conflicts%rowtype; v_result jsonb;
begin
  v_reason := private.ota_authorize(p_property_id, 'integrations.manage', p_reason);
  if p_action is null or p_action not in ('retry', 'dismiss') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'action_invalid'; end if;
  if p_action = 'retry' and not private.has_permission(p_property_id, 'reservations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  -- Same business lock as ingest, taken before the conflict row.
  perform private.lock_inventory(p_property_id);
  select * into v from public.ota_reservation_conflicts where id = p_conflict_id and property_id = p_property_id for update;
  if v.id is null then raise exception using errcode = 'PT404', message = 'conflict_not_found'; end if;
  if v.status <> 'open' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'conflict_not_open'; end if;
  if p_action = 'dismiss' then
    update public.ota_reservation_conflicts set status = 'dismissed', resolution = 'dismissed_by_staff',
        resolution_reason = v_reason, resolved_by = auth.uid(), resolved_at = now(), updated_at = now()
      where id = v.id;
    v_result := jsonb_build_object('outcome', 'dismissed', 'conflict_id', v.id);
  else
    v_result := private.ota_ingest_core(p_property_id, v.provider,
      'conflict-retry:' || v.id::text || ':' || v.occurrences::text || ':' || gen_random_uuid()::text,
      v.event, true, auth.uid());
    if v_result->>'outcome' in ('created', 'modified', 'cancelled', 'already_cancelled', 'cancel_resolved') then
      update public.ota_reservation_conflicts set resolution = 'retried_by_staff', resolution_reason = v_reason,
          resolved_by = auth.uid(), resolved_at = coalesce(resolved_at, now()), updated_at = now()
        where id = v.id and status = 'resolved';
    end if;
  end if;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, auth.uid(), 'channel.conflict_' || p_action, 'ota_reservation_conflict', v.id,
      jsonb_build_object('provider', v.provider, 'external_reservation_id', v.external_reservation_id,
        'result', v_result, 'reason', v_reason));
  return v_result;
end;
$$;

-- Poller bookkeeping (service role).
create function public.ota_record_pull(p_property_id uuid, p_provider text, p_ok boolean, p_code text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.ota_require_provider(p_provider);
  insert into public.ota_channel_settings (property_id, provider, last_pull_at, last_pull_ok_at, last_pull_code)
    values (p_property_id, p_provider, now(), case when p_ok then now() end, left(p_code, 64))
  on conflict (property_id, provider) do update set last_pull_at = now(),
    last_pull_ok_at = case when p_ok then now() else public.ota_channel_settings.last_pull_ok_at end,
    last_pull_code = left(p_code, 64), updated_at = now();
end;
$$;

-- ---------------------------------------------------------------------------
-- Messaging (P10/P11 conversation model)
-- ---------------------------------------------------------------------------
-- p_message: {externalConversationId, externalMessageId, externalReservationId?, body,
--             senderDisplay?, occurredAt?, attachments?}
-- Delivery dedupe is P10's (per channel source event key / external message id). A thread is
-- linked to a guest/stay ONLY through this property's own channel reservation lineage for the
-- provider's reservation id (trusted provider context), never through a sender address.
create function public.ota_ingest_message(p_property_id uuid, p_provider text, p_account_ref text,
  p_idempotency_key text, p_message jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_result jsonb; v_thread public.message_threads%rowtype; v_link public.ota_reservation_links%rowtype;
  v_guest uuid; v_occurred timestamptz;
begin
  perform private.ota_require_account(p_property_id, p_provider, p_account_ref);
  if jsonb_typeof(p_message) is distinct from 'object' or p_idempotency_key is null
     or length(p_idempotency_key) not between 8 and 1200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid'; end if;
  begin
    v_occurred := nullif(p_message->>'occurredAt', '')::timestamptz;
  exception when others then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'event_invalid';
  end;
  v_result := private.ingest_message_event(p_property_id, p_provider,
    'ota:' || p_provider || ':' || private.ota_sha256(p_idempotency_key),
    p_message->>'externalConversationId', nullif(p_message->>'externalMessageId', ''),
    coalesce(p_message->>'body', ''), p_message->>'senderDisplay', null,
    coalesce(p_message->'attachments', '[]'::jsonb), v_occurred);
  if not (v_result->>'replayed')::boolean and nullif(p_message->>'externalReservationId', '') is not null then
    select * into v_thread from public.message_threads where id = (v_result->>'thread_id')::uuid for update;
    select * into v_link from public.ota_reservation_links where property_id = p_property_id
      and provider = p_provider and external_reservation_id = p_message->>'externalReservationId';
    if v_thread.guest_id is null and v_link.reservation_id is not null then
      select primary_guest_id into v_guest from public.reservations where id = v_link.reservation_id;
      perform private.validate_thread_link(p_property_id, v_guest, v_link.reservation_id);
      update public.message_threads set guest_id = v_guest, reservation_id = v_link.reservation_id,
          revision = revision + 1, updated_at = now()
        where id = v_thread.id;
      v_result := v_result || jsonb_build_object('linked_reservation_id', v_link.reservation_id);
    end if;
  end if;
  return v_result;
end;
$$;

-- Explicit staff send on a Booking.com/Expedia conversation (mirrors P11 request_send). The
-- server calls this only when its provider runtime is configured; otherwise it uses the P10
-- path that records 'channel_unavailable'. Outcomes: 'queued' (message + job in one
-- transaction, draft 'sent') or 'channel_unavailable' (no enabled account for this property).
create function public.ota_message_send(p_property_id uuid, p_idempotency_key text, p_draft_id uuid,
  p_expected_revision integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hash text; v_request public.messaging_requests%rowtype; v_draft public.message_drafts%rowtype;
  v_thread public.message_threads%rowtype; v_account text; v_message uuid; v_normalized jsonb; v_job jsonb;
  v_job_id uuid; v_attempt bigint; v_result jsonb; v_ext_res text;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if not private.has_permission(p_property_id, 'messages.send') then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'idempotency_key_invalid'; end if;
  v_hash := md5(jsonb_build_object('action', 'ota_send', 'draft_id', p_draft_id,
    'expected_revision', p_expected_revision)::text);
  perform pg_advisory_xact_lock(hashtextextended('messaging-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.messaging_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;
  select * into v_draft from public.message_drafts where id = p_draft_id and property_id = p_property_id for update;
  if v_draft.id is null then raise exception using errcode = 'PT404', message = 'draft_not_found'; end if;
  if v_draft.status <> 'active' then
    raise exception using errcode = 'PT409',
      message = case when v_draft.status = 'sent' then 'draft_sent' else 'draft_discarded' end; end if;
  if p_expected_revision is null or p_expected_revision <> v_draft.revision then
    raise exception using errcode = 'PT409', message = 'stale_revision'; end if;
  select * into v_thread from public.message_threads where id = v_draft.thread_id for update;
  if not private.ota_provider_known(v_thread.channel) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_invalid'; end if;
  -- OTA messaging replies inside a provider conversation; PosadaOS cannot open one (assumed).
  if v_thread.external_conversation_id is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'ota_conversation_required'; end if;
  v_account := private.ota_enabled_account(p_property_id, v_thread.channel);

  if v_account is null then
    insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome, actor_id)
      values (p_property_id, v_thread.id, v_draft.id, v_draft.revision, v_thread.channel, 'channel_unavailable', auth.uid())
      returning id into v_attempt;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.send_unavailable', 'message_draft', v_draft.id,
        jsonb_build_object('thread_id', v_thread.id, 'channel', v_thread.channel, 'attempt_id', v_attempt));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision,
      'outcome', 'channel_unavailable', 'channel', v_thread.channel, 'attempt_id', v_attempt);
  else
    select l.external_reservation_id into v_ext_res from public.ota_reservation_links l
      where l.reservation_id = v_thread.reservation_id and l.property_id = p_property_id and l.provider = v_thread.channel;
    v_message := gen_random_uuid();
    insert into public.messages (id, property_id, thread_id, channel, direction, body, sender_display,
        source_event_key, source_event_hash, delivery_state, sent_by)
      values (v_message, p_property_id, v_thread.id, v_thread.channel, 'outbound', v_draft.body,
        (select left(p.name, 200) from public.properties p where p.id = p_property_id),
        'outbox:' || v_thread.channel || ':' || v_message::text,
        md5(jsonb_build_object('draft', v_draft.id, 'revision', v_draft.revision)::text), 'queued', auth.uid());
    v_normalized := jsonb_build_object('messageId', v_message, 'threadId', v_thread.id,
      'hotelId', v_account, 'conversationId', v_thread.external_conversation_id,
      'externalReservationId', v_ext_res, 'body', v_draft.body);
    v_job := private.channel_enqueue(jsonb_build_object(
      'property_id', p_property_id, 'direction', 'outbound', 'provider', v_thread.channel,
      'account_ref', v_account, 'kind', 'message.send',
      'dedupe_key', 'outbox:v1:' || v_thread.channel || ':' || v_account || ':message:' || v_message::text,
      'payload_version', 1, 'payload_hash', private.ota_sha256(v_normalized::text),
      'normalized', v_normalized, 'correlation_id', v_message::text, 'causation_id', v_draft.id::text,
      -- No provider idempotency key is documented for OTA messages: unknown outcomes reconcile.
      'retry_safety', 'reconcile_first', 'max_attempts', 8));
    if v_job->>'status' <> 'inserted' then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    v_job_id := (v_job->>'job_id')::uuid;
    update public.messages set channel_job_id = v_job_id where id = v_message;
    update public.message_drafts set status = 'sent', revision = revision + 1, updated_by = auth.uid(),
      updated_at = now() where id = v_draft.id returning * into v_draft;
    update public.message_threads set last_message_at = greatest(coalesce(last_message_at, '-infinity'), now()),
      updated_at = now() where id = v_thread.id;
    insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome,
        actor_id, message_id)
      values (p_property_id, v_thread.id, v_draft.id, v_draft.revision - 1, v_thread.channel, 'queued', auth.uid(), v_message)
      returning id into v_attempt;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'messaging.send_queued', 'message', v_message,
        jsonb_build_object('thread_id', v_thread.id, 'channel', v_thread.channel, 'attempt_id', v_attempt,
          'draft_id', v_draft.id, 'channel_job_id', v_job_id));
    v_result := jsonb_build_object('thread_id', v_thread.id, 'draft_id', v_draft.id, 'revision', v_draft.revision,
      'outcome', 'queued', 'channel', v_thread.channel, 'attempt_id', v_attempt, 'message_id', v_message);
  end if;
  insert into public.messaging_requests (property_id, idempotency_key, request_hash, result, actor_id)
    values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;

-- Job state -> OTA message delivery state (same pattern and lock-order argument as P11).
create function private.ota_sync_message_delivery() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.messages m set
    delivery_state = case
      when new.state = 'succeeded' then 'sent'
      when new.state in ('failed', 'exhausted') then 'failed'
      else 'queued' end,
    external_message_id = case when new.state = 'succeeded' and new.external_ref is not null
      then left(new.external_ref, 300) else m.external_message_id end,
    error_code = case
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(coalesce(new.last_error_code, new.park_reason, new.state), 100) end,
    error_detail = case
      when new.state in ('succeeded', 'pending', 'leased') then null
      else left(new.last_error_message, 1000) end,
    provider_occurred_at = case when new.state = 'succeeded' then coalesce(new.completed_at, now())
      else m.provider_occurred_at end
  where m.channel_job_id = new.id and m.direction = 'outbound';
  return null;
end;
$$;
create trigger channel_jobs_ota_message_delivery after update of state on public.channel_jobs
  for each row when (new.provider in ('booking', 'expedia') and new.kind = 'message.send'
    and old.state is distinct from new.state)
  execute function private.ota_sync_message_delivery();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function private.ota_provider_known(text), private.ota_authorize(uuid, text, text),
  private.ota_require_provider(text), private.ota_require_account(uuid, text, text),
  private.ota_enabled_account(uuid, text), private.ota_sha256(text),
  private.ota_inventory_nights(uuid, uuid, date, integer), private.ota_rate_nights(uuid, uuid, date, integer),
  private.ota_restriction_nights(uuid, uuid, date, integer), private.ota_resolve_items(uuid, text, jsonb),
  private.ota_create_reservation(uuid, text, jsonb, jsonb, text, uuid),
  private.ota_apply_items(uuid, uuid, jsonb, uuid),
  private.ota_conflict(uuid, text, text, text, bigint, jsonb, jsonb, uuid, uuid),
  private.ota_after_reservation_created(uuid, text, uuid, text, text),
  private.ota_ingest_core(uuid, text, text, jsonb, boolean, uuid),
  private.ota_sync_message_delivery()
  from public, anon, authenticated;
-- Worker-only entry points (trusted integration infrastructure).
revoke all on function public.ota_ari_plan(uuid), public.ota_ingest_reservation(uuid, text, text, text, jsonb),
  public.ota_ingest_message(uuid, text, text, text, jsonb), public.ota_record_pull(uuid, text, boolean, text)
  from public, anon, authenticated;
grant execute on function public.ota_ari_plan(uuid), public.ota_ingest_reservation(uuid, text, text, text, jsonb),
  public.ota_ingest_message(uuid, text, text, text, jsonb), public.ota_record_pull(uuid, text, boolean, text)
  to service_role;
-- Staff entry points (each rechecks its permission).
revoke all on function public.ota_account_configure(uuid, text, text, boolean, text, integer, text),
  public.ota_mapping_set(uuid, text, uuid, uuid, text, text, text), public.ota_mapping_remove(uuid, uuid, text),
  public.ota_ari_request_full_sync(uuid, text, text), public.ota_conflict_resolve(uuid, uuid, text, text),
  public.ota_message_send(uuid, text, uuid, integer)
  from public, anon;
grant execute on function public.ota_account_configure(uuid, text, text, boolean, text, integer, text),
  public.ota_mapping_set(uuid, text, uuid, uuid, text, text, text), public.ota_mapping_remove(uuid, uuid, text),
  public.ota_ari_request_full_sync(uuid, text, text), public.ota_conflict_resolve(uuid, uuid, text, text),
  public.ota_message_send(uuid, text, uuid, integer)
  to authenticated;
