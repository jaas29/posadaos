-- Owner-only, after creating the two Vault entries from docs/DEPLOY.md §11.
-- Safe to reapply by the same SQL Editor role. Neither Vault value is returned.
create extension if not exists pg_cron;
create extension if not exists pg_net;
create extension if not exists pgcrypto with schema extensions;

create or replace function private.queue_online_worker_tick() returns bigint
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_url text;
  v_secret text;
  v_timestamp text := floor(extract(epoch from clock_timestamp()))::bigint::text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets
    where name = 'posada_worker_tick_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets
    where name = 'posada_worker_tick_secret';
  if v_url is null or v_url !~ '^https://[a-z0-9.-]+/api/worker/tick$'
     or v_secret is null or v_secret !~ '^[a-f0-9]{64}$' then
    raise exception 'Revise la URL y la clave del trabajador en Vault.';
  end if;
  -- pg_net queues the request headers. A short-lived, single-use signature keeps
  -- the reusable secret out of net.http_request_queue and the cron command.
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Posada-Timestamp', v_timestamp,
      'X-Posada-Signature', encode(extensions.hmac('worker-tick:v1:' || v_timestamp, v_secret, 'sha256'), 'hex')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 40000
  );
end;
$$;

revoke all on function private.queue_online_worker_tick() from public, anon, authenticated, posada_runtime;

select cron.schedule(
  'posada-worker-online',
  '2-59/5 * * * *',
  'select private.queue_online_worker_tick()'
);
