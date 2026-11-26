-- A trusted installation-wide infrastructure role; never granted to authenticator,
-- authenticated or anon. Provision LOGIN/password separately in the secret manager.
do $$ begin
  if not exists (select from pg_roles where rolname = 'posada_runtime') then
    create role posada_runtime nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
end $$;
grant usage on schema public, private to posada_runtime;
grant execute on function private.channel_enqueue(jsonb),
  public.channel_claim(text, integer, integer), public.channel_start_dispatch(uuid, uuid),
  public.channel_extend_lease(uuid, uuid, integer), public.channel_finish(uuid, uuid, jsonb),
  private.messaging_ingest_email(uuid, text, jsonb),
  private.ingest_message_event(uuid, text, text, text, text, text, text, text, jsonb, timestamptz),
  private.whatsapp_apply_status(uuid, text, text, text, text),
  private.payments_apply_evidence(text, jsonb, uuid),
  public.ota_ari_plan(uuid), public.ota_record_pull(uuid, text, boolean, text),
  public.ota_ingest_reservation(uuid, text, text, text, jsonb),
  public.ota_ingest_message(uuid, text, text, text, jsonb)
  to posada_runtime;
-- No business-table DML or operator RPC grants. Infrastructure may see queue bodies,
-- account routing and payment state across this installation, never staff sessions.
grant select on public.channel_jobs, public.channel_job_events to posada_runtime;
grant select (property_id, provider, channel, account_ref, enabled) on public.channel_accounts to posada_runtime;
grant select on public.payment_attempts, public.payment_refunds to posada_runtime;
create policy runtime_jobs_read on public.channel_jobs for select to posada_runtime using (true);
create policy runtime_events_read on public.channel_job_events for select to posada_runtime using (true);
create policy runtime_accounts_read on public.channel_accounts for select to posada_runtime using (true);
create policy runtime_attempts_read on public.payment_attempts for select to posada_runtime using (true);
create policy runtime_refunds_read on public.payment_refunds for select to posada_runtime using (true);
-- Existing simulated processor stores its fake provider state here. These are not
-- financial tables. Its runtime remains refused by the provider config in live/demo.
grant select, insert on public.payment_test_refunds to posada_runtime;
grant select on public.payment_test_checkouts to posada_runtime;
create policy runtime_test_refunds_read on public.payment_test_refunds for select to posada_runtime using (true);
create policy runtime_test_refunds_insert on public.payment_test_refunds for insert to posada_runtime with check (true);
create policy runtime_test_checkouts_read on public.payment_test_checkouts for select to posada_runtime using (true);
