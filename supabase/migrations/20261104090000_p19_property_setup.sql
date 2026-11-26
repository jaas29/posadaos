-- P19: owner-facing property configuration and staff provisioning (A20, A17).
-- Delegated single migration. Appends only; earlier migrations are untouched.
--
--   * properties gains check-in/check-out times (local wall-clock, property time zone).
--   * public.property_create: an existing owner (holder of property.configure somewhere)
--     creates a NEW property and becomes its owner. Nothing about another property changes.
--   * public.property_configure: profile, enabled currencies, room types, rooms, assistant
--     hotel facts (property.configure) and e-mail/WhatsApp channel accounts
--     (integrations.manage). Channel accounts hold NON-SECRET identity only; transport secrets
--     stay in server environment. Booking.com/Expedia accounts are configured ONLY through
--     P14's public.ota_account_configure (/canales), which also keeps their OTA settings.
--   * public.property_staff / public.property_staff_mutate: list, provision (create a login
--     or attach an existing user) and deactivate/reactivate memberships (memberships.manage).
--     Revocation is the existing memberships.active flag that every RLS helper and SQL
--     function already checks, so a retained session loses access on its next request.
--
-- Rooms keep using the P02 room triggers (inventory lock + reconcile), so deactivating a room
-- that still has future assignments or would oversell a night is refused (PT409).
-- Error contract as P01: PT401/PT403/PT404 message=code; PT422 detail=reason.

alter table public.properties
  add column check_in_time time not null default '15:00',
  add column check_out_time time not null default '11:00',
  add column updated_at timestamptz not null default now();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create function private.config_authorize(p_property_id uuid, p_permission text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then
    raise exception using errcode = 'PT401', message = 'not_authenticated';
  end if;
  if not private.has_permission(p_property_id, p_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
end;
$$;

create function private.config_text(p_value text, p_min integer, p_max integer, p_detail text)
returns text language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(p_value), '');
begin
  if v is null and p_min = 0 then return null; end if;
  if v is null or length(v) < p_min or length(v) > p_max then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = p_detail;
  end if;
  return v;
end;
$$;

create function private.config_timezone(p_value text) returns text
language plpgsql stable set search_path = '' as $$
begin
  if p_value is null or not exists (select 1 from pg_catalog.pg_timezone_names where name = p_value)
     or p_value !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'timezone_invalid';
  end if;
  return p_value;
end;
$$;

create function private.config_time(p_value text, p_detail text) returns time
language plpgsql stable set search_path = '' as $$
begin
  if p_value is null or p_value !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = p_detail;
  end if;
  return p_value::time;
end;
$$;

create function private.config_currency(p_value text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or p_value !~ '^[A-Z]{3}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_invalid';
  end if;
  return p_value;
end;
$$;

create function private.config_scale(p_value text) returns integer
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or p_value !~ '^[0-3]$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'scale_invalid';
  end if;
  return p_value::integer;
end;
$$;

create function private.config_audit(p_property_id uuid, p_action text, p_type text, p_id uuid, p_details jsonb)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, (select auth.uid()), p_action, p_type, p_id, coalesce(p_details, '{}'::jsonb));
$$;

-- One hotel fact as stored in assistant_settings.hotel_facts (mirrors the application zod
-- schema in src/modules/assistant/hotel-facts.ts).
create function private.config_hotel_fact(p_fact jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_en text;
begin
  if jsonb_typeof(p_fact) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'fact_invalid';
  end if;
  if coalesce(p_fact->>'key', '') !~ '^[a-z0-9_]{2,40}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'fact_key_invalid';
  end if;
  if coalesce(p_fact->>'topic', '') not in ('checkin', 'checkout', 'parking', 'pets', 'breakfast',
      'wifi', 'tours', 'transport', 'cancellation', 'payment', 'location', 'children',
      'complaints', 'other') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'fact_topic_invalid';
  end if;
  v_en := private.config_text(p_fact->>'en', 0, 1000, 'fact_en_invalid');
  return jsonb_strip_nulls(jsonb_build_object(
    'key', p_fact->>'key',
    'topic', p_fact->>'topic',
    'label', private.config_text(p_fact->>'label', 1, 120, 'fact_label_invalid'),
    'es', private.config_text(p_fact->>'es', 1, 1000, 'fact_es_invalid'),
    'en', v_en));
end;
$$;

revoke all on function private.config_authorize(uuid, text) from public;
revoke all on function private.config_audit(uuid, text, text, uuid, jsonb) from public;

-- ---------------------------------------------------------------------------
-- property_create: an owner sets up another property and becomes its owner.
--   payload {slug, name, timezone, default_currency, minor_unit_scale, check_in_time,
--            check_out_time, owner_display_name, is_fixture?}
-- ---------------------------------------------------------------------------

create function public.property_create(p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_id uuid;
  v_slug text;
  v_currency text;
  v_fixture boolean;
begin
  if v_actor is null then
    raise exception using errcode = 'PT401', message = 'not_authenticated';
  end if;
  -- Only someone who already configures a property (an owner) may create another one.
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_actor and m.active
      and private.has_permission(m.property_id, 'property.configure')
  ) then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
  end if;

  v_slug := lower(btrim(coalesce(p_payload->>'slug', '')));
  if v_slug !~ '^[a-z0-9-]{2,64}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'slug_invalid';
  end if;
  if exists (select 1 from public.properties where slug = v_slug) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'slug_taken';
  end if;
  v_currency := private.config_currency(p_payload->>'default_currency');
  v_fixture := coalesce((p_payload->>'is_fixture')::boolean, false);

  insert into public.properties (slug, name, timezone, default_currency, is_fixture,
    check_in_time, check_out_time)
  values (
    v_slug,
    private.config_text(p_payload->>'name', 1, 200, 'name_invalid'),
    private.config_timezone(p_payload->>'timezone'),
    v_currency,
    v_fixture,
    private.config_time(coalesce(p_payload->>'check_in_time', '15:00'), 'check_in_invalid'),
    private.config_time(coalesce(p_payload->>'check_out_time', '11:00'), 'check_out_invalid')
  ) returning id into v_id;

  insert into public.finance_currencies (property_id, currency, minor_unit_scale)
  values (v_id, v_currency, private.config_scale(coalesce(p_payload->>'minor_unit_scale', '2')));

  insert into public.memberships (property_id, user_id, role, display_name)
  values (v_id, v_actor, 'owner',
    private.config_text(p_payload->>'owner_display_name', 1, 120, 'display_name_invalid'));

  -- No hotel facts yet: the assistant reports them as unknown until the owner adds them.
  -- The deterministic demonstration provider is only ever allowed for fictional properties.
  insert into public.assistant_settings (property_id, hotel_facts, fixture_provider)
  values (v_id, '[]'::jsonb, v_fixture);

  perform private.config_audit(v_id, 'property.created', 'property', v_id,
    jsonb_build_object('slug', v_slug, 'is_fixture', v_fixture));
  return jsonb_build_object('property_id', v_id, 'slug', v_slug);
exception when invalid_text_representation then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

-- ---------------------------------------------------------------------------
-- property_configure(property, action, payload)
--   update_profile      {name, timezone, default_currency, check_in_time, check_out_time}
--   set_currency        {currency, minor_unit_scale}
--   remove_currency     {currency}
--   save_room_type      {id?, code, name, max_occupancy, sort_order?, active?}
--   save_room           {id?, room_type_id, code, name, sort_order?, active?}
--   save_hotel_fact     {key, topic, label, es, en?}      (upsert by key)
--   remove_hotel_fact   {key}
--   save_channel_account {id?, channel, provider, account_ref, address?, enabled?}
--                        channel email|whatsapp only; booking/expedia -> channel_managed_by_ota
-- All but save_channel_account need property.configure; channel accounts need
-- integrations.manage. Every change writes an audit event.
-- ---------------------------------------------------------------------------

create function public.property_configure(p_property_id uuid, p_action text, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_property public.properties%rowtype;
  v_id uuid;
  v_currency text;
  v_scale integer;
  v_tz text;
  v_code text;
  v_type public.room_types%rowtype;
  v_room public.rooms%rowtype;
  v_fact jsonb;
  v_facts jsonb;
  v_channel text;
  v_provider text;
  v_ref text;
  v_address text;
  v_enabled boolean;
  v_active boolean;
begin
  if p_action is null or p_action not in ('update_profile', 'set_currency', 'remove_currency',
      'save_room_type', 'save_room', 'save_hotel_fact', 'remove_hotel_fact', 'save_channel_account')
     or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
  end if;
  perform private.config_authorize(p_property_id,
    case when p_action = 'save_channel_account' then 'integrations.manage' else 'property.configure' end);

  select * into v_property from public.properties where id = p_property_id for update;
  if not found then
    raise exception using errcode = 'PT404', message = 'property_not_found';
  end if;

  if p_action = 'update_profile' then
    v_tz := private.config_timezone(p_payload->>'timezone');
    -- Hotel nights are local dates; moving a property with bookings to another zone would
    -- silently change which night "today" is. Refuse instead of reinterpreting history.
    if v_tz <> v_property.timezone
       and exists (select 1 from public.reservations where property_id = p_property_id) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'timezone_locked';
    end if;
    v_currency := private.config_currency(p_payload->>'default_currency');
    if not exists (select 1 from public.finance_currencies
        where property_id = p_property_id and currency = v_currency) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_not_configured';
    end if;
    update public.properties set
      name = private.config_text(p_payload->>'name', 1, 200, 'name_invalid'),
      timezone = v_tz,
      default_currency = v_currency,
      check_in_time = private.config_time(p_payload->>'check_in_time', 'check_in_invalid'),
      check_out_time = private.config_time(p_payload->>'check_out_time', 'check_out_invalid'),
      updated_at = now()
    where id = p_property_id;
    v_id := p_property_id;
    perform private.config_audit(p_property_id, 'property.profile_updated', 'property', v_id,
      jsonb_build_object('timezone', v_tz, 'default_currency', v_currency));

  elsif p_action = 'set_currency' then
    v_currency := private.config_currency(p_payload->>'currency');
    v_scale := private.config_scale(p_payload->>'minor_unit_scale');
    -- Amounts are stored as integer minor units; changing the scale of a currency already
    -- used in the ledger or a catalog would rescale history.
    if exists (select 1 from public.finance_currencies
        where property_id = p_property_id and currency = v_currency and minor_unit_scale <> v_scale)
       and (exists (select 1 from public.financial_entries where property_id = p_property_id and currency = v_currency)
         or exists (select 1 from public.folios where property_id = p_property_id and currency = v_currency)
         or exists (select 1 from public.experience_items where property_id = p_property_id and currency = v_currency)) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_in_use';
    end if;
    insert into public.finance_currencies (property_id, currency, minor_unit_scale)
    values (p_property_id, v_currency, v_scale)
    on conflict (property_id, currency) do update set minor_unit_scale = excluded.minor_unit_scale;
    perform private.config_audit(p_property_id, 'property.currency_set', 'property', p_property_id,
      jsonb_build_object('currency', v_currency, 'minor_unit_scale', v_scale));

  elsif p_action = 'remove_currency' then
    v_currency := private.config_currency(p_payload->>'currency');
    if v_currency = v_property.default_currency then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_is_default';
    end if;
    if exists (select 1 from public.financial_entries where property_id = p_property_id and currency = v_currency)
       or exists (select 1 from public.folios where property_id = p_property_id and currency = v_currency)
       or exists (select 1 from public.experience_items where property_id = p_property_id and currency = v_currency) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_in_use';
    end if;
    delete from public.finance_currencies where property_id = p_property_id and currency = v_currency;
    if not found then
      raise exception using errcode = 'PT404', message = 'currency_not_found';
    end if;
    perform private.config_audit(p_property_id, 'property.currency_removed', 'property', p_property_id,
      jsonb_build_object('currency', v_currency));

  elsif p_action = 'save_room_type' then
    v_code := upper(btrim(coalesce(p_payload->>'code', '')));
    if v_code !~ '^[A-Z0-9_-]{1,16}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_code_invalid';
    end if;
    if coalesce(p_payload->>'max_occupancy', '') !~ '^[0-9]{1,2}$'
       or (p_payload->>'max_occupancy')::integer not between 1 and 20 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'max_occupancy_invalid';
    end if;
    v_active := coalesce((p_payload->>'active')::boolean, true);
    if nullif(p_payload->>'id', '') is null then
      if exists (select 1 from public.room_types where property_id = p_property_id and code = v_code) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_code_taken';
      end if;
      insert into public.room_types (property_id, code, name, max_occupancy, sort_order, active)
      values (p_property_id, v_code,
        private.config_text(p_payload->>'name', 1, 120, 'room_type_name_invalid'),
        (p_payload->>'max_occupancy')::integer,
        coalesce((p_payload->>'sort_order')::integer, 0), v_active)
      returning * into v_type;
    else
      select * into v_type from public.room_types
        where id = (p_payload->>'id')::uuid and property_id = p_property_id for update;
      if not found then
        raise exception using errcode = 'PT404', message = 'room_type_not_found';
      end if;
      if exists (select 1 from public.room_types where property_id = p_property_id
          and code = v_code and id <> v_type.id) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_code_taken';
      end if;
      if not v_active and exists (select 1 from public.rooms where room_type_id = v_type.id and active) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_has_active_rooms';
      end if;
      update public.room_types set code = v_code,
        name = private.config_text(p_payload->>'name', 1, 120, 'room_type_name_invalid'),
        max_occupancy = (p_payload->>'max_occupancy')::integer,
        sort_order = coalesce((p_payload->>'sort_order')::integer, v_type.sort_order),
        active = v_active
      where id = v_type.id returning * into v_type;
    end if;
    v_id := v_type.id;
    perform private.config_audit(p_property_id, 'property.room_type_saved', 'room_type', v_id,
      jsonb_build_object('code', v_type.code, 'max_occupancy', v_type.max_occupancy, 'active', v_type.active));

  elsif p_action = 'save_room' then
    v_code := btrim(coalesce(p_payload->>'code', ''));
    if length(v_code) not between 1 and 16 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_code_invalid';
    end if;
    v_active := coalesce((p_payload->>'active')::boolean, true);
    if nullif(p_payload->>'id', '') is null then
      if not exists (select 1 from public.room_types where id = (p_payload->>'room_type_id')::uuid
          and property_id = p_property_id and active) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_type_invalid';
      end if;
      if exists (select 1 from public.rooms where property_id = p_property_id and code = v_code) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_code_taken';
      end if;
      -- The P02 room triggers take the inventory lock and reconcile counters.
      insert into public.rooms (property_id, room_type_id, code, name, sort_order, active)
      values (p_property_id, (p_payload->>'room_type_id')::uuid, v_code,
        private.config_text(p_payload->>'name', 1, 120, 'room_name_invalid'),
        coalesce((p_payload->>'sort_order')::integer, 0), v_active)
      returning * into v_room;
    else
      select * into v_room from public.rooms
        where id = (p_payload->>'id')::uuid and property_id = p_property_id;
      if not found then
        raise exception using errcode = 'PT404', message = 'room_not_found';
      end if;
      if exists (select 1 from public.rooms where property_id = p_property_id
          and code = v_code and id <> v_room.id) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'room_code_taken';
      end if;
      update public.rooms set code = v_code,
        name = private.config_text(p_payload->>'name', 1, 120, 'room_name_invalid'),
        sort_order = coalesce((p_payload->>'sort_order')::integer, v_room.sort_order),
        active = v_active
      where id = v_room.id returning * into v_room;
    end if;
    v_id := v_room.id;
    perform private.config_audit(p_property_id, 'property.room_saved', 'room', v_id,
      jsonb_build_object('code', v_room.code, 'room_type_id', v_room.room_type_id, 'active', v_room.active));

  elsif p_action in ('save_hotel_fact', 'remove_hotel_fact') then
    insert into public.assistant_settings (property_id) values (p_property_id)
      on conflict (property_id) do nothing;
    select hotel_facts into v_facts from public.assistant_settings
      where property_id = p_property_id for update;
    if p_action = 'save_hotel_fact' then
      v_fact := private.config_hotel_fact(p_payload);
      if exists (select 1 from jsonb_array_elements(v_facts) e where e->>'key' = v_fact->>'key') then
        select jsonb_agg(case when e->>'key' = v_fact->>'key' then v_fact else e end order by n)
          into v_facts from jsonb_array_elements(v_facts) with ordinality as t(e, n);
      else
        if jsonb_array_length(v_facts) >= 100 then
          raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'facts_limit';
        end if;
        v_facts := v_facts || jsonb_build_array(v_fact);
      end if;
    else
      if not exists (select 1 from jsonb_array_elements(v_facts) e where e->>'key' = p_payload->>'key') then
        raise exception using errcode = 'PT404', message = 'fact_not_found';
      end if;
      select coalesce(jsonb_agg(e order by n), '[]'::jsonb) into v_facts
        from jsonb_array_elements(v_facts) with ordinality as t(e, n) where e->>'key' <> p_payload->>'key';
    end if;
    update public.assistant_settings set hotel_facts = v_facts, updated_at = now()
      where property_id = p_property_id;
    perform private.config_audit(p_property_id, 'property.' || p_action, 'assistant_settings',
      p_property_id, jsonb_build_object('key', p_payload->>'key'));

  elsif p_action = 'save_channel_account' then
    v_channel := p_payload->>'channel';
    if v_channel in ('booking', 'expedia') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_managed_by_ota';
    end if;
    if v_channel is null or v_channel not in ('email', 'whatsapp') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_invalid';
    end if;
    v_provider := lower(private.config_text(p_payload->>'provider', 1, 64, 'provider_invalid'));
    v_ref := btrim(coalesce(p_payload->>'account_ref', ''));
    if v_ref !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'account_ref_invalid';
    end if;
    v_address := nullif(btrim(coalesce(p_payload->>'address', '')), '');
    if v_address is not null and (length(v_address) > 320
        or v_address !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'address_invalid';
    end if;
    if v_channel = 'email' and v_address is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'address_required';
    end if;
    v_enabled := coalesce((p_payload->>'enabled')::boolean, true);
    if exists (select 1 from public.channel_accounts where provider = v_provider and account_ref = v_ref
        and (nullif(p_payload->>'id', '') is null or id <> (p_payload->>'id')::uuid)) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'account_ref_taken';
    end if;
    if v_enabled and exists (select 1 from public.channel_accounts where property_id = p_property_id
        and channel = v_channel and enabled
        and (nullif(p_payload->>'id', '') is null or id <> (p_payload->>'id')::uuid)) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_already_enabled';
    end if;
    if nullif(p_payload->>'id', '') is null then
      insert into public.channel_accounts (property_id, channel, provider, account_ref, address, enabled)
      values (p_property_id, v_channel, v_provider, v_ref, v_address, v_enabled)
      returning id into v_id;
    else
      update public.channel_accounts set channel = v_channel, provider = v_provider,
        account_ref = v_ref, address = v_address, enabled = v_enabled, updated_at = now()
      where id = (p_payload->>'id')::uuid and property_id = p_property_id
        and channel in ('email', 'whatsapp')
      returning id into v_id;
      if v_id is null then
        raise exception using errcode = 'PT404', message = 'channel_account_not_found';
      end if;
    end if;
    perform private.config_audit(p_property_id, 'property.channel_account_saved', 'channel_account', v_id,
      jsonb_build_object('channel', v_channel, 'provider', v_provider, 'account_ref', v_ref, 'enabled', v_enabled));
  end if;

  return jsonb_build_object('ok', true, 'id', v_id);
exception
  when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff membership administration (memberships.manage).
-- ---------------------------------------------------------------------------

create function public.property_staff(p_property_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.config_authorize(p_property_id, 'memberships.manage');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'membership_id', m.id, 'user_id', m.user_id, 'email', u.email,
        'display_name', m.display_name, 'role', m.role, 'active', m.active,
        'created_at', m.created_at)
      order by m.active desc, m.role, m.display_name)
    from public.memberships m join auth.users u on u.id = m.user_id
    where m.property_id = p_property_id), '[]'::jsonb);
end;
$$;

--   provision  {email, role, display_name, password?}
--     Existing auth user (any property): attached WITHOUT touching its credentials.
--     Unknown e-mail: a confirmed e-mail/password login is created; password required.
--     Existing membership in this property: role/name updated and access reactivated.
--   deactivate {membership_id}   revoke: memberships.active=false (immediate in RLS)
--   reactivate {membership_id}
-- Nobody changes their own membership here, and the last active owner cannot be revoked.
create function public.property_staff_mutate(p_property_id uuid, p_action text, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_email text;
  v_role public.staff_role;
  v_name text;
  v_password text;
  v_user uuid;
  v_created boolean := false;
  v_membership public.memberships%rowtype;
begin
  if p_action is null or p_action not in ('provision', 'deactivate', 'reactivate')
     or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
  end if;
  perform private.config_authorize(p_property_id, 'memberships.manage');
  -- Serialize membership administration for one property (last-owner rule).
  perform pg_advisory_xact_lock(hashtextextended('posada-memberships:' || p_property_id::text, 0));

  if p_action = 'provision' then
    v_email := lower(btrim(coalesce(p_payload->>'email', '')));
    if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'email_invalid';
    end if;
    if coalesce(p_payload->>'role', '') not in ('owner', 'reception') then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'role_invalid';
    end if;
    v_role := (p_payload->>'role')::public.staff_role;
    v_name := private.config_text(p_payload->>'display_name', 1, 120, 'display_name_invalid');

    select id into v_user from auth.users where lower(email) = v_email and deleted_at is null limit 1;
    if v_user = v_actor then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'self_change_forbidden';
    end if;
    if v_user is null then
      v_password := p_payload->>'password';
      if v_password is null or length(v_password) < 12 or length(v_password) > 72 then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'password_invalid';
      end if;
      v_user := gen_random_uuid();
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change,
        email_change_token_current, phone_change, phone_change_token, reauthentication_token
      ) values (
        '00000000-0000-0000-0000-000000000000', v_user, 'authenticated', 'authenticated', v_email,
        extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
        '', '', '', '', '', '', '', ''
      );
      insert into auth.identities (id, user_id, provider_id, provider, identity_data,
        last_sign_in_at, created_at, updated_at)
      values (gen_random_uuid(), v_user, v_user::text, 'email',
        jsonb_build_object('sub', v_user::text, 'email', v_email, 'email_verified', true),
        null, now(), now());
      v_created := true;
    end if;

    select * into v_membership from public.memberships
      where property_id = p_property_id and user_id = v_user for update;
    if found then
      if v_membership.role = 'owner' and v_role <> 'owner' and v_membership.active
         and not exists (select 1 from public.memberships where property_id = p_property_id
           and role = 'owner' and active and id <> v_membership.id) then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'last_owner';
      end if;
      update public.memberships set role = v_role, display_name = v_name, active = true
        where id = v_membership.id returning * into v_membership;
    else
      insert into public.memberships (property_id, user_id, role, display_name)
      values (p_property_id, v_user, v_role, v_name) returning * into v_membership;
    end if;
    perform private.config_audit(p_property_id, 'membership.provisioned', 'membership', v_membership.id,
      jsonb_build_object('role', v_role, 'login_created', v_created));
    return jsonb_build_object('membership_id', v_membership.id, 'user_id', v_user,
      'login_created', v_created);
  end if;

  select * into v_membership from public.memberships
    where id = (p_payload->>'membership_id')::uuid and property_id = p_property_id for update;
  if not found then
    raise exception using errcode = 'PT404', message = 'membership_not_found';
  end if;
  if v_membership.user_id = v_actor then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'self_change_forbidden';
  end if;
  if p_action = 'deactivate' then
    if v_membership.role = 'owner' and v_membership.active
       and not exists (select 1 from public.memberships where property_id = p_property_id
         and role = 'owner' and active and id <> v_membership.id) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'last_owner';
    end if;
    update public.memberships set active = false where id = v_membership.id;
  else
    update public.memberships set active = true where id = v_membership.id;
  end if;
  perform private.config_audit(p_property_id,
    case when p_action = 'deactivate' then 'membership.revoked' else 'membership.reactivated' end,
    'membership', v_membership.id, jsonb_build_object('role', v_membership.role));
  return jsonb_build_object('membership_id', v_membership.id, 'active', p_action = 'reactivate');
exception when invalid_text_representation then
  raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'operation_invalid';
end;
$$;

revoke all on function public.property_create(jsonb) from public, anon;
revoke all on function public.property_configure(uuid, text, jsonb) from public, anon;
revoke all on function public.property_staff(uuid) from public, anon;
revoke all on function public.property_staff_mutate(uuid, text, jsonb) from public, anon;
grant execute on function public.property_create(jsonb) to authenticated;
grant execute on function public.property_configure(uuid, text, jsonb) to authenticated;
grant execute on function public.property_staff(uuid) to authenticated;
grant execute on function public.property_staff_mutate(uuid, text, jsonb) to authenticated;

-- Owners/integration managers read the property's channel accounts on the setup screen even
-- without messages.view (a non-secret configuration list).
create policy channel_accounts_select_integrations on public.channel_accounts for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
