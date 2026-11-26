-- P18: read-only hotel AI suggestions (A16). Delegated single migration.
--
-- Scope:
--   * assistant_settings: per-property configurable hotel facts (check-in time, parking,
--     pets, policies...) used to ground suggestions, plus whether the deterministic
--     demonstration provider may answer for a fictional property. No secrets are stored
--     here; the model API key stays in server environment configuration.
--   * assistant_suggestions: audit of every suggestion attempt (kind, outcome, provider,
--     model, token usage, estimated cost, record references, grounding flags). The text of a
--     suggestion is NOT stored: only its SHA-256 and length, so guest content and drafts are
--     not duplicated into a second table (data minimization). Rows are append-only.
--
-- The assistant performs zero business writes. Its only write is
-- public.record_assistant_suggestion, which inserts one audit row for the calling staff
-- member after rechecking membership and the permission the suggestion kind requires.
-- It never touches reservations, guests, stays, rates, folios, messages, drafts or tasks.
-- Error contract as P01/P10: PT401/PT403 message=code; PT422 detail=reason.

create table public.assistant_settings (
  property_id uuid primary key references public.properties (id) on delete cascade,
  -- Array of {key, topic, es, en?}. Validated again by the application (zod).
  hotel_facts jsonb not null default '[]'::jsonb check (jsonb_typeof(hotel_facts) = 'array'),
  -- The deterministic demonstration provider only ever answers for is_fixture properties
  -- in local mode; the application enforces both conditions as well.
  fixture_provider boolean not null default false,
  daily_request_limit integer not null default 200 check (daily_request_limit between 1 and 10000),
  updated_at timestamptz not null default now()
);

create table public.assistant_suggestions (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties (id) on delete cascade,
  actor_id uuid not null references auth.users (id),
  kind text not null check (kind in ('reply_draft', 'stay_summary', 'staff_answer')),
  -- Thread (reply_draft) or reservation (stay_summary); null for staff questions.
  subject_id uuid,
  outcome text not null check (outcome in (
    'suggested', 'flagged', 'refused', 'timeout', 'rate_limited', 'failed', 'limit_reached'
  )),
  provider text not null check (length(provider) between 1 and 40),
  model text not null check (length(model) between 1 and 100),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  -- Estimated cost in millionths of a US dollar (provider list price at build time).
  cost_micro_usd bigint not null default 0 check (cost_micro_usd >= 0),
  latency_ms integer not null default 0 check (latency_ms >= 0),
  tool_calls integer not null default 0 check (tool_calls >= 0),
  reference_ids jsonb not null default '[]'::jsonb check (jsonb_typeof(reference_ids) = 'array'),
  flags jsonb not null default '[]'::jsonb check (jsonb_typeof(flags) = 'array'),
  suggestion_sha256 text check (suggestion_sha256 is null or suggestion_sha256 ~ '^[0-9a-f]{64}$'),
  suggestion_length integer check (suggestion_length is null or suggestion_length between 0 and 20000),
  created_at timestamptz not null default now()
);

create index assistant_suggestions_property_time_idx
  on public.assistant_suggestions (property_id, created_at desc);

alter table public.assistant_settings enable row level security;
alter table public.assistant_suggestions enable row level security;

revoke all on public.assistant_settings, public.assistant_suggestions from public, anon, authenticated;
grant select on public.assistant_settings, public.assistant_suggestions to authenticated;

create policy assistant_settings_select on public.assistant_settings for select to authenticated
  using ((select private.is_member(property_id)));

-- Staff see the property's suggestion audit (needed for the daily request limit).
create policy assistant_suggestions_select on public.assistant_suggestions for select to authenticated
  using ((select private.is_member(property_id)));

create function public.record_assistant_suggestion(
  p_property_id uuid,
  p_kind text,
  p_outcome text,
  p_provider text,
  p_model text,
  p_usage jsonb,
  p_reference_ids jsonb,
  p_flags jsonb,
  p_subject_id uuid default null,
  p_suggestion_sha256 text default null,
  p_suggestion_length integer default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_id uuid;
  v_permission text;
begin
  if auth.uid() is null then
    raise exception using errcode = 'PT401', message = 'not_authenticated';
  end if;
  v_permission := case p_kind
    when 'reply_draft' then 'messages.send'
    when 'stay_summary' then 'reservations.view'
    when 'staff_answer' then 'reservations.view'
  end;
  if v_permission is null then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'kind_invalid';
  end if;
  if not private.has_permission(p_property_id, v_permission) then
    raise exception using errcode = 'PT403', message = 'permission_denied';
  end if;
  if p_usage is null or jsonb_typeof(p_usage) <> 'object' then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'usage_invalid';
  end if;
  if jsonb_typeof(coalesce(p_reference_ids, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_reference_ids, '[]'::jsonb)) > 100
     or jsonb_typeof(coalesce(p_flags, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_flags, '[]'::jsonb)) > 50 then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'references_invalid';
  end if;

  insert into public.assistant_suggestions (
    property_id, actor_id, kind, subject_id, outcome, provider, model,
    input_tokens, output_tokens, cost_micro_usd, latency_ms, tool_calls,
    reference_ids, flags, suggestion_sha256, suggestion_length
  ) values (
    p_property_id, auth.uid(), p_kind, p_subject_id, p_outcome, p_provider, p_model,
    greatest(coalesce((p_usage ->> 'input_tokens')::integer, 0), 0),
    greatest(coalesce((p_usage ->> 'output_tokens')::integer, 0), 0),
    greatest(coalesce((p_usage ->> 'cost_micro_usd')::bigint, 0), 0),
    greatest(coalesce((p_usage ->> 'latency_ms')::integer, 0), 0),
    greatest(coalesce((p_usage ->> 'tool_calls')::integer, 0), 0),
    coalesce(p_reference_ids, '[]'::jsonb), coalesce(p_flags, '[]'::jsonb),
    p_suggestion_sha256, p_suggestion_length
  ) returning id into v_id;
  return v_id;
exception
  when check_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'PT422', message = 'validation_failed', detail = 'audit_invalid';
end;
$$;

revoke all on function public.record_assistant_suggestion(
  uuid, text, text, text, text, jsonb, jsonb, jsonb, uuid, text, integer
) from public, anon;
grant execute on function public.record_assistant_suggestion(
  uuid, text, text, text, text, jsonb, jsonb, jsonb, uuid, text, integer
) to authenticated;
