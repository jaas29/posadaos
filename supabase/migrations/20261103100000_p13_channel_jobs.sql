-- P13 canonical migration: durable provider-neutral channel inbox/outbox.
-- Canonicalized from the reviewed proposal (docs/proposals/P13-channel-jobs.sql at 0a17b7e,
-- removed after canonicalization) with the lock-order review fixes recorded in
-- docs/reports/P13.md ("Canonical migration and real-DB acceptance"):
--   * channel_extend_lease takes the scope lock before the row (it is no longer a lock-order
--     exception), so the one-active-lease-per-scope check in channel_claim cannot race a lease
--     extension;
--   * lease-expiry checks that run after a possible lock wait use clock_timestamp(), not the
--     transaction-start now();
--   * private.channel_enqueue also returns the stored row ('job') for the TypeScript store;
--   * the caller obligation for multi-job business transactions is stated precisely.
-- Leases, bounded retries, revision supersession and an operator retry/reconciliation path.
-- TypeScript store: src/modules/channels/postgres-repository.ts.
--
-- Maps 1:1 to the TypeScript port src/modules/channels/repository.ts (ChannelJobRepository):
--   enqueue        -> private.channel_enqueue        (called INSIDE business SQL functions)
--   claim          -> public.channel_claim            (worker, service role only)
--   startDispatch  -> public.channel_start_dispatch   (worker, service role only)
--   extendLease    -> public.channel_extend_lease     (worker, service role only)
--   finish         -> public.channel_finish           (worker, service role only)
--   operatorRetry  -> public.channel_operator_retry   (staff, integrations.manage)
--   reconcile      -> public.channel_reconcile        (staff, integrations.manage)
--   resumeParked   -> public.channel_resume_parked    (staff, integrations.manage)
--
-- Design notes
-- * Dedupe: unique (direction, dedupe_key). Keys already embed provider + account (keys.ts).
--   Same key + same payload_hash = replay; different hash = conflict event, no new row.
-- * Outbox in the business transaction: a business function (e.g. a future reservation or
--   rates mutation) calls private.channel_enqueue before returning. Rollback removes both.
-- * Raw provider payloads are never stored here: payload_ref points to private storage and
--   payload_hash proves identity. `normalized` is minimized; staff cannot select it (column
--   grants), and events carry codes/reasons only.
-- * Leases: claim uses a non-blocking scope try-lock plus FOR NO KEY UPDATE SKIP LOCKED and a
--   fresh lease_token per grant; every worker write is token-checked, so an expired holder can
--   never record an outcome. One active lease per revision scope is enforced with a
--   transaction advisory lock plus a check.
-- * Revision scope: an advisory lock per scope serializes enqueue/supersede; a watermark row
--   holds the highest published revision and only moves forward.
-- * LOCK ORDER (one global order; every routine below follows it, review follow-up):
--     1. scope advisory locks (pg_advisory_xact_lock on private.channel_scope_lock_id), several
--        only in ascending scope_key order;
--     2. channel_jobs row locks (SELECT ... FOR NO KEY UPDATE or UPDATE). Rows of a scope are
--        locked only while holding that scope's lock (the target row first, then older
--        same-scope rows in ascending id order); unrelated rows (resume_parked) in ascending id
--        order;
--     3. channel_revision_watermarks row (only ever touched while holding that scope's lock);
--     4. append-only inserts (channel_job_events, audit_events) last.
--   A transaction never waits for a scope lock while it holds a channel_jobs row lock. Paths that
--   start from a job id first read its scope_key WITHOUT a row lock (scope_key is immutable,
--   enforced by channel_jobs_immutable), take the scope lock, then lock the row and revalidate
--   state/token/expiry against the fresh READ COMMITTED snapshot of that later statement.
--   Advisory xact locks are re-entrant, so a nested helper (channel_mark_succeeded inside
--   channel_finish/channel_reconcile) re-acquiring the caller's scope lock never waits.
--   channel_claim never waits at all (pg_try_advisory_xact_lock + SKIP LOCKED), so it cannot be
--   part of a wait cycle. channel_extend_lease follows the same scope-then-row order.
--   Explicit row locks use FOR NO KEY UPDATE and no UPDATE changes a key column (trigger), so
--   the FOR KEY SHARE taken by the channel_job_events foreign key never conflicts with them.
--   Callers of private.channel_enqueue: a transaction that enqueues more than one job, at least
--   one of them scoped, calls private.channel_lock_scopes(<all its scope keys>) before its FIRST
--   enqueue (scoped or not), and every multi-job transaction enqueues in ascending
--   (direction, dedupe_key) order. Then neither scope locks nor unique-index waits on another
--   transaction's uncommitted dedupe key can form a cycle.
--   Business locks (inventory advisory lock, reservation/rate rows, ...) come BEFORE all of the
--   above: a business function may call private.channel_enqueue while holding them, and no
--   channel routine ever waits on a business lock. The only non-channel locks taken here are
--   FOR KEY SHARE on public.properties / auth.users through foreign keys; no routine in the
--   schema takes FOR UPDATE on those rows (a future one that did and then enqueued would
--   still be ordered business-first and therefore safe).
--   Advisory keys are 64-bit hashes of the scope key; a collision between two scopes only
--   merges them into one lock (the ascending-order argument then assumes no collision, a
--   2^-64 risk per scope pair that the deadlock detector would still surface as 40P01).
-- * Unknown outcomes (review follow-up): the worker repeats an outbound job whose
--   prior_outcome_unknown is set (or whose lease was recovered after dispatch) only when the job
--   is provider_idempotent AND the currently resolved adapter supports the kind and declares
--   idempotent delivery; otherwise it records needs_reconciliation without calling the adapter
--   (never parked). The flag clears on success, confirmed_delivered or confirmed_not_delivered;
--   abandon leaves it set because that resolution does not establish whether the effect happened.
-- * Real-DB evidence: tests/integration/channel-jobs.test.ts (lifecycle, retry/backoff,
--   idempotency, crash classification, restart recovery, parallel-connection contention and
--   the lock-order regressions).
-- * Error contract as P01/P02: PT403/PT404 message=code; PT422 detail=reason.

-- ===========================================================================
-- Tables
-- ===========================================================================
create table public.channel_jobs (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  direction text not null check (direction in ('inbound', 'outbound')),
  provider text not null check (length(provider) between 1 and 64),
  account_ref text not null check (length(account_ref) between 1 and 256),
  kind text not null check (kind ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  dedupe_key text not null check (length(dedupe_key) <= 1200),
  payload_version integer not null check (payload_version >= 1),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  payload_ref text check (payload_ref is null or length(payload_ref) <= 512),
  normalized jsonb not null default '{}'::jsonb
    check (jsonb_typeof(normalized) = 'object' and pg_column_size(normalized) <= 65536),
  correlation_id text not null check (length(correlation_id) between 1 and 128),
  causation_id text check (causation_id is null or length(causation_id) <= 128),
  scope_key text check (scope_key is null or length(scope_key) <= 1200),
  source_revision bigint check (source_revision is null or source_revision >= 0),
  retry_safety text not null check (retry_safety in ('provider_idempotent', 'reconcile_first')),
  state text not null default 'pending' check (state in (
    'pending', 'leased', 'succeeded', 'needs_reconciliation', 'failed', 'exhausted',
    'superseded', 'parked')),
  park_reason text check (park_reason is null or park_reason in (
    'provider_unconfigured', 'capability_unsupported', 'handler_missing')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null check (max_attempts between 1 and 60),
  claims integer not null default 0 check (claims >= 0),
  available_at timestamptz not null default now(),
  lease_owner text,
  lease_token uuid,
  lease_expires_at timestamptz,
  -- Set only while the current lease has started dispatch; NULL in every pending row.
  dispatch_started_at timestamptz,
  -- Sticky: an earlier attempt's external outcome is unknown and unresolved (see worker gate).
  prior_outcome_unknown boolean not null default false,
  last_error_code text,
  last_error_message text check (last_error_message is null or length(last_error_message) <= 500),
  external_ref text check (external_ref is null or length(external_ref) <= 256),
  superseded_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (direction, dedupe_key),
  unique (id, property_id),
  check ((scope_key is null) = (source_revision is null)),
  check ((state = 'leased') = (lease_token is not null and lease_expires_at is not null)),
  check ((state = 'parked') = (park_reason is not null)),
  -- A stale marker on a pending row would make a later crash before startDispatch look like a
  -- prior external effect. Every transition to pending clears it (finish pending/released,
  -- operator retry, reconcile confirmed_not_delivered, resume parked) and the claim resets it.
  check (state <> 'pending' or dispatch_started_at is null)
);
-- Identity, key and scope columns never change. This makes the unlocked scope_key read in the
-- lock-order protocol safe and guarantees every UPDATE takes FOR NO KEY UPDATE (no key change).
create function private.channel_jobs_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.id <> old.id or new.property_id <> old.property_id or new.direction <> old.direction
     or new.dedupe_key <> old.dedupe_key or new.scope_key is distinct from old.scope_key
     or new.source_revision is distinct from old.source_revision then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'channel_job_immutable';
  end if;
  return new;
end;
$$;
create trigger channel_jobs_immutable before update on public.channel_jobs
  for each row execute function private.channel_jobs_immutable();

create index channel_jobs_ready on public.channel_jobs (available_at, created_at) where state = 'pending';
create index channel_jobs_expiring on public.channel_jobs (lease_expires_at) where state = 'leased';
create index channel_jobs_scope on public.channel_jobs (scope_key, source_revision desc) where scope_key is not null;
create index channel_jobs_attention on public.channel_jobs (property_id, state, updated_at desc)
  where state in ('needs_reconciliation', 'failed', 'exhausted', 'parked');

-- Append-only audit/history; minimal data (no payload, no provider/guest text).
create table public.channel_job_events (
  id bigint generated always as identity primary key,
  property_id uuid not null,
  job_id uuid not null,
  type text not null check (type in (
    'enqueued', 'replayed', 'dedupe_conflict', 'claimed', 'lease_recovered', 'dispatch_started',
    'succeeded', 'retry_scheduled', 'needs_reconciliation', 'failed', 'exhausted', 'superseded',
    'parked', 'released', 'operator_retry', 'operator_reconciled', 'provider_resumed')),
  actor_id uuid references auth.users (id),
  correlation_id text not null,
  code text check (code is null or length(code) <= 64),
  reason text check (reason is null or length(reason) <= 500),
  occurred_at timestamptz not null default now(),
  foreign key (job_id, property_id) references public.channel_jobs (id, property_id)
);
create index channel_job_events_job on public.channel_job_events (job_id, occurred_at, id);

-- Highest successfully published source revision per scope (monotonic).
create table public.channel_revision_watermarks (
  scope_key text primary key,
  property_id uuid not null references public.properties (id),
  published_revision bigint not null check (published_revision >= 0),
  job_id uuid not null,
  updated_at timestamptz not null default now()
);

-- ===========================================================================
-- Access: staff with integrations.manage may read job metadata of their property, never the
-- normalized payload or payload_ref. All writes go through the functions below.
-- ===========================================================================
alter table public.channel_jobs enable row level security;
alter table public.channel_job_events enable row level security;
alter table public.channel_revision_watermarks enable row level security;
revoke all on public.channel_jobs, public.channel_job_events, public.channel_revision_watermarks
  from public, anon, authenticated;
grant select (id, property_id, direction, provider, account_ref, kind, payload_version, payload_hash,
  correlation_id, causation_id, scope_key, source_revision, retry_safety, state, park_reason,
  attempts, max_attempts, available_at, lease_expires_at, dispatch_started_at,
  prior_outcome_unknown, last_error_code,
  last_error_message, external_ref, superseded_by, created_at, updated_at, completed_at)
  on public.channel_jobs to authenticated;
grant select on public.channel_job_events, public.channel_revision_watermarks to authenticated;
create policy channel_jobs_read on public.channel_jobs for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy channel_job_events_read on public.channel_job_events for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));
create policy channel_watermarks_read on public.channel_revision_watermarks for select to authenticated
  using ((select private.has_permission(property_id, 'integrations.manage')));

-- ===========================================================================
-- Helpers
-- ===========================================================================
create function private.channel_event(p_job public.channel_jobs, p_type text, p_code text default null,
  p_actor uuid default null, p_reason text default null)
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.channel_job_events(property_id, job_id, type, actor_id, correlation_id, code, reason)
  values (p_job.property_id, p_job.id, p_type, p_actor, p_job.correlation_id, p_code, p_reason);
$$;

-- Precondition: the caller already holds the job's scope lock (lock order step 1). It only
-- row-locks p_id (step 2) and takes no scope lock itself.
create function private.channel_supersede(p_id uuid, p_by text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs;
begin
  update public.channel_jobs set state = 'superseded', superseded_by = p_by, park_reason = null,
    lease_owner = null, lease_token = null, lease_expires_at = null,
    last_error_code = 'superseded',
    last_error_message = 'Existe una revisión más reciente para el mismo producto; no se enviará esta.',
    completed_at = now(), updated_at = now()
  where id = p_id returning * into v;
  perform private.channel_event(v, 'superseded', 'superseded');
end;
$$;

-- Single source for the advisory key, so blocking and try-lock paths cannot diverge.
create function private.channel_scope_lock_id(p_scope text)
returns bigint language sql immutable set search_path = '' as $$
  select hashtextextended('channel_scope:' || p_scope, 0);
$$;

-- Lock order step 1 (blocking). Re-entrant within a transaction.
create function private.channel_scope_lock(p_scope text)
returns void language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(private.channel_scope_lock_id(p_scope));
$$;

-- Lock order step 1 (non-blocking), used only by channel_claim.
create function private.channel_try_scope_lock(p_scope text)
returns boolean language sql volatile set search_path = '' as $$
  select pg_try_advisory_xact_lock(private.channel_scope_lock_id(p_scope));
$$;

-- Lock order step 1 for several scopes: distinct, ascending. Business transactions that enqueue
-- more than one scoped job call this before their first private.channel_enqueue.
create function private.channel_lock_scopes(p_scopes text[])
returns void language plpgsql volatile set search_path = '' as $$
declare v_scope text;
begin
  for v_scope in select distinct s from unnest(p_scopes) s where s is not null and s <> '' order by 1 loop
    perform private.channel_scope_lock(v_scope);
  end loop;
end;
$$;

-- Lock order step 1 for a path that starts from a job id: read the immutable scope_key without
-- a row lock, then take the scope lock. The caller locks and revalidates the row afterwards.
-- Returns the scope key (NULL for an unscoped or missing job; the caller's row lookup then
-- reports not-found/lease_lost). Operator paths pass p_property_id so a staff member can only
-- cause a scope-lock wait on jobs of the property they were authorized for.
create function private.channel_lock_job_scope(p_id uuid, p_property_id uuid default null)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_scope text;
begin
  select scope_key into v_scope from public.channel_jobs
    where id = p_id and (p_property_id is null or property_id = p_property_id);
  if v_scope is not null then perform private.channel_scope_lock(v_scope); end if;
  return v_scope;
end;
$$;

-- ===========================================================================
-- Enqueue (inbox or outbox). Call from trusted server code or from INSIDE a business SQL
-- function so outbound work shares its transaction. Never callable by browsers directly.
-- p_job keys: property_id, direction, provider, account_ref, kind, dedupe_key, payload_version,
-- payload_hash, payload_ref, normalized, correlation_id, causation_id, scope_key,
-- source_revision, retry_safety, max_attempts, available_at.
-- Returns {status: inserted|replayed|conflict|superseded, job_id, state, superseded_by?, job?}
-- (job = the stored row for inserted/replayed/superseded; conflict never returns the row).
-- ===========================================================================
create function private.channel_enqueue(p_job jsonb)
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
    coalesce((p_job->>'available_at')::timestamptz, now()))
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

-- ===========================================================================
-- Worker functions (service role only; the worker is trusted integration infrastructure)
-- ===========================================================================
create function public.channel_claim(p_worker text, p_lease_ms integer, p_limit integer)
returns setof jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  c record;
  v public.channel_jobs;
  v_lease interval := make_interval(secs => least(greatest(p_lease_ms, 1000), 300000) / 1000.0);
  v_limit integer := least(greatest(p_limit, 1), 100);
  v_count integer := 0;
  v_recovered boolean;
  v_after_dispatch boolean;
begin
  -- Candidates are read WITHOUT row locks, so no row lock is held while a scope lock is taken.
  -- Every lock below is non-blocking: claim never waits and cannot join a wait cycle.
  for c in
    select id, scope_key, state, lease_token from public.channel_jobs
    where (state = 'pending' and available_at <= now()) or (state = 'leased' and lease_expires_at <= now())
    order by available_at, created_at
  loop
    exit when v_count >= v_limit;
    -- Step 1: scope (try-lock; busy scope = another enqueue/claim/start/finish/operator is in it).
    if c.scope_key is not null then
      continue when not private.channel_try_scope_lock(c.scope_key);
    end if;
    -- Step 2: row, SKIP LOCKED, revalidated on a fresh snapshot: still ready, same state and
    -- same lease token as the candidate (an intervening claim/finish/supersede makes it skip).
    select * into v from public.channel_jobs
      where id = c.id and state = c.state and lease_token is not distinct from c.lease_token
        and ((state = 'pending' and available_at <= now())
             or (state = 'leased' and lease_expires_at <= now()))
      for no key update skip locked;
    continue when not found;
    -- One active lease per scope, checked while holding the scope lock.
    if v.scope_key is not null then
      continue when exists (select 1 from public.channel_jobs o where o.scope_key = v.scope_key
        and o.id <> v.id and o.state = 'leased' and o.lease_expires_at > now());
    end if;
    v_recovered := v.state = 'leased';
    v_after_dispatch := v_recovered and v.dispatch_started_at is not null;
    update public.channel_jobs set state = 'leased', lease_owner = p_worker,
      lease_token = gen_random_uuid(), lease_expires_at = now() + v_lease, claims = claims + 1,
      prior_outcome_unknown = prior_outcome_unknown or v_after_dispatch,
      dispatch_started_at = null, updated_at = now()
    where id = v.id returning * into v;
    perform private.channel_event(v, case when v_recovered then 'lease_recovered' else 'claimed' end);
    v_count := v_count + 1;
    return next jsonb_build_object('job', to_jsonb(v), 'lease_token', v.lease_token,
      'recovered', v_recovered, 'recovered_after_dispatch', v_after_dispatch);
  end loop;
end;
$$;

-- Returns {status: started|lease_lost|superseded, job?, superseded_by?}.
create function public.channel_start_dispatch(p_id uuid, p_token uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs; v_newer uuid; v_published bigint;
begin
  -- Step 1: scope lock from the immutable scope_key (no row lock held yet).
  perform private.channel_lock_job_scope(p_id);
  -- Step 2: row lock, then revalidate state/token/expiry on this fresh snapshot (it sees every
  -- enqueue/supersede committed by the previous scope holder).
  select * into v from public.channel_jobs where id = p_id for no key update;
  if v.state = 'superseded' then
    return jsonb_build_object('status', 'superseded', 'superseded_by', v.superseded_by);
  end if;
  -- clock_timestamp(): the scope-lock wait above may have outlasted the lease.
  if v.id is null or v.state <> 'leased' or v.lease_token <> p_token
     or v.lease_expires_at <= clock_timestamp() then
    return jsonb_build_object('status', 'lease_lost');
  end if;
  if v.scope_key is not null then
    select id into v_newer from public.channel_jobs where scope_key = v.scope_key and id <> v.id
      and state <> 'superseded' and source_revision > v.source_revision
      order by source_revision desc limit 1;
    select published_revision into v_published from public.channel_revision_watermarks where scope_key = v.scope_key;
    if v_newer is not null or v_published >= v.source_revision then
      perform private.channel_supersede(v.id, coalesce(v_newer::text, 'published_watermark'));
      return jsonb_build_object('status', 'superseded', 'superseded_by', coalesce(v_newer::text, 'published_watermark'));
    end if;
  end if;
  update public.channel_jobs set attempts = attempts + 1, dispatch_started_at = now(), updated_at = now()
    where id = p_id returning * into v;
  perform private.channel_event(v, 'dispatch_started');
  return jsonb_build_object('status', 'started', 'job', to_jsonb(v));
end;
$$;

-- Scope lock first (step 1), then the token-checked row update (step 2). Taking the scope
-- makes the claim-side "one active lease per scope" check exact: a claim either sees this
-- extension committed or the extension sees the claim's lease change. Expiry is checked
-- against clock_timestamp() because the scope wait may have outlasted the lease.
create function public.channel_extend_lease(p_id uuid, p_token uuid, p_lease_ms integer)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare v_expires timestamptz;
begin
  perform private.channel_lock_job_scope(p_id);
  update public.channel_jobs
    set lease_expires_at = clock_timestamp()
          + make_interval(secs => least(greatest(p_lease_ms, 1000), 300000) / 1000.0),
        updated_at = now()
  where id = p_id and state = 'leased' and lease_token = p_token
    and lease_expires_at > clock_timestamp()
  returning lease_expires_at into v_expires;
  return v_expires;
end;
$$;

-- p_transition: {state, available_at?, error_code?, error_message?, park_reason?,
-- external_ref?, superseded_by?, outcome_unknown?}. state 'released' returns the job to pending.
-- outcome_unknown (pending only) sets the sticky prior_outcome_unknown marker.
-- Returns {status: recorded|lease_lost, job?}.
create function public.channel_finish(p_id uuid, p_token uuid, p_transition jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.channel_jobs;
  v_state text := p_transition->>'state';
  v_code text := p_transition->>'error_code';
begin
  -- Step 1 before step 2: channel_mark_succeeded and the supersede path need the scope lock.
  perform private.channel_lock_job_scope(p_id);
  select * into v from public.channel_jobs where id = p_id for no key update;
  if v.id is null or v.state <> 'leased' or v.lease_token <> p_token then
    return jsonb_build_object('status', 'lease_lost');
  end if;
  if v_state = 'succeeded' then
    return jsonb_build_object('status', 'recorded', 'job', private.channel_mark_succeeded(v.id, p_transition->>'external_ref'));
  elsif v_state = 'superseded' then
    perform private.channel_supersede(v.id, p_transition->>'superseded_by');
  elsif v_state in ('pending', 'released') then
    update public.channel_jobs set state = 'pending',
      available_at = coalesce((p_transition->>'available_at')::timestamptz, now()),
      last_error_code = coalesce(v_code, last_error_code),
      last_error_message = coalesce(p_transition->>'error_message', last_error_message),
      prior_outcome_unknown = prior_outcome_unknown
        or coalesce((p_transition->>'outcome_unknown')::boolean, false),
      lease_owner = null, lease_token = null, lease_expires_at = null, dispatch_started_at = null,
      updated_at = now()
    where id = v.id returning * into v;
    perform private.channel_event(v, case when v_state = 'pending' then 'retry_scheduled' else 'released' end, v_code);
  elsif v_state in ('needs_reconciliation', 'failed', 'exhausted', 'parked') then
    update public.channel_jobs set state = v_state,
      park_reason = case when v_state = 'parked' then p_transition->>'park_reason' end,
      prior_outcome_unknown = prior_outcome_unknown or v_state = 'needs_reconciliation',
      -- dispatch_started_at is kept here as evidence of the attempt; it is cleared by every
      -- later transition back to pending.
      last_error_code = v_code, last_error_message = p_transition->>'error_message',
      lease_owner = null, lease_token = null, lease_expires_at = null, updated_at = now()
    where id = v.id returning * into v;
    perform private.channel_event(v, v_state, v_code);
  else
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'transition_invalid';
  end if;
  select * into v from public.channel_jobs where id = p_id;
  return jsonb_build_object('status', 'recorded', 'job', to_jsonb(v));
end;
$$;

-- Success: monotonic watermark and supersession of older unresolved snapshots in the scope.
-- Callers (channel_finish, channel_reconcile) already hold the scope lock and the row lock; the
-- scope lock is re-acquired here first anyway (re-entrant, never waits for the holder), so the
-- helper keeps step 1 → 2 → 3 even if a future caller forgets it.
create function private.channel_mark_succeeded(p_id uuid, p_external_ref text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs; v_code text; v_old uuid;
begin
  perform private.channel_lock_job_scope(p_id);
  update public.channel_jobs set state = 'succeeded', external_ref = coalesce(p_external_ref, external_ref),
    prior_outcome_unknown = false,
    park_reason = null, last_error_code = null, last_error_message = null,
    lease_owner = null, lease_token = null, lease_expires_at = null,
    completed_at = now(), updated_at = now()
  where id = p_id returning * into v;
  if v.scope_key is not null then
    -- Step 2 (more same-scope rows, ascending id) while holding the scope lock.
    for v_old in select id from public.channel_jobs
        where scope_key = v.scope_key and source_revision < v.source_revision
          and state in ('pending', 'parked', 'failed', 'exhausted', 'needs_reconciliation')
        order by id
    loop
      perform private.channel_supersede(v_old, v.id::text);
    end loop;
    -- Step 3: the watermark row, only ever written under its scope lock.
    insert into public.channel_revision_watermarks(scope_key, property_id, published_revision, job_id)
    values (v.scope_key, v.property_id, v.source_revision, v.id)
    on conflict (scope_key) do update set published_revision = excluded.published_revision,
      job_id = excluded.job_id, updated_at = now()
      where public.channel_revision_watermarks.published_revision < excluded.published_revision;
    if not found then v_code := 'stale_result_ignored_for_watermark'; end if;
  end if;
  perform private.channel_event(v, 'succeeded', v_code);
  return to_jsonb(v);
end;
$$;

-- ===========================================================================
-- Operator path (staff with integrations.manage on the job's property; audited)
-- ===========================================================================
create function private.channel_authorize(p_property_id uuid, p_reason text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_permission(p_property_id, 'integrations.manage') then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 500 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_required';
  end if;
end;
$$;

create function public.channel_operator_retry(p_property_id uuid, p_job_id uuid, p_extra integer, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs;
begin
  perform private.channel_authorize(p_property_id, p_reason);
  -- Step 1 then step 2 (property-filtered, so a foreign job id takes no lock and is not-found).
  perform private.channel_lock_job_scope(p_job_id, p_property_id);
  select * into v from public.channel_jobs where id = p_job_id and property_id = p_property_id
    for no key update;
  if v.id is null then raise exception using errcode = 'PT404', message = 'channel_job_not_found'; end if;
  if v.state = 'needs_reconciliation' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reconciliation_required';
  end if;
  if v.state not in ('failed', 'exhausted', 'parked') or p_extra not between 1 and 20 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'job_not_retryable';
  end if;
  update public.channel_jobs set state = 'pending', park_reason = null, max_attempts = attempts + p_extra,
    claims = 0, dispatch_started_at = null, available_at = now(), updated_at = now()
  where id = v.id returning * into v;
  perform private.channel_event(v, 'operator_retry', null, auth.uid(), btrim(p_reason));
  insert into public.audit_events(property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'channel_job.retry', 'channel_job', v.id,
    jsonb_build_object('reason', btrim(p_reason), 'extra_attempts', p_extra, 'correlation_id', v.correlation_id));
  return to_jsonb(v) - 'normalized' - 'payload_ref' - 'lease_token';
end;
$$;

create function public.channel_reconcile(p_property_id uuid, p_job_id uuid, p_resolution text, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs;
begin
  perform private.channel_authorize(p_property_id, p_reason);
  -- Step 1 then step 2: confirmed_delivered calls channel_mark_succeeded, which needs the scope.
  perform private.channel_lock_job_scope(p_job_id, p_property_id);
  select * into v from public.channel_jobs where id = p_job_id and property_id = p_property_id
    for no key update;
  if v.id is null then raise exception using errcode = 'PT404', message = 'channel_job_not_found'; end if;
  if v.state <> 'needs_reconciliation' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'job_not_reconcilable';
  end if;
  perform private.channel_event(v, 'operator_reconciled', p_resolution, auth.uid(), btrim(p_reason));
  if p_resolution = 'confirmed_delivered' then
    perform private.channel_mark_succeeded(v.id, null);
  elsif p_resolution = 'confirmed_not_delivered' then
    update public.channel_jobs set state = 'pending', max_attempts = greatest(max_attempts, attempts + 1),
      claims = 0, dispatch_started_at = null, prior_outcome_unknown = false,
      available_at = now(), updated_at = now() where id = v.id;
  elsif p_resolution = 'abandon' then
    update public.channel_jobs set state = 'failed', last_error_code = 'reconciliation_abandoned',
      last_error_message = 'Abandonado tras conciliación del operador.', updated_at = now() where id = v.id;
  else
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'resolution_invalid';
  end if;
  insert into public.audit_events(property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'channel_job.reconcile', 'channel_job', v.id,
    jsonb_build_object('resolution', p_resolution, 'reason', btrim(p_reason), 'correlation_id', v.correlation_id));
  select * into v from public.channel_jobs where id = p_job_id;
  return to_jsonb(v) - 'normalized' - 'payload_ref' - 'lease_token';
end;
$$;

create function public.channel_resume_parked(p_property_id uuid, p_provider text, p_account_ref text, p_reason text)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare v public.channel_jobs; v_count integer := 0; v_scopes text[]; v_id uuid;
begin
  perform private.channel_authorize(p_property_id, p_reason);
  -- Step 1: every scope that currently has a matching parked job, distinct and ascending, read
  -- without row locks.
  select array_agg(distinct scope_key order by scope_key) into v_scopes from public.channel_jobs
    where property_id = p_property_id and provider = p_provider and account_ref = p_account_ref
      and state = 'parked' and scope_key is not null;
  perform private.channel_lock_scopes(coalesce(v_scopes, '{}'));
  -- Step 2: rows in ascending id order, revalidated after the lock. A row whose scope is not in
  -- v_scopes (parked after the scan) is left for the next resume, so no row of an unlocked scope
  -- is ever locked here.
  for v_id in select id from public.channel_jobs
      where property_id = p_property_id and provider = p_provider and account_ref = p_account_ref
        and state = 'parked' and (scope_key is null or scope_key = any(coalesce(v_scopes, '{}')))
      order by id
  loop
    update public.channel_jobs set state = 'pending', park_reason = null, dispatch_started_at = null,
      available_at = now(), updated_at = now()
    where id = v_id and state = 'parked'
    returning * into v;
    continue when not found;
    perform private.channel_event(v, 'provider_resumed', null, auth.uid(), btrim(p_reason));
    v_count := v_count + 1;
  end loop;
  insert into public.audit_events(property_id, actor_id, action, record_type, record_id, details)
  values (p_property_id, auth.uid(), 'channel_provider.resume', 'channel_provider', null,
    jsonb_build_object('provider', p_provider, 'account_ref', p_account_ref, 'reason', btrim(p_reason), 'resumed', v_count));
  return v_count;
end;
$$;

-- ===========================================================================
-- Grants: private helpers are never executable by clients; worker functions only by the
-- service role; operator functions by authenticated staff (checked inside).
-- ===========================================================================
revoke all on function private.channel_event(public.channel_jobs, text, text, uuid, text),
  private.channel_supersede(uuid, text), private.channel_scope_lock(text),
  private.channel_scope_lock_id(text), private.channel_try_scope_lock(text),
  private.channel_lock_scopes(text[]), private.channel_lock_job_scope(uuid, uuid),
  private.channel_jobs_immutable(),
  private.channel_enqueue(jsonb), private.channel_mark_succeeded(uuid, text),
  private.channel_authorize(uuid, text)
  from public, anon, authenticated;
revoke all on function public.channel_claim(text, integer, integer),
  public.channel_start_dispatch(uuid, uuid), public.channel_extend_lease(uuid, uuid, integer),
  public.channel_finish(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.channel_claim(text, integer, integer),
  public.channel_start_dispatch(uuid, uuid), public.channel_extend_lease(uuid, uuid, integer),
  public.channel_finish(uuid, uuid, jsonb)
  to service_role;
revoke all on function public.channel_operator_retry(uuid, uuid, integer, text),
  public.channel_reconcile(uuid, uuid, text, text),
  public.channel_resume_parked(uuid, text, text, text)
  from public, anon;
grant execute on function public.channel_operator_retry(uuid, uuid, integer, text),
  public.channel_reconcile(uuid, uuid, text, text),
  public.channel_resume_parked(uuid, text, text, text)
  to authenticated;
-- Inbox ingestion from a verified provider endpoint needs a narrow service-role wrapper around
-- private.channel_enqueue restricted to direction = 'inbound' and an account->property mapping
-- from trusted integration configuration; it is deferred to the first provider task (P11/P12/
-- P14/P15) because no integration-configuration table exists yet.
