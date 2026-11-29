import { z } from "zod";
import { minorToDecimal, decimalToMinor, runsOf } from "../ota/format";
import { timeoutFor } from "../ota/http";
import {
  inventoryJobSchema,
  ratesJobSchema,
  restrictionsJobSchema,
  OTA_ARI_KINDS,
} from "../ota/types";
import type { SqlQueryable } from "../postgres-repository";
import type { OutboundAdapter } from "../types";
import type { AiosellClient, AiosellUpdates } from "./client";
import {
  AIOSELL_CURRENCY,
  AIOSELL_HOTEL,
  AIOSELL_PRODUCTS,
  AIOSELL_PROVIDER,
  AIOSELL_WINDOW_DAYS,
  sandboxOccupancy,
} from "./config";

const ariSchema = z.discriminatedUnion("kind", [
  inventoryJobSchema,
  ratesJobSchema,
  restrictionsJobSchema,
]);
type AriJob = z.infer<typeof ariSchema>;

function dateRanges<T extends { date: string }>(
  nights: T[],
  previous: readonly T[],
  fields: (night: T) => object,
) {
  const prior = new Map(previous.map((n) => [n.date, JSON.stringify(fields(n))]));
  const key = (n: T) => JSON.stringify(fields(n));
  return runsOf(
    nights.filter((n) => prior.get(n.date) !== key(n)),
    key,
  );
}

export function buildAiosellUpdates(job: AriJob, prior?: AriJob): AiosellUpdates {
  const roomCode = job.externalRoomId;
  switch (job.kind) {
    case "inventory.publish": {
      const ranges = dateRanges(job.nights, prior?.kind === job.kind ? prior.nights : [], (n) => ({
        available: n.available,
      }));
      return {
        kind: "inventory",
        updates: ranges.map(({ start, end, night }) => ({
          startDate: start,
          endDate: end,
          rooms: [{ roomCode, available: night.available }],
        })),
      };
    }
    case "rates.publish": {
      const rates = job.nights.filter((n) => n.amountMinor !== null);
      const ranges = dateRanges(rates, prior?.kind === job.kind ? prior.nights : [], (n) => ({
        amountMinor: n.amountMinor,
      }));
      return {
        kind: "rates",
        updates: ranges.map(({ start, end, night }) => ({
          startDate: start,
          endDate: end,
          rates: [
            {
              roomCode,
              rateplanCode: job.externalRateId,
              rate: Number(minorToDecimal(night.amountMinor!, job.minorUnitScale)),
            },
          ],
        })),
      };
    }
    case "restrictions.publish": {
      const restrictions = (n: (typeof job.nights)[number]) => ({
        stopSell: n.closed,
        exactStayArrival: null,
        maximumStayArrival: null,
        minimumAdvanceReservation: null,
        minimumStay: n.minStay ?? 1,
        closeOnArrival: n.closedToArrival,
        maximumStay: n.maxStay,
        maximumAdvanceReservation: null,
        closeOnDeparture: n.closedToDeparture,
      });
      const ranges = dateRanges(
        job.nights,
        prior?.kind === job.kind ? prior.nights : [],
        restrictions,
      );
      return {
        kind: "restrictions",
        updates: ranges.map(({ start, end, night }) => ({
          startDate: start,
          endDate: end,
          rates: [
            { roomCode, rateplanCode: job.externalRateId, restrictions: restrictions(night) },
          ],
        })),
      };
    }
  }
}

function sameProduct(job: AriJob, prior: AriJob) {
  return (
    job.kind === prior.kind &&
    job.externalRoomId === prior.externalRoomId &&
    (!("externalRateId" in job) ||
      ("externalRateId" in prior && job.externalRateId === prior.externalRateId)) &&
    (job.kind !== "rates.publish" ||
      (prior.kind === "rates.publish" && job.minorUnitScale === prior.minorUnitScale))
  );
}

export function createAiosellAdapter(client: AiosellClient, sql: SqlQueryable): OutboundAdapter {
  return {
    provider: AIOSELL_PROVIDER,
    capabilities: { outboundKinds: new Set(OTA_ARI_KINDS), idempotentDelivery: true },
    async deliver(job, ctx) {
      const parsed = ariSchema.safeParse(job.normalized);
      if (
        !parsed.success ||
        parsed.data.kind !== job.kind ||
        job.accountRef !== AIOSELL_HOTEL ||
        parsed.data.hotelId !== AIOSELL_HOTEL ||
        !job.revision ||
        parsed.data.nights.length > AIOSELL_WINDOW_DAYS
      ) {
        return { kind: "terminal", code: "aiosell_payload_invalid" };
      }
      const p = parsed.data;
      const occupancy =
        "externalRateId" in p ? sandboxOccupancy(p.externalRoomId, p.externalRateId) : null;
      if (!Object.hasOwn(AIOSELL_PRODUCTS, p.externalRoomId) || occupancy === undefined) {
        return { kind: "terminal", code: "aiosell_product_unknown" };
      }
      if (p.kind === "rates.publish") {
        if (p.currency !== AIOSELL_CURRENCY)
          return { kind: "terminal", code: "aiosell_currency_mismatch" };
        for (const night of p.nights) {
          if (night.amountMinor === null) continue;
          if (night.includedOccupancy !== occupancy)
            return { kind: "terminal", code: "aiosell_occupancy_mismatch" };
          const decimal = minorToDecimal(night.amountMinor, p.minorUnitScale);
          if (
            decimalToMinor(String(Number(decimal)), p.minorUnitScale) !==
            BigInt(night.amountMinor).toString()
          ) {
            return { kind: "terminal", code: "aiosell_amount_precision" };
          }
        }
      }
      const { rows } = await sql.query("select public.aiosell_delivery_context($1) as context", [
        job.id,
      ]);
      const context = (rows[0] as { context: { prior?: unknown; from: string; to: string } | null })
        .context;
      if (!context) return { kind: "terminal", code: "aiosell_sandbox_scope_invalid" };

      // Never resend elapsed dates from a delayed job. When prior delivery was uncertain,
      // publish the overlapping snapshot again because the remote values may have changed.
      const nights = p.nights.filter(
        (night) => night.date >= context.from && night.date <= context.to,
      );
      const prior = ariSchema.safeParse(context.prior);
      const batch = buildAiosellUpdates(
        { ...p, nights } as AriJob,
        prior.success && sameProduct(p, prior.data) ? prior.data : undefined,
      );
      if (!batch.updates.length) return { kind: "succeeded", externalRef: "aiosell:unchanged" };
      return (await client.push(batch, timeoutFor(ctx.leaseExpiresAt))).outcome;
    },
  };
}
