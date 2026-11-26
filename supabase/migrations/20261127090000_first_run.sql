-- First-run setup is available on an empty installation and closes permanently
-- after the first successful setup, even if that property is later removed.
create table private.first_run_completion (
  singleton boolean primary key check (singleton)
);
revoke all on private.first_run_completion from public, anon, authenticated, posada_runtime;

create function public.first_run_available()
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.properties)
     and not exists (select 1 from public.memberships)
     and not exists (select 1 from private.first_run_completion);
$$;
revoke all on function public.first_run_available() from public, anon, authenticated, posada_runtime;
grant execute on function public.first_run_available() to anon, authenticated, posada_runtime;

-- Only the trusted server connection can invoke this function after checking
-- the environment token. There is no write RPC for browser or staff roles.
create function private.first_run_create(p_payload jsonb)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := gen_random_uuid();
  v_property uuid;
  v_email text := lower(btrim(coalesce(p_payload->>'email', '')));
  v_password text := p_payload->>'password';
  v_display_name text;
  v_name text;
  v_slug text := lower(btrim(coalesce(p_payload->>'slug', '')));
  v_timezone text;
  v_currency text;
  v_scale integer;
  v_check_in time;
  v_check_out time;
begin
  perform pg_advisory_xact_lock(hashtextextended('posada-first-run', 0));
  if not public.first_run_available() then
    raise exception using errcode = 'PT409', message = 'first_run_closed';
  end if;

  if length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'email_invalid';
  end if;
  if v_password is null or length(v_password) < 12 or octet_length(v_password) > 72 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'password_invalid';
  end if;
  if v_slug !~ '^[a-z0-9-]{2,64}$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'slug_invalid';
  end if;
  v_display_name := private.config_text(p_payload->>'display_name', 1, 120, 'display_name_invalid');
  v_name := private.config_text(p_payload->>'name', 1, 200, 'name_invalid');
  v_timezone := private.config_timezone(p_payload->>'timezone');
  v_currency := private.config_currency(p_payload->>'currency');
  v_scale := private.config_scale(p_payload->>'scale');
  v_check_in := private.config_time(p_payload->>'check_in', 'check_in_invalid');
  v_check_out := private.config_time(p_payload->>'check_out', 'check_out_invalid');

  insert into private.first_run_completion (singleton) values (true);

  -- Match staff provisioning. A pre-existing Auth account never becomes the
  -- owner through bootstrap, since its credentials may belong to someone else.
  if exists (select 1 from auth.users where lower(email) = v_email and deleted_at is null) then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'email_taken';
  end if;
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
  insert into auth.identities (
    id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
  ) values (
    gen_random_uuid(), v_user, v_user::text, 'email',
    jsonb_build_object('sub', v_user::text, 'email', v_email, 'email_verified', true),
    null, now(), now()
  );
  insert into public.properties (
    slug, name, timezone, default_currency, check_in_time, check_out_time
  ) values (
    v_slug, v_name, v_timezone, v_currency, v_check_in, v_check_out
  ) returning id into v_property;
  insert into public.finance_currencies (property_id, currency, minor_unit_scale)
  values (v_property, v_currency, v_scale);
  insert into public.memberships (property_id, user_id, role, display_name)
  values (v_property, v_user, 'owner', v_display_name);
  insert into public.assistant_settings (property_id, hotel_facts, fixture_provider)
  values (v_property, '[]'::jsonb, false);
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
  values (v_property, v_user, 'property.created', 'property', v_property,
    jsonb_build_object('slug', v_slug, 'is_fixture', false));
end;
$$;
revoke all on function private.first_run_create(jsonb) from public, anon, authenticated,
  service_role, posada_runtime;
grant execute on function private.first_run_create(jsonb) to posada_runtime;
