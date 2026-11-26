-- P15: Expedia on the P14 OTA channel module.
--
-- * Widens public.ota_provider to 'expedia': settings, mappings, reservation lineage, receipts,
--   conflicts, ARI planning, messaging intake/send and the delivery trigger are provider-neutral
--   and apply unchanged.
-- * Expedia-specific step: after a channel booking is created, PosadaOS returns its own
--   confirmation code to the provider. This is queued as a durable outbound
--   'reservation.confirm' P13 job INSIDE the reservation transaction (rollback = no job).
--   The provider mechanism ("reservation update" via GraphQL) exists in the public Expedia
--   lodging hub; the exact operation and fields are ASSUMED (docs/reports/P15.md).
--   Lock order: called from private.ota_ingest_core after the inventory lock (business first),
--   one unscoped enqueue.
-- Nothing here talks to Expedia and nothing here is certified.

alter domain public.ota_provider drop constraint ota_provider_known;
alter domain public.ota_provider add constraint ota_provider_known check (value in ('booking', 'expedia'));

create or replace function private.ota_after_reservation_created(p_property_id uuid, p_provider text,
  p_reservation_id uuid, p_code text, p_external_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_account text; v_normalized jsonb;
begin
  if p_provider <> 'expedia' then return; end if;
  v_account := private.ota_enabled_account(p_property_id, p_provider);
  if v_account is null then return; end if;
  v_normalized := jsonb_build_object('hotelId', v_account, 'externalReservationId', p_external_id,
    'confirmationCode', p_code, 'reservationId', p_reservation_id);
  perform private.channel_enqueue(jsonb_build_object(
    'property_id', p_property_id, 'direction', 'outbound', 'provider', p_provider,
    'account_ref', v_account, 'kind', 'reservation.confirm',
    'dedupe_key', 'outbox:v1:' || p_provider || ':' || v_account || ':confirm:' || p_external_id,
    'payload_version', 1, 'payload_hash', private.ota_sha256(v_normalized::text),
    'normalized', v_normalized, 'correlation_id', p_reservation_id::text,
    'causation_id', 'ota:' || p_provider || ':' || p_external_id,
    -- Setting the same confirmation code twice has the same effect (assumed idempotent).
    'retry_safety', 'provider_idempotent', 'max_attempts', 8));
end;
$$;
revoke all on function private.ota_after_reservation_created(uuid, text, uuid, text, text)
  from public, anon, authenticated;
