// Nestiz inbound intake and periodic sync (worker side, trusted SQL connection).
//   * inbound handler: one Nestiz booking event -> public.ota_ingest_reservation('nestiz'),
//     idempotent by the P13 job key; conflicts (overbooking, unmapped room) are retained for
//     staff, never dropped.
//   * runOnce: daily full calendar resync, mirror planning, ARI planning, then read
//     GET /bookings from the saved cursor; the cursor advances only after every booking of a
//     page is durably in the P13 inbox. A daily reconciliation compares linked bookings with
//     Nestiz and re-ingests anything newer.
import { hashNormalized } from "../keys";
import type { SqlQueryable } from "../postgres-repository";
import type { ChannelService } from "../service";
import type { HandlerOutcome, InboundHandler } from "../types";
import type { NestizClient } from "./client";
import { NESTIZ_PROVIDER } from "./config";
import {
  NESTIZ_BOOKING_KIND,
  bookingToEvent,
  nestizBookingSchema,
  nestizReservationEventSchema,
  type NestizBooking,
} from "./mapping";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES_PER_RUN = 20;

function sqlState(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error ? String(error.code) : null;
}

export function createNestizInboundHandlers(sql: SqlQueryable): Record<string, InboundHandler> {
  const handler: InboundHandler = async (job, ctx): Promise<HandlerOutcome> => {
    if (job.provider !== NESTIZ_PROVIDER) return { kind: "terminal", code: "provider_invalid" };
    const parsed = nestizReservationEventSchema.safeParse(job.normalized);
    if (!parsed.success) return { kind: "terminal", code: "ota_payload_invalid" };
    try {
      const { rows } = await sql.query(
        "select public.ota_ingest_reservation($1, $2, $3, $4, $5::jsonb) as r",
        [
          job.propertyId,
          NESTIZ_PROVIDER,
          job.accountRef,
          ctx.idempotencyKey,
          JSON.stringify(parsed.data),
        ],
      );
      const r = (rows[0] as { r: { reservation_id?: string; conflict_id?: string } }).r;
      return { kind: "succeeded", externalRef: r.reservation_id ?? r.conflict_id ?? null };
    } catch (error) {
      const state = sqlState(error);
      if (state === "PT409") return { kind: "terminal", code: "idempotency_key_reused" };
      if (state === "PT422") return { kind: "terminal", code: "ota_event_rejected" };
      return { kind: "retryable", code: "ota_store_unavailable" };
    }
  };
  return { [NESTIZ_BOOKING_KIND]: handler };
}

/** Puts one Nestiz booking in the durable P13 inbox. Mirrors of local stays are skipped. */
export async function enqueueNestizBooking(
  channels: ChannelService,
  input: { propertyId: string; accountRef: string; booking: NestizBooking; receivedAt: Date },
): Promise<"stored" | "skipped" | "failed"> {
  const event = bookingToEvent(input.booking);
  if (!event) return "skipped";
  const normalized = event as unknown as Record<string, unknown>;
  const result = await channels.ingestInbound({
    provider: NESTIZ_PROVIDER,
    accountRef: input.accountRef,
    propertyId: input.propertyId,
    kind: NESTIZ_BOOKING_KIND,
    providerReference: event.externalReservationId,
    providerVersion: String(event.version),
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    normalized,
    correlationId: `nestiz-res-${event.externalReservationId}-${event.version}`.slice(0, 128),
    receivedAt: input.receivedAt,
  });
  return result.status === "ok" || result.status === "conflict" ? "stored" : "failed";
}

export interface NestizSyncSummary {
  accounts: {
    accountRef: string;
    outcome: "pulled" | "pull_failed" | "intake_failed" | "store_unavailable";
    code?: string;
    received?: number;
    /** Bookings of other Nestiz properties in the same account, ignored for this hotel. */
    skippedOtherProperty?: number;
    mirrorsEnqueued?: number;
    reconciled?: { mismatches: number } | null;
  }[];
}

interface SyncState {
  booking_cursor: string | null;
  last_full_sync_at: string | null;
  last_reconcile_at: string | null;
}

export function createNestizSync(deps: {
  sql: SqlQueryable;
  channels: ChannelService;
  client: NestizClient;
  accountRef: string;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  const { sql, client } = deps;

  async function save(propertyId: string, patch: Record<string, unknown>) {
    await sql
      .query("select public.nestiz_sync_save($1, $2, $3::jsonb)", [
        propertyId,
        deps.accountRef,
        JSON.stringify(patch),
      ])
      .catch(() => undefined);
  }

  async function readPage(cursor: string | null) {
    const qs = new URLSearchParams({ limit: "100" });
    if (cursor) qs.set("cursor", cursor);
    const res = await client.request("GET", `/bookings?${qs}`);
    if (res.result.kind !== "response") return { ok: false as const, code: "nestiz_unreachable" };
    if (res.result.status !== 200) {
      return {
        ok: false as const,
        code:
          res.result.status === 429 ? "nestiz_rate_limited" : `nestiz_http_${res.result.status}`,
      };
    }
    const body = res.json as { data?: unknown[]; has_more?: boolean; next_cursor?: string } | null;
    if (!body || !Array.isArray(body.data))
      return { ok: false as const, code: "nestiz_payload_invalid" };
    const bookings: NestizBooking[] = [];
    for (const item of body.data) {
      const parsed = nestizBookingSchema.safeParse(item);
      if (parsed.success) bookings.push(parsed.data);
    }
    return {
      ok: true as const,
      bookings,
      hasMore: body.has_more === true,
      next: body.next_cursor ?? cursor,
    };
  }

  /**
   * Nestiz properties this hotel's mapped room types belong to. One Nestiz account can hold
   * several properties; their bookings must not reach this hotel. An empty set (lookup failed
   * or no mapping) disables the filter, so nothing is silently dropped.
   */
  async function ownedNestizProperties(propertyId: string): Promise<Set<string>> {
    const owned = new Set<string>();
    const { rows } = (await sql.query(
      `select distinct external_room_id from public.ota_product_mappings
       where property_id = $1 and provider = $2`,
      [propertyId, NESTIZ_PROVIDER],
    )) as { rows: { external_room_id: string }[] };
    for (const { external_room_id: listingId } of rows) {
      const res = await client.request("GET", `/listings/${encodeURIComponent(listingId)}`);
      if (res.result.kind !== "response" || res.result.status !== 200) return new Set();
      const owner = (res.json as { property_id?: unknown } | null)?.property_id;
      if (typeof owner === "string" && owner) owned.add(owner);
    }
    return owned;
  }

  async function reconcile(propertyId: string, receivedAt: Date) {
    // Full read of Nestiz bookings (at most once a day, per Nestiz best practices).
    const remote = new Map<string, NestizBooking>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
      const r = await readPage(cursor);
      if (!r.ok) return null;
      for (const b of r.bookings) remote.set(b.id, b);
      cursor = r.next ?? null;
      if (!r.hasMore) break;
    }
    const { rows } = await sql.query("select public.nestiz_linked_bookings($1) as l", [propertyId]);
    const linked = (rows[0] as { l: { id: string; version: number; status: string }[] }).l;
    let mismatches = 0;
    for (const link of linked) {
      const b = remote.get(link.id);
      if (!b) {
        mismatches += 1;
        continue;
      }
      if (b.revision > Number(link.version)) {
        mismatches += 1;
        await enqueueNestizBooking(deps.channels, {
          propertyId,
          accountRef: deps.accountRef,
          booking: b,
          receivedAt,
        });
      }
    }
    return { mismatches };
  }

  async function runOnce(): Promise<NestizSyncSummary> {
    const summary: NestizSyncSummary = { accounts: [] };
    let accounts: { property_id: string }[];
    try {
      ({ rows: accounts } = (await sql.query(
        `select property_id from public.channel_accounts
         where enabled and channel = 'nestiz' and provider = 'nestiz' and account_ref = $1`,
        [deps.accountRef],
      )) as { rows: { property_id: string }[] });
    } catch {
      return { accounts: [{ accountRef: deps.accountRef, outcome: "store_unavailable" }] };
    }
    for (const { property_id: propertyId } of accounts) {
      const t = now();
      const { rows } = await sql.query("select public.nestiz_sync_get($1, $2) as s", [
        propertyId,
        deps.accountRef,
      ]);
      const state = (rows[0] as { s: SyncState }).s;
      if (!state.last_full_sync_at || t.getTime() - Date.parse(state.last_full_sync_at) > DAY_MS) {
        await sql.query("select public.nestiz_full_resync($1)", [propertyId]);
      }
      const { rows: mp } = await sql.query("select public.nestiz_mirror_plan($1) as r", [
        propertyId,
      ]);
      const mirrorsEnqueued = (mp[0] as { r: { enqueued: number } }).r.enqueued;
      await sql.query("select public.ota_ari_plan($1)", [propertyId]);

      const owned = await ownedNestizProperties(propertyId).catch(() => new Set<string>());
      let cursor = state.booking_cursor;
      let received = 0;
      let skippedOtherProperty = 0;
      let failure: { outcome: "pull_failed" | "intake_failed"; code: string } | null = null;
      for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
        const r = await readPage(cursor);
        if (!r.ok) {
          failure = { outcome: "pull_failed", code: r.code };
          break;
        }
        let stored = true;
        for (const booking of r.bookings) {
          if (owned.size > 0 && booking.property_id && !owned.has(booking.property_id)) {
            skippedOtherProperty += 1;
            continue;
          }
          const s = await enqueueNestizBooking(deps.channels, {
            propertyId,
            accountRef: deps.accountRef,
            booking,
            receivedAt: t,
          });
          if (s === "failed") stored = false;
          if (s === "stored") received += 1;
        }
        if (!stored) {
          failure = { outcome: "intake_failed", code: "inbox_unavailable" };
          break; // cursor not advanced: the page is read again next run
        }
        cursor = r.next ?? cursor;
        await save(propertyId, { booking_cursor: cursor });
        if (!r.hasMore) break;
      }
      let reconciled: { mismatches: number } | null = null;
      if (
        !failure &&
        (!state.last_reconcile_at || t.getTime() - Date.parse(state.last_reconcile_at) > DAY_MS)
      ) {
        reconciled = await reconcile(propertyId, t);
        if (reconciled) await save(propertyId, { reconcile_mismatches: reconciled.mismatches });
      }
      await save(propertyId, {
        pulled: !failure,
        error_code: failure ? failure.code : null,
        received,
      });
      summary.accounts.push({
        accountRef: deps.accountRef,
        outcome: failure ? failure.outcome : "pulled",
        code: failure?.code,
        received,
        skippedOtherProperty,
        mirrorsEnqueued,
        reconciled,
      });
    }
    return summary;
  }

  return { runOnce };
}
