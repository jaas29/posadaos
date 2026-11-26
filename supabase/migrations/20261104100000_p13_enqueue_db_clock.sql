-- Readiness uses the database clock only (P13 contract: "the database clock is authoritative for
-- leases and readiness"). The TypeScript store passed the application clock as available_at on
-- first enqueue; with the app host a few milliseconds ahead of Postgres, a job enqueued "now"
-- was not yet claimable by an immediate claim (available_at > now()). Found during integrated
-- regression on 2026-11-04 (host 8 ms ahead of the local DB container). A first enqueue is never
-- deliberately delayed (outbound uses "now", inbound the past receive time), so available_at is
-- capped at now(). Scheduled retries go through channel_finish and are unaffected.

create or replace function private.channel_enqueue(p_job jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_existing public.channel_jobs;
  v_new public.channel_jobs;
  v_scope text := nullif(p_job->>'scope_key', '');
  v_rev bigint := (p_job->>'source_revision')::bigint;
  v_newer public.channel_jobs;
  v_published bigint;
  v_old uuid;
begin
  -- Lock order step 1 before any channel_jobs row is touched (re-entrant if the business
  -- transaction already called private.channel_lock_scopes).
  if v_scope is not null then perform private.channel_scope_lock(v_scope); end if;

  insert into public.channel_jobs(property_id, direction, provider, account_ref, kind, dedupe_key,
    payload_version, payload_hash, payload_ref, normalized, correlation_id, causation_id,
    scope_key, source_revision, retry_safety, max_attempts, available_at)
  values ((p_job->>'property_id')::uuid, p_job->>'direction', p_job->>'provider',
    p_job->>'account_ref', p_job->>'kind', p_job->>'dedupe_key',
    (p_job->>'payload_version')::integer, p_job->>'payload_hash', p_job->>'payload_ref',
    coalesce(p_job->'normalized', '{}'::jsonb), p_job->>'correlation_id', p_job->>'causation_id',
    v_scope, v_rev, p_job->>'retry_safety', (p_job->>'max_attempts')::integer,
    least(coalesce((p_job->>'available_at')::timestamptz, now()), now()))
  on conflict (direction, dedupe_key) do nothing
  returning * into v_new;

  if v_new.id is null then
    select * into v_existing from public.channel_jobs
      where direction = p_job->>'direction' and dedupe_key = p_job->>'dedupe_key';
    if v_existing.payload_hash = p_job->>'payload_hash' then
      perform private.channel_event(v_existing, 'replayed');
      return jsonb_build_object('status', 'replayed', 'job_id', v_existing.id, 'state', v_existing.state,
        'job', to_jsonb(v_existing));
    end if;
    perform private.channel_event(v_existing, 'dedupe_conflict', 'idempotency_key_reused');
    return jsonb_build_object('status', 'conflict', 'job_id', v_existing.id, 'state', v_existing.state);
  end if;
  perform private.channel_event(v_new, 'enqueued');

  if v_scope is not null then
    select * into v_newer from public.channel_jobs
      where scope_key = v_scope and id <> v_new.id and state <> 'superseded' and source_revision >= v_rev
      order by source_revision desc limit 1;
    select published_revision into v_published from public.channel_revision_watermarks where scope_key = v_scope;
    if v_newer.id is not null or v_published >= v_rev then
      perform private.channel_supersede(v_new.id, coalesce(v_newer.id::text, 'published_watermark'));
      select * into v_new from public.channel_jobs where id = v_new.id;
      return jsonb_build_object('status', 'superseded', 'job_id', v_new.id, 'state', 'superseded',
        'superseded_by', coalesce(v_newer.id::text, 'published_watermark'), 'job', to_jsonb(v_new));
    end if;
    -- Older queued snapshots (not yet dispatching) are obsolete. Step 2 under the held scope
    -- lock, rows in ascending id order. Any other transaction holding one of these rows also
    -- holds this scope (claim/start/extend/finish/operator paths).
    for v_old in select id from public.channel_jobs
        where scope_key = v_scope and id <> v_new.id and source_revision < v_rev
          and (state in ('pending', 'parked', 'failed', 'exhausted')
               or (state = 'leased' and dispatch_started_at is null))
        order by id
    loop
      perform private.channel_supersede(v_old, v_new.id::text);
    end loop;
  end if;
  return jsonb_build_object('status', 'inserted', 'job_id', v_new.id, 'state', v_new.state,
    'job', to_jsonb(v_new));
end;
$$;
