import { z } from "zod";
import { classifyHttp, otaRequest, type FetchLike } from "../ota/http";
import {
  AIOSELL_PARTNER,
  AIOSELL_WINDOW_DAYS,
  aiosellBasic,
  assertAiosellSandbox,
  type AiosellRuntime,
} from "./config";

export type AiosellDataset = "inventory" | "rates" | "reservation";
// The shared sandbox documents Agoda as connected. Keep restriction targeting explicit.
const AIOSELL_RESTRICTION_CHANNELS = ["agoda"] as const;

const vendorAck = z.object({ success: z.literal(true) });
const localDate = z.iso.date();
const updateRange = { startDate: localDate, endDate: localDate };
const roomCode = z.string().min(1).max(64);
const rateCode = z.string().min(1).max(64);
const restrictions = z.object({
  stopSell: z.boolean(),
  exactStayArrival: z.null(),
  maximumStayArrival: z.null(),
  minimumAdvanceReservation: z.null(),
  minimumStay: z.number().int().min(1),
  closeOnArrival: z.boolean(),
  maximumStay: z.number().int().positive().nullable(),
  maximumAdvanceReservation: z.null(),
  closeOnDeparture: z.boolean(),
});
const roomInventory = z.object({ roomCode, available: z.number().int().nonnegative() });
const rate = z.object({ roomCode, rateplanCode: rateCode, rate: z.number().nonnegative() });
const rateRestriction = z.object({ roomCode, rateplanCode: rateCode, restrictions });
const roomUpdates = z.array(z.object({ ...updateRange, rooms: z.array(roomInventory).min(1) }));
const rateUpdates = z.array(z.object({ ...updateRange, rates: z.array(rate).min(1) }));
const restrictionUpdates = z.array(
  z.object({ ...updateRange, rates: z.array(rateRestriction).min(1) }),
);

export const inventoryReadbackSchema = z.object({ hotelCode: z.string(), updates: roomUpdates });
export const ratesReadbackSchema = z.object({ hotelCode: z.string(), updates: rateUpdates });

const batchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("inventory"), updates: roomUpdates }),
  z.object({ kind: z.literal("rates"), updates: rateUpdates }),
  z.object({ kind: z.literal("restrictions"), updates: restrictionUpdates }),
]);
export type AiosellUpdates = z.infer<typeof batchSchema>;

export function createAiosellClient(config: AiosellRuntime, fetchImpl?: FetchLike) {
  assertAiosellSandbox(config);
  const { hotelCode } = config;
  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const authorization = aiosellBasic(config.basicAuth);

  async function request(path: string, body?: unknown, timeoutMs?: number) {
    const result = await otaRequest(
      fetchImpl ?? ((url, options) => fetch(url, { ...options, redirect: "error" })),
      baseUrl + path,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: authorization,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      timeoutMs,
    );
    let json: unknown;
    if (result.kind === "response") {
      try {
        json = JSON.parse(result.body);
      } catch {
        json = null;
      }
    }
    return {
      outcome: classifyHttp(result, { idempotent: true }),
      status: result.kind === "response" ? result.status : null,
      json,
    };
  }

  return {
    async push(batch: AiosellUpdates, timeoutMs?: number) {
      if (
        batch.updates.length === 0 ||
        batch.updates.length > AIOSELL_WINDOW_DAYS ||
        !batchSchema.safeParse(batch).success
      ) {
        return {
          outcome: { kind: "terminal" as const, code: "aiosell_payload_invalid" },
          status: null,
        };
      }
      const action = batch.kind === "inventory" ? "update" : "update-rates";
      const { outcome, status, json } = await request(
        `/${action}/${AIOSELL_PARTNER}`,
        {
          hotelCode,
          ...(batch.kind === "restrictions" ? { toChannels: AIOSELL_RESTRICTION_CHANNELS } : {}),
          updates: batch.updates,
        },
        timeoutMs,
      );
      if (outcome !== "ok") return { outcome, status };
      return {
        outcome: vendorAck.safeParse(json).success
          ? { kind: "succeeded" as const, externalRef: "aiosell:accepted" }
          : { kind: "terminal" as const, code: "aiosell_update_rejected" },
        status,
      };
    },
    fetchData(type: AiosellDataset, startDate: string, endDate: string) {
      return request(`/data/${AIOSELL_PARTNER}`, { type, hotelCode, startDate, endDate });
    },
    propertyDetails() {
      return request(`/property_details/${hotelCode}?partnerId=${AIOSELL_PARTNER}`);
    },
  };
}

export type AiosellClient = ReturnType<typeof createAiosellClient>;
