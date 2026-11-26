-- P08: provider-neutral payment collection and refund boundary (A09).
--
-- No real processor is known (INTEGRATIONS section 4, G-PAY). This schema stores only
-- provider references and VERIFIED outcomes; it has no column for card numbers, CVC or raw
-- provider payloads, and nothing here contacts a provider.
--
--   * payment_attempts: one staff-created, amount- and currency-specific hosted checkout per
--     row, linked to a folio, with a durable idempotency key. Staff create it through
--     public.payments_mutate('create_attempt'); everything the PROVIDER says about it
--     (checkout created, paid, declined, expired) arrives only through
--     private.payments_apply_evidence, which browsers cannot call.
--   * payment_events: append-only record of every piece of authenticated provider evidence
--     (signed webhook or server-side verification call), unique per provider event id, with
--     the outcome applied (applied / duplicate / stale / currency mismatch ...).
--   * payment_refunds: an explicit staff refund request (finance.refund). In ONE transaction
--     the request row and a durable P13 outbound job ('payment.refund') are created. The job
--     state is mirrored onto the refund (trigger below), but a refund entry is posted to the
--     folio only when provider evidence of a completed refund arrives, exactly once.
--   * payment_test_checkouts / payment_test_refunds: storage of the SIMULATED TEST PROVIDER
--     (the local stand-in for a processor). Not readable by staff clients; the simulator
--     uses the trusted local connection only.
--
-- Ledger: verified money movement is posted by private.finance_post_processor_entry, a
-- finance-owned primitive with source 'processor' and payment_method 'external' plus the
-- provider reference. A unique index makes each processor payment/refund reference post at
-- most once, independent of the event id it arrived with. Manual cash/bank records keep
-- source 'manual' and stay visibly distinct.
--
-- LOCK ORDER (same as finance_mutate, ARCHITECTURE/P07):
--   request or event advisory lock -> reservation row -> all folios of the reservation by id
--   -> payment_attempts row -> payment_refunds row -> (outbox) private.channel_enqueue.
-- Business locks are taken before the single unscoped channel enqueue (P13 caller rule).
-- private.payments_sync_refund_job (trigger on channel_jobs) locks a payment_refunds row
-- AFTER a channel_jobs row. That is cycle-free: the refund row is created together with its
-- job in one transaction, and no path that locks a refund row ever waits on a channel_jobs row.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  reservation_id uuid not null,
  folio_id uuid not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint not null check (amount_minor > 0),
  description text not null check (length(btrim(description)) between 1 and 300),
  provider text not null check (provider ~ '^[a-z][a-z0-9_-]{0,63}$'),
  account_ref text not null check (account_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  -- unconfigured = no processor; test = simulated provider; sandbox/live = a real processor.
  mode text not null check (mode in ('unconfigured', 'test', 'sandbox', 'live')),
  state text not null check (state in ('unconfigured', 'creating', 'open', 'unknown',
    'creation_failed', 'declined', 'expired', 'paid', 'partially_paid', 'overpaid', 'needs_review')),
  checkout_reference text check (checkout_reference is null or length(checkout_reference) between 1 and 200),
  checkout_url text check (checkout_url is null or (length(checkout_url) <= 1000
    and checkout_url ~ '^(https://|http://127\.0\.0\.1[:/]|http://localhost[:/]|/)')),
  expires_at timestamptz,
  paid_minor bigint not null default 0 check (paid_minor >= 0),
  last_code text check (last_code is null or length(last_code) <= 100),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, idempotency_key),
  unique (id, property_id),
  unique (provider, checkout_reference),
  check ((mode = 'unconfigured') = (state = 'unconfigured')),
  foreign key (folio_id, property_id) references public.folios (id, property_id),
  foreign key (reservation_id, property_id) references public.reservations (id, property_id)
);
create index payment_attempts_reservation on public.payment_attempts (reservation_id, created_at);

create table public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  attempt_id uuid not null,
  folio_id uuid not null,
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint not null check (amount_minor > 0),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  state text not null check (state in ('requested', 'unconfigured', 'submitted', 'unknown',
    'succeeded', 'failed')),
  channel_job_id uuid references public.channel_jobs (id),
  provider_refund_reference text check (provider_refund_reference is null
    or length(provider_refund_reference) between 1 and 200),
  financial_entry_id uuid references public.financial_entries (id),
  last_code text check (last_code is null or length(last_code) <= 100),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  requested_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (property_id, idempotency_key),
  unique (channel_job_id),
  check ((state = 'succeeded') = (financial_entry_id is not null)),
  foreign key (attempt_id, property_id) references public.payment_attempts (id, property_id),
  foreign key (folio_id, property_id) references public.folios (id, property_id)
);
create index payment_refunds_attempt on public.payment_refunds (attempt_id, created_at);

create table public.payment_events (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id),
  attempt_id uuid not null,
  refund_id uuid references public.payment_refunds (id),
  provider text not null,
  provider_event_id text not null check (length(provider_event_id) between 1 and 200),
  event_type text not null check (event_type in ('checkout.created', 'checkout.failed',
    'checkout.unknown', 'payment.succeeded', 'payment.failed', 'checkout.expired',
    'refund.succeeded', 'refund.failed')),
  evidence text not null check (evidence in ('webhook', 'verification', 'adapter_response')),
  payment_reference text check (payment_reference is null or length(payment_reference) <= 200),
  refund_reference text check (refund_reference is null or length(refund_reference) <= 200),
  amount_minor bigint,
  currency char(3),
  outcome text not null check (outcome in ('applied', 'duplicate_payment', 'stale_ignored',
    'currency_mismatch', 'amount_mismatch')),
  code text check (code is null or length(code) <= 100),
  financial_entry_id uuid references public.financial_entries (id),
  actor_id uuid references auth.users (id),
  occurred_at timestamptz,
  received_at timestamptz not null default now(),
  unique (provider, provider_event_id),
  foreign key (attempt_id, property_id) references public.payment_attempts (id, property_id)
);
create index payment_events_attempt on public.payment_events (attempt_id, received_at);

create table public.payment_requests (
  property_id uuid not null references public.properties (id),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  request_hash text not null,
  result jsonb not null,
  actor_id uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (property_id, idempotency_key)
);

-- Simulated test provider store (the local stand-in for a processor's own records).
create table public.payment_test_checkouts (
  reference text primary key check (reference ~ '^simcs_[a-f0-9]{32}$'),
  account_ref text not null,
  request_key text not null unique check (length(request_key) between 8 and 200),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  description text not null,
  status text not null check (status in ('open', 'paid', 'declined', 'expired')),
  payments jsonb not null default '[]'::jsonb check (jsonb_typeof(payments) = 'array'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table public.payment_test_refunds (
  reference text primary key check (reference ~ '^simre_[a-f0-9]{32}$'),
  request_key text not null unique check (length(request_key) between 8 and 200),
  checkout_reference text not null references public.payment_test_checkouts (reference),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  status text not null check (status in ('succeeded', 'failed')),
  created_at timestamptz not null default now()
);

-- Each processor payment/refund reference posts at most once (exactly-once ledger effect).
create unique index financial_entries_processor_once on public.financial_entries (property_id, source_reference)
  where source = 'processor';

alter table public.payment_attempts enable row level security;
alter table public.payment_refunds enable row level security;
alter table public.payment_events enable row level security;
alter table public.payment_requests enable row level security;
alter table public.payment_test_checkouts enable row level security;
alter table public.payment_test_refunds enable row level security;
revoke all on public.payment_attempts, public.payment_refunds, public.payment_events,
  public.payment_requests, public.payment_test_checkouts, public.payment_test_refunds
  from public, anon, authenticated;
grant select on public.payment_attempts, public.payment_refunds, public.payment_events to authenticated;
create policy payment_attempts_read on public.payment_attempts for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy payment_refunds_read on public.payment_refunds for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));
create policy payment_events_read on public.payment_events for select to authenticated
  using ((select private.has_permission(property_id, 'reservations.view')));

create trigger payment_events_immutable before update or delete on public.payment_events
  for each row execute function private.finance_append_only();

-- ---------------------------------------------------------------------------
-- Finance primitive: post verified processor money movement
-- ---------------------------------------------------------------------------
-- Trusted callers only (private.payments_apply_evidence). Takes the finance lock order itself
-- (re-entrant when the caller already holds it). Returns the new entry id, or NULL when this
-- processor reference was already posted (replay).
create function private.finance_post_processor_entry(
  p_property_id uuid, p_folio_id uuid, p_kind public.financial_entry_kind, p_magnitude bigint,
  p_currency text, p_description text, p_source_reference text, p_actor uuid default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_folio public.folios%rowtype; v_entry uuid; v_amount bigint;
begin
  if p_kind not in ('payment', 'refund') or p_magnitude is null or p_magnitude <= 0
    or p_source_reference is null or length(p_source_reference) not between 1 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'entry_invalid'; end if;
  select * into v_folio from public.folios where id = p_folio_id and property_id = p_property_id;
  if not found then raise exception using errcode = 'PT404', message = 'folio_not_found'; end if;
  perform 1 from public.reservations where id = v_folio.reservation_id and property_id = p_property_id for update;
  perform 1 from public.folios where property_id = p_property_id and reservation_id = v_folio.reservation_id
    order by id for update;
  if v_folio.currency::text <> p_currency then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_mismatch'; end if;
  if exists (select 1 from public.financial_entries where property_id = p_property_id
      and source = 'processor' and source_reference = p_source_reference) then
    return null;
  end if;
  v_amount := case when p_kind = 'payment' then -p_magnitude else p_magnitude end;
  insert into public.financial_entries (property_id, folio_id, kind, amount_minor, currency, description,
      source, source_reference, created_by, occurred_at, reason, payment_method, is_deposit)
    values (p_property_id, v_folio.id, p_kind, v_amount, v_folio.currency, left(p_description, 300),
      'processor', p_source_reference, null, clock_timestamp(),
      'Confirmado por el procesador de pagos (evidencia verificada)', 'external', false)
    returning id into v_entry;
  update public.folios set revision = revision + 1 where id = v_folio.id;
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (p_property_id, p_actor, 'finance.processor_' || p_kind::text, 'folio', v_folio.id,
      jsonb_build_object('entry_id', v_entry, 'source_reference', p_source_reference));
  return v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff operations (user session; permissions rechecked here)
-- ---------------------------------------------------------------------------
-- create_attempt  {folio_id, amount_minor (text), currency, description, provider, account_ref, mode}
--                 payments.record. mode 'unconfigured' records an explicit pending attempt.
-- request_refund  {attempt_id, amount_minor (text), reason}
--                 finance.refund. Queues a durable 'payment.refund' P13 job; posts nothing.
create function public.payments_mutate(
  p_property_id uuid, p_action text, p_idempotency_key text, p_payload jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_permission text; v_hash text; v_request public.payment_requests%rowtype; v_result jsonb;
  v_folio public.folios%rowtype; v_attempt public.payment_attempts%rowtype;
  v_refund public.payment_refunds%rowtype; v_amount bigint; v_text text; v_mode text;
  v_refundable bigint; v_normalized jsonb; v_job jsonb;
begin
  if auth.uid() is null then raise exception using errcode = 'PT401', message = 'not_authenticated'; end if;
  if p_action is null or p_action not in ('create_attempt', 'request_refund')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'action_invalid'; end if;
  v_permission := case when p_action = 'request_refund' then 'finance.refund' else 'payments.record' end;
  if not private.has_permission(p_property_id, v_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'key_invalid'; end if;

  v_hash := md5(jsonb_build_object('action', p_action, 'payload', p_payload)::text);
  perform pg_advisory_xact_lock(hashtextextended('payments-request:' || p_property_id::text || ':' || p_idempotency_key, 0));
  select * into v_request from public.payment_requests
    where property_id = p_property_id and idempotency_key = p_idempotency_key;
  if found then
    if v_request.request_hash <> v_hash then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    return v_request.result || '{"replayed":true}'::jsonb;
  end if;

  v_text := p_payload->>'amount_minor';
  if jsonb_typeof(p_payload->'amount_minor') is distinct from 'string' or length(v_text) > 19
    or v_text !~ '^[1-9][0-9]*$' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'amount_invalid'; end if;
  v_amount := v_text::bigint;

  begin
    if p_action = 'create_attempt' then
      select * into v_folio from public.folios
        where id = (p_payload->>'folio_id')::uuid and property_id = p_property_id;
    else
      select * into v_attempt from public.payment_attempts
        where id = (p_payload->>'attempt_id')::uuid and property_id = p_property_id;
      if not found then raise exception using errcode = 'PT404', message = 'attempt_not_found'; end if;
      select * into v_folio from public.folios where id = v_attempt.folio_id and property_id = p_property_id;
    end if;
  exception when invalid_text_representation then
    raise exception using errcode = 'PT404', message = case when p_action = 'create_attempt'
      then 'folio_not_found' else 'attempt_not_found' end;
  end;
  if v_folio.id is null then raise exception using errcode = 'PT404', message = 'folio_not_found'; end if;

  -- Finance lock order, then recheck the permission after any wait.
  perform 1 from public.reservations where id = v_folio.reservation_id and property_id = p_property_id for update;
  if not found then raise exception using errcode = 'PT404', message = 'reservation_not_found'; end if;
  perform 1 from public.folios where property_id = p_property_id and reservation_id = v_folio.reservation_id
    order by id for update;
  if not private.has_permission(p_property_id, v_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied'; end if;

  if p_action = 'create_attempt' then
    if p_payload->>'currency' is distinct from v_folio.currency::text then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_mismatch'; end if;
    if not exists (select 1 from public.finance_currencies where property_id = p_property_id
        and currency = v_folio.currency) then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'currency_not_configured'; end if;
    v_mode := p_payload->>'mode';
    if v_mode is null or v_mode not in ('unconfigured', 'test', 'sandbox', 'live')
      or coalesce(p_payload->>'provider', '') !~ '^[a-z][a-z0-9_-]{0,63}$'
      or coalesce(p_payload->>'account_ref', '') !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'provider_invalid'; end if;
    v_text := nullif(btrim(p_payload->>'description'), '');
    if v_text is null or length(v_text) > 300 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'description_invalid'; end if;
    insert into public.payment_attempts (property_id, reservation_id, folio_id, currency, amount_minor,
        description, provider, account_ref, mode, state, idempotency_key, created_by)
      values (p_property_id, v_folio.reservation_id, v_folio.id, v_folio.currency, v_amount, v_text,
        p_payload->>'provider', p_payload->>'account_ref', v_mode,
        case when v_mode = 'unconfigured' then 'unconfigured' else 'creating' end,
        p_idempotency_key, auth.uid())
      returning * into v_attempt;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'payments.create_attempt', 'payment_attempt', v_attempt.id,
        jsonb_build_object('folio_id', v_folio.id, 'amount_minor', v_amount::text,
          'currency', v_folio.currency, 'provider', v_attempt.provider, 'mode', v_mode));
    v_result := jsonb_build_object('attempt_id', v_attempt.id, 'state', v_attempt.state,
      'mode', v_mode, 'idempotency_key', v_attempt.idempotency_key);
  else
    select * into v_attempt from public.payment_attempts where id = v_attempt.id for update;
    if v_attempt.state not in ('paid', 'partially_paid', 'overpaid') or v_attempt.paid_minor <= 0 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'refund_not_allowed'; end if;
    v_text := nullif(btrim(p_payload->>'reason'), '');
    if v_text is null or length(v_text) > 1000 then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'reason_invalid'; end if;
    select v_attempt.paid_minor - coalesce(sum(r.amount_minor), 0) into v_refundable
      from public.payment_refunds r where r.attempt_id = v_attempt.id and r.state <> 'failed';
    if v_amount > v_refundable then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'refund_exceeds_paid'; end if;
    insert into public.payment_refunds (property_id, attempt_id, folio_id, currency, amount_minor, reason,
        state, idempotency_key, requested_by)
      values (p_property_id, v_attempt.id, v_attempt.folio_id, v_attempt.currency, v_amount, v_text,
        'requested', p_idempotency_key, auth.uid())
      returning * into v_refund;
    -- Durable outbound request (P13). Unscoped single enqueue after all business locks.
    v_normalized := jsonb_build_object('refund_id', v_refund.id, 'attempt_id', v_attempt.id,
      'checkout_reference', v_attempt.checkout_reference, 'amount_minor', v_amount::text,
      'currency', v_attempt.currency, 'request_key', 'refund:' || v_refund.id::text);
    v_job := private.channel_enqueue(jsonb_build_object(
      'property_id', p_property_id, 'direction', 'outbound', 'provider', v_attempt.provider,
      'account_ref', v_attempt.account_ref, 'kind', 'payment.refund',
      'dedupe_key', 'outbox:v1:' || v_attempt.provider || ':' || v_attempt.account_ref || ':refund:' || v_refund.id::text,
      'payload_version', 1,
      'payload_hash', encode(sha256(convert_to(v_normalized::text, 'UTF8')), 'hex'),
      'normalized', v_normalized, 'correlation_id', 'refund-' || v_refund.id::text,
      'causation_id', v_attempt.id::text,
      -- The refund request carries a provider idempotency key; the worker still sends an
      -- unknown outcome to reconciliation unless the resolved adapter declares idempotency.
      'retry_safety', 'provider_idempotent', 'max_attempts', 6));
    if v_job->>'status' <> 'inserted' then
      raise exception using errcode = 'PT409', message = 'idempotency_key_reused'; end if;
    update public.payment_refunds set channel_job_id = (v_job->>'job_id')::uuid where id = v_refund.id
      returning * into v_refund;
    insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
      values (p_property_id, auth.uid(), 'payments.request_refund', 'payment_refund', v_refund.id,
        jsonb_build_object('attempt_id', v_attempt.id, 'amount_minor', v_amount::text,
          'currency', v_attempt.currency, 'channel_job_id', v_refund.channel_job_id, 'reason', v_text));
    v_result := jsonb_build_object('refund_id', v_refund.id, 'attempt_id', v_attempt.id,
      'state', v_refund.state, 'channel_job_id', v_refund.channel_job_id);
  end if;

  insert into public.payment_requests (property_id, idempotency_key, request_hash, result, actor_id)
    values (p_property_id, p_idempotency_key, v_hash, v_result, auth.uid());
  return v_result || '{"replayed":false}'::jsonb;
end;
$$;

-- ---------------------------------------------------------------------------
-- Provider evidence (trusted server code only: webhook route after signature verification,
-- server-side verification calls, adapter responses). Never exposed to browsers.
-- ---------------------------------------------------------------------------
-- p_evidence: {event_id, type, evidence, attempt_id?, checkout_reference?, checkout_url?,
--   expires_at?, payment_reference?, refund_id?, refund_reference?, amount_minor?, currency?,
--   code?, occurred_at?}
-- Payment evidence finds its attempt by (provider, checkout_reference) or attempt_id; refund
-- evidence by refund_id (our request key). Returns {outcome, attempt_id, state, entry_id,
-- replayed}.
create function private.payments_apply_evidence(p_provider text, p_evidence jsonb, p_actor uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_type text := p_evidence->>'type';
  v_event_id text := nullif(btrim(p_evidence->>'event_id'), '');
  v_kind text := coalesce(p_evidence->>'evidence', 'webhook');
  v_attempt public.payment_attempts%rowtype; v_refund public.payment_refunds%rowtype;
  v_existing public.payment_events%rowtype;
  v_outcome text := 'applied'; v_code text := nullif(left(p_evidence->>'code', 100), '');
  v_entry uuid; v_amount bigint; v_currency text; v_ref text; v_refund_ref text;
  v_state text; v_occurred timestamptz;
begin
  if v_event_id is null or length(v_event_id) > 200 or v_type is null
    or v_kind not in ('webhook', 'verification', 'adapter_response') then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid'; end if;
  begin
    v_amount := nullif(p_evidence->>'amount_minor', '')::bigint;
    v_occurred := nullif(p_evidence->>'occurred_at', '')::timestamptz;
  exception when others then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid';
  end;
  v_currency := p_evidence->>'currency';
  v_ref := nullif(btrim(p_evidence->>'payment_reference'), '');
  v_refund_ref := nullif(btrim(p_evidence->>'refund_reference'), '');

  -- One event id is processed once (duplicate delivery returns the first outcome).
  perform pg_advisory_xact_lock(hashtextextended('payments-event:' || p_provider || ':' || v_event_id, 0));
  select * into v_existing from public.payment_events where provider = p_provider and provider_event_id = v_event_id;
  if found then
    select * into v_attempt from public.payment_attempts where id = v_existing.attempt_id;
    return jsonb_build_object('outcome', v_existing.outcome, 'attempt_id', v_existing.attempt_id,
      'state', v_attempt.state, 'entry_id', v_existing.financial_entry_id, 'replayed', true);
  end if;

  -- Resolve the attempt from trusted references (never a property id from the payload).
  begin
    if v_type in ('refund.succeeded', 'refund.failed') then
      select * into v_refund from public.payment_refunds where id = (p_evidence->>'refund_id')::uuid;
      if v_refund.id is not null then
        select * into v_attempt from public.payment_attempts where id = v_refund.attempt_id;
      end if;
    elsif nullif(p_evidence->>'checkout_reference', '') is not null and v_type <> 'checkout.created' then
      select * into v_attempt from public.payment_attempts
        where provider = p_provider and checkout_reference = p_evidence->>'checkout_reference';
    else
      select * into v_attempt from public.payment_attempts
        where id = (p_evidence->>'attempt_id')::uuid and provider = p_provider;
    end if;
  exception when invalid_text_representation then
    v_attempt := null;
  end;
  if v_attempt.id is null or (v_attempt.provider <> p_provider) then
    raise exception using errcode = 'PT404', message = 'payment_reference_unknown'; end if;

  -- Finance lock order: reservation -> folios -> attempt -> refund.
  perform 1 from public.reservations where id = v_attempt.reservation_id and property_id = v_attempt.property_id for update;
  perform 1 from public.folios where property_id = v_attempt.property_id and reservation_id = v_attempt.reservation_id
    order by id for update;
  select * into v_attempt from public.payment_attempts where id = v_attempt.id for update;
  if v_refund.id is not null then
    select * into v_refund from public.payment_refunds where id = v_refund.id for update;
  end if;
  v_state := v_attempt.state;

  if v_type = 'checkout.created' then
    if v_attempt.state in ('creating', 'unknown', 'creation_failed') and v_attempt.checkout_reference is null then
      if nullif(btrim(p_evidence->>'checkout_reference'), '') is null then
        raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid'; end if;
      update public.payment_attempts set state = 'open', checkout_reference = btrim(p_evidence->>'checkout_reference'),
          checkout_url = nullif(p_evidence->>'checkout_url', ''),
          expires_at = nullif(p_evidence->>'expires_at', '')::timestamptz, last_code = null,
          revision = revision + 1, updated_at = now()
        where id = v_attempt.id returning state into v_state;
    else v_outcome := 'stale_ignored'; end if;

  elsif v_type = 'checkout.failed' then
    if v_attempt.state in ('creating', 'unknown') then
      update public.payment_attempts set state = 'creation_failed', last_code = coalesce(v_code, 'checkout_failed'),
          revision = revision + 1, updated_at = now() where id = v_attempt.id returning state into v_state;
    else v_outcome := 'stale_ignored'; end if;

  elsif v_type = 'checkout.unknown' then
    if v_attempt.state = 'creating' then
      update public.payment_attempts set state = 'unknown', last_code = coalesce(v_code, 'provider_timeout'),
          revision = revision + 1, updated_at = now() where id = v_attempt.id returning state into v_state;
    else v_outcome := 'stale_ignored'; end if;

  elsif v_type = 'payment.succeeded' then
    if v_ref is null or v_amount is null or v_amount <= 0 or v_currency is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid'; end if;
    if v_attempt.mode = 'unconfigured' then
      raise exception using errcode = 'PT404', message = 'payment_reference_unknown'; end if;
    if v_currency <> v_attempt.currency::text then
      -- Never post a payment in a different currency onto this folio.
      v_outcome := 'currency_mismatch';
      update public.payment_attempts set state = 'needs_review', last_code = 'currency_mismatch',
          revision = revision + 1, updated_at = now() where id = v_attempt.id returning state into v_state;
    else
      -- Money moved per authenticated evidence: post it once, whatever the attempt state
      -- (a late success after "expired"/"declined" still settles).
      v_entry := private.finance_post_processor_entry(v_attempt.property_id, v_attempt.folio_id, 'payment',
        v_amount, v_currency, 'Pago en línea: ' || left(v_attempt.description, 280),
        'pago:' || p_provider || ':' || v_ref, p_actor);
      if v_entry is null then
        v_outcome := 'duplicate_payment';
      else
        update public.payment_attempts set paid_minor = paid_minor + v_amount,
            state = case when v_attempt.state = 'needs_review' then 'needs_review'
              when paid_minor + v_amount = amount_minor then 'paid'
              when paid_minor + v_amount < amount_minor then 'partially_paid' else 'overpaid' end,
            last_code = case when v_attempt.state = 'needs_review' then last_code
              when paid_minor + v_amount > amount_minor then 'amount_exceeds_checkout' else null end,
            revision = revision + 1, updated_at = now()
          where id = v_attempt.id returning state into v_state;
      end if;
    end if;

  elsif v_type = 'payment.failed' then
    if v_attempt.state in ('creating', 'open', 'unknown') then
      update public.payment_attempts set state = 'declined', last_code = coalesce(v_code, 'payment_declined'),
          revision = revision + 1, updated_at = now() where id = v_attempt.id returning state into v_state;
    else v_outcome := 'stale_ignored'; end if;

  elsif v_type = 'checkout.expired' then
    if v_attempt.state in ('creating', 'open', 'unknown', 'declined') and v_attempt.paid_minor = 0 then
      update public.payment_attempts set state = 'expired', last_code = 'checkout_expired',
          revision = revision + 1, updated_at = now() where id = v_attempt.id returning state into v_state;
    else v_outcome := 'stale_ignored'; end if;

  elsif v_type = 'refund.succeeded' then
    if v_refund_ref is null or v_amount is null or v_currency is null then
      raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid'; end if;
    if v_refund.state = 'succeeded' then
      v_outcome := 'stale_ignored';
    elsif v_currency <> v_refund.currency::text then
      v_outcome := 'currency_mismatch';
      update public.payment_refunds set state = 'unknown', last_code = 'currency_mismatch', updated_at = now()
        where id = v_refund.id;
    elsif v_amount <> v_refund.amount_minor then
      v_outcome := 'amount_mismatch';
      update public.payment_refunds set state = 'unknown', last_code = 'amount_mismatch', updated_at = now()
        where id = v_refund.id;
    else
      v_entry := private.finance_post_processor_entry(v_attempt.property_id, v_refund.folio_id, 'refund',
        v_amount, v_currency, 'Reembolso en línea: ' || left(v_attempt.description, 278),
        'reembolso:' || p_provider || ':' || v_refund_ref, p_actor);
      if v_entry is null then
        -- The reference was already posted for another request: never post twice.
        v_outcome := 'duplicate_payment';
      else
        update public.payment_refunds set state = 'succeeded', financial_entry_id = v_entry,
            provider_refund_reference = v_refund_ref, last_code = null, updated_at = now()
          where id = v_refund.id;
      end if;
    end if;

  elsif v_type = 'refund.failed' then
    if v_refund.state in ('requested', 'unconfigured', 'submitted', 'unknown') then
      update public.payment_refunds set state = 'failed', last_code = coalesce(v_code, 'refund_failed'),
          provider_refund_reference = coalesce(v_refund_ref, provider_refund_reference), updated_at = now()
        where id = v_refund.id;
    else v_outcome := 'stale_ignored'; end if;

  else
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'evidence_invalid';
  end if;

  insert into public.payment_events (property_id, attempt_id, refund_id, provider, provider_event_id, event_type,
      evidence, payment_reference, refund_reference, amount_minor, currency, outcome, code, financial_entry_id,
      actor_id, occurred_at)
    values (v_attempt.property_id, v_attempt.id, v_refund.id, p_provider, v_event_id, v_type, v_kind,
      left(v_ref, 200), left(v_refund_ref, 200), v_amount,
      case when v_currency ~ '^[A-Z]{3}$' then v_currency else null end, v_outcome, v_code, v_entry, p_actor,
      v_occurred);
  insert into public.audit_events (property_id, actor_id, action, record_type, record_id, details)
    values (v_attempt.property_id, p_actor, 'payments.evidence', 'payment_attempt', v_attempt.id,
      jsonb_build_object('event_id', v_event_id, 'type', v_type, 'evidence', v_kind, 'outcome', v_outcome,
        'entry_id', v_entry, 'refund_id', v_refund.id));
  return jsonb_build_object('outcome', v_outcome, 'attempt_id', v_attempt.id, 'state', v_state,
    'entry_id', v_entry, 'replayed', false);
end;
$$;

-- Refund job state -> refund request state (see LOCK ORDER). Never posts money and never
-- moves a refund that already has provider evidence (succeeded/failed).
create function private.payments_sync_refund_job() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.payment_refunds r set
    state = case
      when new.state = 'succeeded' then 'submitted'
      -- Timeout/lost response: the provider-idempotent job may be retried with the same key,
      -- but until evidence arrives the refund outcome is shown as unknown, never assumed.
      when new.prior_outcome_unknown and new.state in ('pending', 'leased') then 'unknown'
      when new.state = 'parked' then 'unconfigured'
      when new.state = 'needs_reconciliation' then 'unknown'
      when new.state in ('failed', 'exhausted') then 'failed'
      else 'requested' end,
    provider_refund_reference = case when new.state = 'succeeded'
      then coalesce(r.provider_refund_reference, left(new.external_ref, 200)) else r.provider_refund_reference end,
    last_code = case when new.prior_outcome_unknown and new.state in ('pending', 'leased')
        then left(coalesce(new.last_error_code, 'outcome_unknown'), 100)
      when new.state in ('pending', 'leased', 'succeeded') then null
      else left(coalesce(new.last_error_code, new.park_reason, new.state), 100) end,
    updated_at = now()
  where r.channel_job_id = new.id and r.state in ('requested', 'unconfigured', 'unknown', 'submitted')
    and not (r.state = 'submitted' and new.state <> 'succeeded');
  return null;
end;
$$;
create trigger channel_jobs_payment_refund after update of state on public.channel_jobs
  for each row when (new.kind = 'payment.refund' and old.state is distinct from new.state)
  execute function private.payments_sync_refund_job();

revoke all on function private.finance_post_processor_entry(uuid, uuid, public.financial_entry_kind, bigint, text, text, text, uuid)
  from public, anon, authenticated;
revoke all on function private.payments_apply_evidence(text, jsonb, uuid) from public, anon, authenticated;
revoke all on function private.payments_sync_refund_job() from public, anon, authenticated;
revoke all on function public.payments_mutate(uuid, text, text, jsonb) from public, anon;
grant execute on function public.payments_mutate(uuid, text, text, jsonb) to authenticated;
