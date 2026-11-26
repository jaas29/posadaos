-- P07 canonical finance ledger migration. Published by the coordinator after review.
-- Approved ledger sign: charge/tax/refund positive, payment negative, adjustment
-- signed, reversal exact negation. Entries int64 (symmetric); sums numeric -> text.
-- Lock order: request-key advisory lock -> reservation row -> all folios by id.
-- Never acquire an inventory/property lock after these finance locks.

alter table public.folios add column revision integer not null default 1 check(revision>=1);
alter table public.financial_entries add column reason text;
alter table public.financial_entries add column payment_method text
  check(payment_method in ('cash','bank','external'));
alter table public.financial_entries add column is_deposit boolean not null default false;
create unique index financial_entries_one_reversal on public.financial_entries(reverses_entry_id)
  where reverses_entry_id is not null;
create unique index financial_entries_one_import_opening_per_folio on public.financial_entries(folio_id)
  where source='import_opening';
create index financial_entries_folio_time on public.financial_entries(folio_id,occurred_at,id);

-- Explicit currency configuration. Do not infer/enable any real hotel currency.
-- Coordinator/owner configuration must explicitly enable real currencies later.
create table public.finance_currencies(
 property_id uuid not null references public.properties(id),
 currency text not null check(currency ~ '^[A-Z]{3}$'),
 minor_unit_scale integer not null check(minor_unit_scale between 0 and 3),
 primary key(property_id,currency)
);
-- When demo properties already exist, grant only the fictional currencies.
-- Fresh local reset inserts these through supabase/seed.sql after migrations.
insert into public.finance_currencies(property_id,currency,minor_unit_scale)
 select id,default_currency,2 from public.properties where is_fixture
 on conflict(property_id,currency) do nothing;
insert into public.finance_currencies(property_id,currency,minor_unit_scale)
 select id,'CRC',2 from public.properties where is_fixture and slug='demo-volcan'
 on conflict(property_id,currency) do nothing;
create table public.finance_requests(
 property_id uuid not null references public.properties(id),
 idempotency_key text not null check(length(idempotency_key) between 8 and 200),
 request_hash text not null,result jsonb not null,actor_id uuid not null references auth.users(id),
 created_at timestamptz not null default now(),primary key(property_id,idempotency_key)
);
create table public.finance_import_summaries(
 id uuid primary key default gen_random_uuid(),property_id uuid not null,
 reservation_id uuid not null,currency text check(currency is null or currency ~ '^[A-Z]{3}$'),
 source text not null check(length(source) between 1 and 100),
 source_reference text not null check(length(source_reference) between 1 and 200),
 source_status text not null check(length(source_status) between 1 and 100),
 total_minor text check(total_minor is null or total_minor ~ '^-?(0|[1-9][0-9]*)$'),
 paid_minor text check(paid_minor is null or paid_minor ~ '^-?(0|[1-9][0-9]*)$'),
 reported_balance_minor text check(reported_balance_minor is null or reported_balance_minor ~ '^-?(0|[1-9][0-9]*)$'),
 created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),
 foreign key(reservation_id,property_id) references public.reservations(id,property_id),
 unique(id,property_id,reservation_id),
 unique(property_id,source,source_reference)
);
create table public.finance_import_reconciliations(
 id uuid primary key default gen_random_uuid(),
 property_id uuid not null,
 reservation_id uuid not null,
 summary_id uuid not null,
 folio_id uuid not null,
 confirmed_currency char(3) not null check(confirmed_currency ~ '^[A-Z]{3}$'),
 opening_amount_minor bigint not null,
 financial_entry_id uuid references public.financial_entries(id),
 reason text not null check(length(btrim(reason)) between 1 and 1000),
 confirmed_by uuid not null references auth.users(id),
 confirmed_at timestamptz not null default now(),
 foreign key(summary_id,property_id,reservation_id)
  references public.finance_import_summaries(id,property_id,reservation_id),
 foreign key(folio_id,property_id) references public.folios(id,property_id),
 unique(property_id,summary_id),
 unique(financial_entry_id)
);
alter table public.finance_currencies enable row level security;
alter table public.finance_requests enable row level security;
alter table public.finance_import_summaries enable row level security;
alter table public.finance_import_reconciliations enable row level security;
revoke all on public.finance_currencies,public.finance_requests,public.finance_import_summaries,public.finance_import_reconciliations from public,anon,authenticated;
grant select on public.finance_currencies,public.finance_import_summaries,public.finance_import_reconciliations to authenticated;
create policy finance_currencies_read on public.finance_currencies for select to authenticated
 using((select private.has_permission(property_id,'reservations.view')));
create policy finance_import_read on public.finance_import_summaries for select to authenticated
 using((select private.has_permission(property_id,'reservations.view')));
create policy finance_import_reconciliation_read on public.finance_import_reconciliations for select to authenticated
 using((select private.has_permission(property_id,'reservations.view')));
insert into public.role_permissions(role,permission) values
 ('owner','finance.post'),('reception','finance.post'),('owner','finance.settlement_override') on conflict do nothing;

create function private.finance_append_only() returns trigger
language plpgsql security definer set search_path='' as $$
begin raise exception using errcode='42501',message='financial_history_immutable'; end;
$$;
create trigger financial_history_immutable before update or delete on public.financial_entries
 for each row execute function private.finance_append_only();
create trigger financial_import_history_immutable before update or delete on public.finance_import_summaries
 for each row execute function private.finance_append_only();
create trigger financial_import_reconciliation_immutable before update or delete on public.finance_import_reconciliations
 for each row execute function private.finance_append_only();

create function private.finance_summary(p_property_id uuid,p_reservation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('reservation_id',p_reservation_id,'folios',coalesce((select jsonb_agg(
  jsonb_build_object('folio_id',f.id,'currency',f.currency,'revision',f.revision,'balance_minor',
   coalesce((select sum(e.amount_minor)::text from public.financial_entries e where e.folio_id=f.id),'0')) order by f.id)
  from public.folios f where f.property_id=p_property_id and f.reservation_id=p_reservation_id),'[]'::jsonb),
  'unreconciled',not exists(select 1 from public.folios where property_id=p_property_id and reservation_id=p_reservation_id)
   or exists(select 1 from public.finance_import_summaries s where s.property_id=p_property_id and s.reservation_id=p_reservation_id
    and not exists(select 1 from public.finance_import_reconciliations r where r.property_id=s.property_id and r.summary_id=s.id)));
$$;
-- Atomic checkout reader, called only from coordinator-owned lifecycle transactions.
-- Caller already holds inventory/property lock, then this reservation row lock.
create function private.finance_reservation_summary(p_property_id uuid,p_reservation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
 if not private.has_permission(p_property_id,'reservations.view') then raise exception using errcode='PT403',message='permission_denied'; end if;
 perform 1 from public.reservations where id=p_reservation_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
 perform 1 from public.folios where property_id=p_property_id and reservation_id=p_reservation_id order by id for update;
 return private.finance_summary(p_property_id,p_reservation_id);
end;
$$;
create function public.finance_reservation_summary(p_property_id uuid,p_reservation_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not private.has_permission(p_property_id,'reservations.view') then raise exception using errcode='PT403',message='permission_denied'; end if;
 if not exists(select 1 from public.reservations where id=p_reservation_id and property_id=p_property_id) then
  raise exception using errcode='PT404',message='reservation_not_found'; end if;
 return private.finance_summary(p_property_id,p_reservation_id);
end;
$$;
create function public.finance_get_folio(p_property_id uuid,p_folio_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_folio public.folios%rowtype;
begin
 if not private.has_permission(p_property_id,'reservations.view') then raise exception using errcode='PT403',message='permission_denied'; end if;
 select * into v_folio from public.folios where property_id=p_property_id and id=p_folio_id;
 if not found then raise exception using errcode='PT404',message='folio_not_found'; end if;
 return jsonb_build_object('folio_id',v_folio.id,'reservation_id',v_folio.reservation_id,'currency',v_folio.currency,'revision',v_folio.revision,
  'balance_minor',coalesce((select sum(e.amount_minor)::text from public.financial_entries e where e.folio_id=v_folio.id),'0'),
  'entries',coalesce((select jsonb_agg((to_jsonb(e)-'amount_minor')||jsonb_build_object('amount_minor',e.amount_minor::text)
   order by e.occurred_at,e.id) from public.financial_entries e where e.folio_id=v_folio.id),'[]'::jsonb),
  'import_summaries',coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('reconciliation',case when r.id is null then null else
   jsonb_build_object('id',r.id,'folio_id',r.folio_id,'currency',r.confirmed_currency,'opening_amount_minor',r.opening_amount_minor::text,
    'financial_entry_id',r.financial_entry_id,'reason',r.reason,'confirmed_by',r.confirmed_by,'confirmed_at',r.confirmed_at) end)
   order by s.created_at,s.id) from public.finance_import_summaries s left join public.finance_import_reconciliations r
    on r.property_id=s.property_id and r.summary_id=s.id
   where s.property_id=v_folio.property_id and s.reservation_id=v_folio.reservation_id),'[]'::jsonb));
end;
$$;

-- All staff mutations in one typed RPC: action open/post/reverse/import_summary.
-- Monetary input is JSON string, validated before bigint conversion; raw JSON
-- numeric input is rejected even if its apparent value is an integer.
create function public.finance_mutate(p_property_id uuid,p_action text,p_idempotency_key text,p_payload jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
 v_permission text;v_hash text;v_request public.finance_requests%rowtype;
 v_reservation_id uuid;v_folio public.folios%rowtype;v_target public.financial_entries%rowtype;
 v_entry_id uuid;v_evidence_id uuid;v_result jsonb;v_amount bigint;v_kind public.financial_entry_kind;
 v_currency text;v_reason text;v_description text;v_method text;v_deposit boolean;v_source_reference text;v_occurred_at timestamptz;
begin
 if auth.uid() is null then raise exception using errcode='PT401',message='not_authenticated'; end if;
 if p_action not in ('open','post','reverse','import_summary') or p_action is null then
  raise exception using errcode='PT422',message='validation_failed',detail='action_invalid'; end if;
 v_permission:=case when p_action='reverse' then 'finance.reverse' when p_action='import_summary' then 'migration.execute'
  when p_payload->>'kind'='payment' then 'payments.record' when p_payload->>'kind'='refund' then 'finance.refund'
  when p_payload->>'kind'='adjustment' then 'finance.reverse' else 'finance.post' end;
 if not private.has_permission(p_property_id,v_permission) then raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200 then
  raise exception using errcode='PT422',message='validation_failed',detail='key_invalid'; end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then raise exception using errcode='PT422',message='validation_failed',detail='payload_invalid'; end if;
 v_hash:=md5(jsonb_build_object('action',p_action,'payload',p_payload)::text);
 perform pg_advisory_xact_lock(hashtextextended('finance-request:'||p_property_id::text||':'||p_idempotency_key,0));
 select * into v_request from public.finance_requests where property_id=p_property_id and idempotency_key=p_idempotency_key;
 if found then
  if v_request.request_hash<>v_hash then raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
  return v_request.result||'{"replayed":true}'::jsonb;
 end if;
 if p_action in ('open','import_summary') then v_reservation_id:=(p_payload->>'reservation_id')::uuid;
 else
  select * into v_folio from public.folios where id=(p_payload->>'folio_id')::uuid and property_id=p_property_id;
  if not found then raise exception using errcode='PT404',message='folio_not_found'; end if;
  v_reservation_id:=v_folio.reservation_id;
 end if;
 perform 1 from public.reservations where id=v_reservation_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
 perform 1 from public.folios where property_id=p_property_id and reservation_id=v_reservation_id order by id for update;
 -- Recheck privileges after any lock wait.
 if not private.has_permission(p_property_id,v_permission) then raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_action not in ('open','import_summary') then select * into v_folio from public.folios where id=v_folio.id; end if;

 if p_action='open' then
  v_currency:=p_payload->>'currency';
  if not exists(select 1 from public.finance_currencies where property_id=p_property_id and currency=v_currency) then
   raise exception using errcode='PT422',message='validation_failed',detail='currency_not_configured'; end if;
  insert into public.folios(property_id,reservation_id,currency) values(p_property_id,v_reservation_id,v_currency)
   on conflict(reservation_id,currency) do nothing;
  select * into v_folio from public.folios where reservation_id=v_reservation_id and currency=v_currency;
  v_result:=jsonb_build_object('folio_id',v_folio.id,'revision',v_folio.revision,'replayed',false);
 elsif p_action='import_summary' then
  if length(coalesce(p_payload->>'source','')) not between 1 and 100 or length(coalesce(p_payload->>'source_reference','')) not between 1 and 200
   or length(coalesce(p_payload->>'source_status','')) not between 1 and 100 then
   raise exception using errcode='PT422',message='validation_failed',detail='evidence_invalid'; end if;
  if exists(select 1 from jsonb_each(p_payload) x where x.key in ('total_minor','paid_minor','reported_balance_minor') and x.value<>'null'::jsonb
    and (jsonb_typeof(x.value)<>'string' or length(x.value#>>'{}')>80 or (x.value#>>'{}') !~ '^-?(0|[1-9][0-9]*)$')) then
   raise exception using errcode='PT422',message='validation_failed',detail='amount_invalid'; end if;
  if exists(select 1 from public.finance_import_summaries where property_id=p_property_id and source=p_payload->>'source' and source_reference=p_payload->>'source_reference') then
   raise exception using errcode='PT422',message='validation_failed',detail='evidence_already_recorded'; end if;
  insert into public.finance_import_summaries(property_id,reservation_id,currency,source,source_reference,source_status,total_minor,paid_minor,reported_balance_minor,created_by)
  values(p_property_id,v_reservation_id,p_payload->>'currency',p_payload->>'source',p_payload->>'source_reference',p_payload->>'source_status',
   p_payload->>'total_minor',p_payload->>'paid_minor',p_payload->>'reported_balance_minor',auth.uid()) returning id into v_evidence_id;
  v_result:=jsonb_build_object('evidence_id',v_evidence_id,'replayed',false);
 else
  v_reason:=nullif(btrim(p_payload->>'reason'),'');
  if v_reason is null or length(v_reason)>1000 then raise exception using errcode='PT422',message='validation_failed',detail='reason_invalid'; end if;
  if p_action='reverse' then
   select * into v_target from public.financial_entries where id=(p_payload->>'entry_id')::uuid
    and property_id=p_property_id and folio_id=v_folio.id and currency=v_folio.currency;
   if not found then raise exception using errcode='PT404',message='entry_not_found'; end if;
   if v_target.kind='reversal' then raise exception using errcode='PT422',message='validation_failed',detail='reversal_of_reversal'; end if;
   if exists(select 1 from public.financial_entries where reverses_entry_id=v_target.id) then
    raise exception using errcode='PT422',message='validation_failed',detail='entry_already_reversed'; end if;
   if v_target.amount_minor=-9223372036854775808 then raise exception using errcode='PT422',message='validation_failed',detail='amount_out_of_range'; end if;
   v_amount:=-v_target.amount_minor;v_kind:='reversal';v_description:='Reversión: '||left(v_target.description,289);
   v_currency:=v_target.currency;v_method:=v_target.payment_method;v_deposit:=false;v_source_reference:=v_target.source_reference;v_occurred_at:=clock_timestamp();
  else
   v_kind:=(p_payload->>'kind')::public.financial_entry_kind;
   if v_kind is null or v_kind not in ('charge','tax','payment','refund','adjustment') then raise exception using errcode='PT422',message='validation_failed',detail='kind_invalid'; end if;
   if jsonb_typeof(p_payload->'amount_minor') is distinct from 'string' or length(p_payload->>'amount_minor')>20
    or (p_payload->>'amount_minor') !~ '^-?(0|[1-9][0-9]*)$' then
    raise exception using errcode='PT422',message='validation_failed',detail='amount_invalid'; end if;
   v_amount:=(p_payload->>'amount_minor')::bigint;
   if v_amount=0 or v_amount=-9223372036854775808 or (v_kind in ('charge','tax','refund') and v_amount<0)
    or (v_kind='payment' and v_amount>0) then raise exception using errcode='PT422',message='validation_failed',detail='amount_sign_invalid'; end if;
   v_currency:=p_payload->>'currency';
   if v_currency is distinct from v_folio.currency::text then raise exception using errcode='PT422',message='validation_failed',detail='currency_mismatch'; end if;
   if not exists(select 1 from public.finance_currencies where property_id=p_property_id and currency=v_currency) then
    raise exception using errcode='PT422',message='validation_failed',detail='currency_not_configured'; end if;
   v_description:=nullif(btrim(p_payload->>'description'),'');v_method:=p_payload->>'payment_method';
   v_deposit:=coalesce((p_payload->>'is_deposit')::boolean,false);v_source_reference:=nullif(btrim(p_payload->>'source_reference'),'');
   v_occurred_at:=coalesce((p_payload->>'occurred_at')::timestamptz,clock_timestamp());
   if v_description is null or length(v_description)>300 or length(v_source_reference)>200 or v_occurred_at>clock_timestamp()+interval '1 minute' then
    raise exception using errcode='PT422',message='validation_failed',detail='entry_invalid'; end if;
   if v_kind in ('payment','refund') and (v_method is null or v_method not in ('cash','bank','external')) then
    raise exception using errcode='PT422',message='validation_failed',detail='payment_method_invalid'; end if;
   if v_kind not in ('payment','refund') and v_method is not null or v_deposit and v_kind<>'payment'
     or v_method='external' and v_source_reference is null then raise exception using errcode='PT422',message='validation_failed',detail='entry_invalid'; end if;
  end if;
  insert into public.financial_entries(property_id,folio_id,kind,amount_minor,currency,description,reverses_entry_id,source,source_reference,created_by,occurred_at,reason,payment_method,is_deposit)
  values(p_property_id,v_folio.id,v_kind,v_amount,v_currency,v_description,case when p_action='reverse' then v_target.id else null end,
   'manual',v_source_reference,auth.uid(),v_occurred_at,v_reason,v_method,v_deposit) returning id into v_entry_id;
  update public.folios set revision=revision+1 where id=v_folio.id returning * into v_folio;
  v_result:=jsonb_build_object('folio_id',v_folio.id,'entry_id',v_entry_id,'revision',v_folio.revision,'replayed',false);
 end if;
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),'finance.'||p_action,case when p_action='import_summary' then 'finance_import_summary' else 'folio' end,
  coalesce(v_evidence_id,v_folio.id),jsonb_build_object('result',v_result,'reason',v_reason));
 insert into public.finance_requests(property_id,idempotency_key,request_hash,result,actor_id) values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='PT422',message='validation_failed',detail='payload_invalid';
end;
$$;
-- Explicit reconciliation of one imported summary. This accepts only the
-- source-reported balance after a deliberate owner/elevated confirmation;
-- it never derives a balance from total minus paid or auto-posts imports.
create function public.finance_reconcile_import(
 p_property_id uuid,p_summary_id uuid,p_idempotency_key text,p_currency text,
 p_opening_amount_minor text,p_reason text,p_confirm_reported_balance boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 v_hash text;v_request public.finance_requests%rowtype;v_reservation_id uuid;
 v_summary public.finance_import_summaries%rowtype;v_folio public.folios%rowtype;
 v_entry_id uuid;v_reconciliation_id uuid;v_result jsonb;v_amount bigint;
begin
 if auth.uid() is null then raise exception using errcode='PT401',message='not_authenticated'; end if;
 if not private.has_permission(p_property_id,'finance.reverse') then
  raise exception using errcode='PT403',message='permission_denied'; end if;
 if p_idempotency_key is null or length(p_idempotency_key) not between 8 and 200
  or p_reason is null or length(btrim(p_reason)) not between 1 and 1000
  or p_confirm_reported_balance is distinct from true
  or p_currency is null or p_currency !~ '^[A-Z]{3}$'
  or p_opening_amount_minor is null or length(p_opening_amount_minor)>20
  or p_opening_amount_minor !~ '^-?(0|[1-9][0-9]*)$' then
  raise exception using errcode='PT422',message='validation_failed',detail='reconciliation_input_invalid'; end if;
 v_hash:=md5(jsonb_build_object('action','reconcile_import','summary_id',p_summary_id,'currency',p_currency,
  'opening_amount_minor',p_opening_amount_minor,'reason',p_reason,'confirm_reported_balance',p_confirm_reported_balance)::text);
 perform pg_advisory_xact_lock(hashtextextended('finance-request:'||p_property_id::text||':'||p_idempotency_key,0));
 select * into v_request from public.finance_requests where property_id=p_property_id and idempotency_key=p_idempotency_key;
 if found then
  if v_request.request_hash<>v_hash then raise exception using errcode='PT409',message='idempotency_key_reused'; end if;
  return v_request.result||'{"replayed":true}'::jsonb;
 end if;
 select reservation_id into v_reservation_id from public.finance_import_summaries
  where id=p_summary_id and property_id=p_property_id;
 if not found then raise exception using errcode='PT404',message='import_summary_not_found'; end if;
 perform 1 from public.reservations where id=v_reservation_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='reservation_not_found'; end if;
 perform 1 from public.folios where property_id=p_property_id and reservation_id=v_reservation_id order by id for update;
 select * into v_summary from public.finance_import_summaries where id=p_summary_id and property_id=p_property_id for update;
 if not found then raise exception using errcode='PT404',message='import_summary_not_found'; end if;
 if not private.has_permission(p_property_id,'finance.reverse') then
  raise exception using errcode='PT403',message='permission_denied'; end if;
 if v_summary.reported_balance_minor is null then
  raise exception using errcode='PT422',message='validation_failed',detail='reported_balance_missing'; end if;
 if v_summary.currency is not null and v_summary.currency is distinct from p_currency then
  raise exception using errcode='PT422',message='validation_failed',detail='source_currency_mismatch'; end if;
 if not exists(select 1 from public.finance_currencies where property_id=p_property_id and currency=p_currency) then
  raise exception using errcode='PT422',message='validation_failed',detail='currency_not_configured'; end if;
 if exists(select 1 from public.finance_import_reconciliations where property_id=p_property_id and summary_id=p_summary_id) then
  raise exception using errcode='PT409',message='import_summary_already_reconciled'; end if;
 if exists(select 1 from public.finance_import_summaries s where s.property_id=p_property_id
  and s.reservation_id=v_reservation_id and s.id<>p_summary_id
  and (s.currency=p_currency or s.currency is null)) then
  raise exception using errcode='PT409',message='multiple_import_summaries_need_batch_reconciliation'; end if;
 begin
  v_amount:=p_opening_amount_minor::bigint;
  if v_amount=-9223372036854775808 then raise exception using errcode='PT422',message='validation_failed',detail='amount_out_of_range'; end if;
  if v_amount is distinct from v_summary.reported_balance_minor::bigint then
   raise exception using errcode='PT422',message='validation_failed',detail='reported_balance_mismatch'; end if;
 exception when numeric_value_out_of_range then
  raise exception using errcode='PT422',message='validation_failed',detail='amount_out_of_range';
 end;
 insert into public.folios(property_id,reservation_id,currency)
  values(p_property_id,v_reservation_id,p_currency) on conflict(reservation_id,currency) do nothing;
 select * into v_folio from public.folios where property_id=p_property_id and reservation_id=v_reservation_id
  and currency=p_currency for update;
 if not found then raise exception using errcode='PT500',message='folio_open_failed'; end if;
 if exists(select 1 from public.financial_entries where folio_id=v_folio.id) then
  raise exception using errcode='PT409',message='folio_has_existing_entries'; end if;
 if v_amount<>0 then
  insert into public.financial_entries(property_id,folio_id,kind,amount_minor,currency,description,reverses_entry_id,
   source,source_reference,created_by,occurred_at,reason,payment_method,is_deposit)
  values(p_property_id,v_folio.id,'adjustment',v_amount,p_currency,'Saldo inicial importado',null,
   'import_opening',p_summary_id::text,auth.uid(),clock_timestamp(),btrim(p_reason),null,false)
  returning id into v_entry_id;
  update public.folios set revision=revision+1 where id=v_folio.id returning * into v_folio;
 end if;
 insert into public.finance_import_reconciliations(property_id,reservation_id,summary_id,folio_id,confirmed_currency,
  opening_amount_minor,financial_entry_id,reason,confirmed_by)
 values(p_property_id,v_reservation_id,p_summary_id,v_folio.id,p_currency,v_amount,v_entry_id,btrim(p_reason),auth.uid())
 returning id into v_reconciliation_id;
 insert into public.audit_events(property_id,actor_id,action,record_type,record_id,details)
 values(p_property_id,auth.uid(),'finance.reconcile_import','finance_import_summary',p_summary_id,
  jsonb_build_object('reconciliation_id',v_reconciliation_id,'folio_id',v_folio.id,'currency',p_currency,
   'opening_amount_minor',v_amount::text,'financial_entry_id',v_entry_id,'reason',btrim(p_reason)));
 v_result:=jsonb_build_object('summary_id',p_summary_id,'reconciliation_id',v_reconciliation_id,'folio_id',v_folio.id,
  'currency',p_currency,'opening_amount_minor',v_amount::text,'financial_entry_id',v_entry_id,
  'revision',v_folio.revision,'replayed',false);
 insert into public.finance_requests(property_id,idempotency_key,request_hash,result,actor_id)
 values(p_property_id,p_idempotency_key,v_hash,v_result,auth.uid());
 return v_result;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='PT422',message='validation_failed',detail='reconciliation_input_invalid';
end;
$$;

revoke all on function private.finance_append_only(),private.finance_summary(uuid,uuid),private.finance_reservation_summary(uuid,uuid) from public,anon,authenticated;
revoke all on function public.finance_reservation_summary(uuid,uuid),public.finance_get_folio(uuid,uuid),public.finance_mutate(uuid,text,text,jsonb),
 public.finance_reconcile_import(uuid,uuid,text,text,text,text,boolean) from public,anon;
grant execute on function public.finance_reservation_summary(uuid,uuid),public.finance_get_folio(uuid,uuid),public.finance_mutate(uuid,text,text,jsonb),
 public.finance_reconcile_import(uuid,uuid,text,text,text,text,boolean) to authenticated;
