import "server-only";
import { z } from "zod";
import { emailDispatch, readEmailConfig } from "@/modules/email";
import { callbackChannelPool } from "@/platform/runtime-db.server";
import {
  offerSchema,
  optionsSchema,
  publicPageSchema,
  receiptSchema,
  submitSchema,
  type BookingGuest,
  type BookingLanguage,
  type BookingSearch,
} from "./contracts";

async function call<T>(schema: z.ZodType<T>, sql: string, args: unknown[]) {
  const db = await callbackChannelPool();
  if (!db) throw new Error("direct_booking_database_unavailable");
  const result = await db.query(sql, args);
  return z.object({ value: schema.nullable() }).parse(result.rows[0]).value;
}

export const readBookingPage = (slug: string) =>
  call(publicPageSchema, "select private.direct_booking_page($1) as value", [slug]);

export const readBookingOffer = (slug: string, offer: string, type: string) =>
  call(offerSchema, "select private.direct_booking_offer($1,$2,$3) as value", [slug, offer, type]);

export const readBookingReceipt = (slug: string, receipt: string) =>
  call(receiptSchema, "select private.direct_booking_receipt($1,$2) as value", [slug, receipt]);

export async function allowBookingRequest(
  slug: string,
  action: "search" | "submit",
  ip: string | null,
) {
  const allowed = await call(
    z.boolean(),
    "select private.direct_booking_limit($1,$2,$3::inet) as value",
    [slug, action, ip],
  );
  return allowed === true;
}

export function findBookingOptions(slug: string, input: BookingSearch) {
  return call(optionsSchema, "select private.direct_booking_search($1,$2,$3,$4,$5,$6) as value", [
    slug,
    input.arrival,
    input.departure,
    input.adults,
    input.children,
    input.rooms,
  ]);
}

export function submitBooking(
  slug: string,
  offer: string,
  type: string,
  guest: BookingGuest,
  language: BookingLanguage,
) {
  const email = emailDispatch(readEmailConfig());
  return call(submitSchema, "select private.direct_booking_submit($1,$2,$3,$4,$5,$6,$7) as value", [
    slug,
    offer,
    type,
    guest,
    language,
    email?.accountRef ?? null,
    email?.mode ?? null,
  ]);
}

export type BookingError =
  "unavailable" | "stale" | "invalid" | "fill_time" | "retry" | "limited" | "challenge";

export function bookingError(error: unknown): BookingError {
  const e = error as { code?: string; message?: string; detail?: string } | null;
  if (e?.message === "fill_time") return "fill_time";
  if (e?.message === "inventory_unavailable" || e?.message === "room_unavailable")
    return "unavailable";
  if (
    ["price_changed", "offer_expired", "idempotency_key_reused"].includes(e?.message ?? "") ||
    ["price_unavailable", "price_currency_mismatch", "cloudbeds_authoritative"].includes(
      e?.detail ?? "",
    )
  )
    return "stale";
  if (e?.code === "PT422") return "invalid";
  console.error("[direct-booking] database request failed", { code: e?.code ?? "unavailable" });
  return "retry";
}
