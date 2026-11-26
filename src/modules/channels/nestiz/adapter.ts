// Nestiz outbound adapter (TEST MODE ONLY; Booking.com/Expedia simulated by Nestiz).
//   rates.publish / restrictions.publish -> PUT /listings/{id}/calendar with changed nights only
//   inventory.publish                    -> nothing to send: Nestiz derives availability from the
//                                           listing units minus the stays it knows (mirrors below)
//   nestiz.direct.upsert / .cancel       -> POST|PATCH /bookings, POST /bookings/{id}/cancel for
//                                           PosadaOS-owned stays and out-of-service blocks
import { z } from "zod";
import type { SqlQueryable } from "../postgres-repository";
import { classifyHttp } from "../ota/http";
import { minorToDecimal } from "../ota/format";
import { ratesJobSchema, restrictionsJobSchema } from "../ota/types";
import type { DispatchedJob, HandlerContext, HandlerOutcome, OutboundAdapter } from "../types";
import { idempotencyKeyFor, nestizErrorCode, type NestizClient } from "./client";
import { NESTIZ_PROVIDER } from "./config";
import {
  NESTIZ_BASE_RATE,
  NESTIZ_DIRECT_CANCEL_KIND,
  NESTIZ_DIRECT_UPSERT_KIND,
  deltaRanges,
  type CalendarFields,
} from "./mapping";

const MAX_RANGES_PER_CALL = 500;

const directUpsertSchema = z.object({
  listingId: z.string().min(1).max(64),
  sourceKind: z.enum(["stay_item", "block"]),
  sourceId: z.string().uuid(),
  arrival: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  departure: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rooms: z.number().int().min(1).max(50),
  adults: z.number().int().min(0).max(100),
  children: z.number().int().min(0).max(100),
  guestName: z.string().min(1).max(200),
  reference: z.string().min(1).max(100),
});
const directCancelSchema = z.object({
  listingId: z.string().min(1).max(64),
  sourceKind: z.enum(["stay_item", "block"]),
  sourceId: z.string().uuid(),
});

const INVALID: HandlerOutcome = { kind: "terminal", code: "payload_invalid" };

function addDaysIso(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function createNestizAdapter(deps: {
  client: NestizClient;
  sql: SqlQueryable;
}): OutboundAdapter {
  const { client, sql } = deps;

  async function publishCalendar(
    job: DispatchedJob,
    listingId: string,
    from: string,
    nights: { date: string; fields: CalendarFields }[],
  ): Promise<HandlerOutcome> {
    if (nights.length === 0) return { kind: "succeeded", externalRef: "nestiz:sin_noches" };
    const to = nights[nights.length - 1]!.date;
    const { rows } = await sql.query("select public.nestiz_calendar_get($1, $2, $3, $4) as c", [
      job.propertyId,
      listingId,
      from,
      to,
    ]);
    const pushed = (rows[0] as { c: Record<string, CalendarFields> }).c ?? {};
    const { ranges, changed } = deltaRanges(nights, pushed);
    if (ranges.length === 0) return { kind: "succeeded", externalRef: "nestiz:sin_cambios" };
    for (let i = 0; i < ranges.length; i += MAX_RANGES_PER_CALL) {
      const chunk = ranges.slice(i, i + MAX_RANGES_PER_CALL);
      const res = await client.request(
        "PUT",
        `/listings/${encodeURIComponent(listingId)}/calendar`,
        {
          body: { ranges: chunk },
        },
      );
      const outcome = classifyHttp(res.result, { idempotent: true });
      if (outcome !== "ok") {
        if (outcome.kind === "terminal") {
          return {
            kind: "terminal",
            code:
              res.result.kind === "response" && res.result.status === 404
                ? "nestiz_listing_unknown"
                : "nestiz_calendar_rejected",
          };
        }
        return outcome;
      }
      const recorded: Record<string, CalendarFields> = {};
      for (const range of chunk) {
        for (let d = range.from; d <= range.to; d = addDaysIso(d, 1)) {
          if (changed[d]) recorded[d] = changed[d]!;
        }
      }
      await sql.query("select public.nestiz_calendar_record($1, $2, $3::jsonb)", [
        job.propertyId,
        listingId,
        JSON.stringify(recorded),
      ]);
    }
    return { kind: "succeeded", externalRef: `nestiz:rangos=${ranges.length}` };
  }

  async function lookup(job: DispatchedJob, kind: string, id: string) {
    const { rows } = await sql.query("select public.nestiz_mirror_lookup($1, $2, $3) as m", [
      job.propertyId,
      kind,
      id,
    ]);
    return (rows[0] as { m: { nestiz_booking_id?: string | null } }).m.nestiz_booking_id ?? null;
  }

  async function record(
    job: DispatchedJob,
    kind: string,
    id: string,
    action: string,
    bookingId: string | null,
    result: string,
  ) {
    await sql.query("select public.nestiz_mirror_record($1, $2, $3, $4, $5, $6)", [
      job.propertyId,
      kind,
      id,
      action,
      bookingId,
      result,
    ]);
  }

  async function upsertDirect(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome> {
    const parsed = directUpsertSchema.safeParse(job.normalized);
    if (!parsed.success) return INVALID;
    const p = parsed.data;
    let existing = await lookup(job, p.sourceKind, p.sourceId);
    if (existing) {
      // A room-type change cannot be PATCHed: cancel there, create here.
      const current = await client.request("GET", `/bookings/${encodeURIComponent(existing)}`);
      const body = current.json as { listing_id?: string; status?: string } | null;
      const gone = current.result.kind === "response" && current.result.status === 404;
      if (gone || body?.status === "cancelled") {
        existing = null;
      } else if (body?.listing_id && body.listing_id !== p.listingId) {
        const cancel = await client.request(
          "POST",
          `/bookings/${encodeURIComponent(existing)}/cancel`,
          {
            idempotencyKey: idempotencyKeyFor(`${ctx.idempotencyKey}:move`),
          },
        );
        const c = classifyHttp(cancel.result, { idempotent: true });
        if (c !== "ok") return c;
        existing = null;
      }
    }
    const fields = {
      arrival: p.arrival,
      departure: p.departure,
      adults: p.adults,
      children: p.children,
      rooms: p.rooms,
      guest_name: p.guestName,
    };
    const res = existing
      ? await client.request("PATCH", `/bookings/${encodeURIComponent(existing)}`, { body: fields })
      : await client.request("POST", "/bookings", {
          body: { listing_id: p.listingId, reference: p.reference, ...fields },
          idempotencyKey: idempotencyKeyFor(ctx.idempotencyKey),
        });
    const outcome = classifyHttp(res.result, { idempotent: true });
    if (outcome === "ok") {
      const id = (res.json as { id?: string } | null)?.id ?? existing;
      await record(job, p.sourceKind, p.sourceId, "upserted", id ?? null, "ok");
      return { kind: "succeeded", externalRef: id ? `nestiz:${id}` : null };
    }
    if (res.result.kind === "response" && res.result.status === 409) {
      const code = nestizErrorCode(res.json);
      await record(job, p.sourceKind, p.sourceId, "failed", null, `failed:${code ?? "conflict"}`);
      return {
        kind: "terminal",
        code: code === "not_available" ? "nestiz_not_available" : "nestiz_conflict",
      };
    }
    if (outcome.kind === "terminal") {
      await record(job, p.sourceKind, p.sourceId, "failed", null, "failed:rejected");
    }
    return outcome;
  }

  async function cancelDirect(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome> {
    const parsed = directCancelSchema.safeParse(job.normalized);
    if (!parsed.success) return INVALID;
    const p = parsed.data;
    const existing = await lookup(job, p.sourceKind, p.sourceId);
    if (!existing) {
      await record(job, p.sourceKind, p.sourceId, "cancelled", null, "ok:nada_que_cancelar");
      return { kind: "succeeded", externalRef: "nestiz:nada_que_cancelar" };
    }
    const res = await client.request("POST", `/bookings/${encodeURIComponent(existing)}/cancel`, {
      idempotencyKey: idempotencyKeyFor(ctx.idempotencyKey),
    });
    const outcome = classifyHttp(res.result, { idempotent: true });
    const alreadyGone =
      res.result.kind === "response" && (res.result.status === 404 || res.result.status === 409);
    if (outcome === "ok" || alreadyGone) {
      await record(job, p.sourceKind, p.sourceId, "cancelled", null, "ok");
      return { kind: "succeeded", externalRef: `nestiz:${existing}` };
    }
    return outcome;
  }

  return {
    provider: NESTIZ_PROVIDER,
    capabilities: {
      outboundKinds: new Set([
        "inventory.publish",
        "rates.publish",
        "restrictions.publish",
        NESTIZ_DIRECT_UPSERT_KIND,
        NESTIZ_DIRECT_CANCEL_KIND,
      ]),
      idempotentDelivery: true,
    },
    async deliver(job, ctx) {
      switch (job.kind) {
        case "inventory.publish":
          // Nestiz computes availability (units − known stays); PosadaOS-owned stays and
          // blocks reach it as mirrored direct bookings.
          return { kind: "succeeded", externalRef: "nestiz:disponibilidad_calculada_por_nestiz" };
        case "rates.publish": {
          const parsed = ratesJobSchema.safeParse(job.normalized);
          if (!parsed.success) return INVALID;
          const j = parsed.data;
          if (j.externalRateId !== NESTIZ_BASE_RATE)
            return { kind: "terminal", code: "nestiz_rate_plan_unsupported" };
          const nights = j.nights
            .filter((n) => n.amountMinor !== null)
            .map((n) => ({
              date: n.date,
              fields: {
                rate: Number(minorToDecimal(n.amountMinor!, j.minorUnitScale)),
              } as CalendarFields,
            }));
          return publishCalendar(job, j.externalRoomId, j.from, nights);
        }
        case "restrictions.publish": {
          const parsed = restrictionsJobSchema.safeParse(job.normalized);
          if (!parsed.success) return INVALID;
          const j = parsed.data;
          if (j.externalRateId !== NESTIZ_BASE_RATE)
            return { kind: "terminal", code: "nestiz_rate_plan_unsupported" };
          const nights = j.nights.map((n) => ({
            date: n.date,
            fields: {
              closed: n.closed,
              min_stay: n.minStay,
              max_stay: n.maxStay,
              closed_to_arrival: n.closedToArrival,
              closed_to_departure: n.closedToDeparture,
            } as CalendarFields,
          }));
          return publishCalendar(job, j.externalRoomId, j.from, nights);
        }
        case NESTIZ_DIRECT_UPSERT_KIND:
          return upsertDirect(job, ctx);
        case NESTIZ_DIRECT_CANCEL_KIND:
          return cancelDirect(job, ctx);
        default:
          return { kind: "terminal", code: "capability_unsupported" };
      }
    },
  };
}
