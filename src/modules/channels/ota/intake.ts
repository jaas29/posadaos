// Worker-side OTA intake and synchronization over a trusted SQL connection:
// - inbound handlers for the P13 inbox (reservation notify, guest message), each calling one
//   idempotent SQL entry point keyed by the job's stable idempotency key;
// - one sync pass: plan ARI snapshots, then pull each enabled account's provider, store every
//   item in the durable inbox and only then acknowledge to the provider.
import { hashNormalized } from "../keys";
import type { SqlQueryable } from "../postgres-repository";
import type { ChannelService } from "../service";
import type { HandlerOutcome, InboundHandler } from "../types";
import type { OtaConnector } from "./connector";
import {
  OTA_MESSAGE_KIND,
  OTA_RESERVATION_KIND,
  isOtaProvider,
  otaMessageSchema,
  otaReservationSchema,
  type OtaProvider,
} from "./types";

function sqlState(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error ? String(error.code) : null;
}

function sqlFailure(error: unknown): HandlerOutcome {
  const state = sqlState(error);
  // Contract errors are permanent for this payload; anything else is a store problem.
  if (state === "PT409") return { kind: "terminal", code: "idempotency_key_reused" };
  if (state === "PT422") return { kind: "terminal", code: "ota_event_rejected" };
  return { kind: "retryable", code: "ota_store_unavailable" };
}

export function createOtaInboundHandlers(sql: SqlQueryable): Record<string, InboundHandler> {
  const reservation: InboundHandler = async (job, ctx) => {
    if (!isOtaProvider(job.provider)) return { kind: "terminal", code: "provider_invalid" };
    const parsed = otaReservationSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "ota_payload_invalid" };
    try {
      const { rows } = await sql.query(
        "select public.ota_ingest_reservation($1, $2, $3, $4, $5::jsonb) as r",
        [
          job.propertyId,
          job.provider,
          job.accountRef,
          ctx.idempotencyKey,
          JSON.stringify(parsed.data),
        ],
      );
      const r = (rows[0] as { r: { reservation_id?: string; conflict_id?: string } }).r;
      // Every recorded outcome (including a retained conflict) completes the inbox job.
      return { kind: "succeeded", externalRef: r.reservation_id ?? r.conflict_id ?? null };
    } catch (error) {
      return sqlFailure(error);
    }
  };
  const message: InboundHandler = async (job, ctx) => {
    if (!isOtaProvider(job.provider)) return { kind: "terminal", code: "provider_invalid" };
    const parsed = otaMessageSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "ota_payload_invalid" };
    try {
      const { rows } = await sql.query(
        "select public.ota_ingest_message($1, $2, $3, $4, $5::jsonb) as r",
        [
          job.propertyId,
          job.provider,
          job.accountRef,
          ctx.idempotencyKey,
          JSON.stringify(parsed.data),
        ],
      );
      const r = (rows[0] as { r: { message_id?: string } }).r;
      return { kind: "succeeded", externalRef: r.message_id ?? null };
    } catch (error) {
      return sqlFailure(error);
    }
  };
  return { [OTA_RESERVATION_KIND]: reservation, [OTA_MESSAGE_KIND]: message };
}

export interface OtaSyncSummary {
  ari: { enqueued: number; unchanged: number } | { error: string };
  accounts: {
    provider: OtaProvider;
    accountRef: string;
    outcome: "pulled" | "no_runtime" | "pull_failed" | "intake_failed" | "ack_failed";
    code?: string;
    reservations?: number;
    messages?: number;
  }[];
}

export function createOtaSync(deps: {
  sql: SqlQueryable;
  channels: ChannelService;
  connectors: Partial<Record<OtaProvider, OtaConnector>>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function recordPull(propertyId: string, provider: string, ok: boolean, code: string) {
    await deps.sql
      .query("select public.ota_record_pull($1, $2, $3, $4)", [propertyId, provider, ok, code])
      .catch(() => undefined);
  }

  /** One pass. Safe to repeat: ARI is coalesced and every intake is deduplicated. */
  async function runOnce(propertyId: string | null = null): Promise<OtaSyncSummary> {
    let ari: OtaSyncSummary["ari"];
    try {
      const { rows } = await deps.sql.query("select public.ota_ari_plan($1) as r", [propertyId]);
      ari = (rows[0] as { r: { enqueued: number; unchanged: number } }).r;
    } catch (error) {
      ari = { error: sqlState(error) ?? "ota_store_unavailable" };
    }
    const accounts: OtaSyncSummary["accounts"] = [];
    let rows: unknown[] = [];
    try {
      ({ rows } = await deps.sql.query(
        `select property_id, provider, account_ref from public.channel_accounts
         where enabled and channel = provider and provider in ('booking', 'expedia')
           and ($1::uuid is null or property_id = $1::uuid) order by property_id, provider`,
        [propertyId],
      ));
    } catch {
      return { ari, accounts };
    }
    for (const row of rows as { property_id: string; provider: string; account_ref: string }[]) {
      if (!isOtaProvider(row.provider)) continue;
      const connector = deps.connectors[row.provider];
      const base = { provider: row.provider, accountRef: row.account_ref };
      if (!connector) {
        accounts.push({ ...base, outcome: "no_runtime" });
        continue;
      }
      const pulled = await connector.pull(row.account_ref);
      if (pulled.status !== "ok") {
        await recordPull(row.property_id, row.provider, false, pulled.code);
        accounts.push({ ...base, outcome: "pull_failed", code: pulled.code });
        continue;
      }
      let stored = true;
      const receivedAt = now();
      for (const r of pulled.reservations) {
        const normalized = r as unknown as Record<string, unknown>;
        const result = await deps.channels.ingestInbound({
          provider: row.provider,
          accountRef: row.account_ref,
          propertyId: row.property_id,
          kind: OTA_RESERVATION_KIND,
          providerReference: r.externalReservationId,
          providerVersion: String(r.version),
          payloadVersion: 1,
          payloadHash: hashNormalized(normalized),
          normalized,
          correlationId: `${row.provider}-res-${r.externalReservationId}`.slice(0, 128),
          receivedAt,
        });
        // A conflicting reuse is recorded by P13 as a dedupe_conflict event (visible); it is
        // still "stored" in the sense that nothing will be lost by acknowledging.
        if (result.status !== "ok" && result.status !== "conflict") stored = false;
      }
      for (const m of pulled.messages) {
        const normalized = m as unknown as Record<string, unknown>;
        const result = await deps.channels.ingestInbound({
          provider: row.provider,
          accountRef: row.account_ref,
          propertyId: row.property_id,
          kind: OTA_MESSAGE_KIND,
          providerEventId: m.externalMessageId,
          payloadVersion: 1,
          payloadHash: hashNormalized(normalized),
          normalized,
          correlationId: `${row.provider}-msg-${m.externalMessageId}`.slice(0, 128),
          receivedAt,
        });
        if (result.status !== "ok" && result.status !== "conflict") stored = false;
      }
      if (!stored) {
        // Not acknowledged: the provider keeps the items and the next pull retries them.
        await recordPull(row.property_id, row.provider, false, "inbox_unavailable");
        accounts.push({ ...base, outcome: "intake_failed", code: "inbox_unavailable" });
        continue;
      }
      const ack = await connector.acknowledge(row.account_ref, pulled.receipt);
      await recordPull(row.property_id, row.provider, ack.ok, ack.ok ? "ok" : ack.code);
      accounts.push({
        ...base,
        outcome: ack.ok ? "pulled" : "ack_failed",
        code: ack.ok ? undefined : ack.code,
        reservations: pulled.reservations.length,
        messages: pulled.messages.length,
      });
    }
    return { ari, accounts };
  }

  return { runOnce };
}
