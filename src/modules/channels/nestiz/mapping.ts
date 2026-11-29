// Pure Nestiz mappings: booking JSON -> provider-neutral OTA reservation event, calendar deltas
// -> PUT /listings/{id}/calendar ranges, and webhook signature verification.
// Field names follow https://nestiz.fr/editeurs/docs (read 2026-11-26).
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decimalToMinor } from "../ota/format";
import { otaReservationSchema } from "../ota/types";

export const NESTIZ_BOOKING_KIND = "nestiz.booking.notify";
export const NESTIZ_DIRECT_UPSERT_KIND = "nestiz.direct.upsert";
export const NESTIZ_DIRECT_CANCEL_KIND = "nestiz.direct.cancel";
/** The listing's own calendar in Nestiz (the base rate plan). */
export const NESTIZ_BASE_RATE = "standard";

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The parts of a Nestiz booking PosadaOS uses; unknown fields are ignored. */
export const nestizBookingSchema = z.object({
  id: z.string().min(1).max(100),
  listing_id: z.string().min(1).max(64),
  property_id: z.string().max(64).nullable().optional(),
  platform: z.string().max(40),
  status: z.enum(["confirmed", "cancelled"]),
  arrival: localDate,
  departure: localDate,
  guest: z
    .object({
      name: z.string().max(200).nullable().optional(),
      email: z.string().max(320).nullable().optional(),
      phone: z.string().max(40).nullable().optional(),
    })
    .nullable()
    .optional(),
  adults: z.number().int().min(0).max(100).nullable().optional(),
  children: z.number().int().min(0).max(100).nullable().optional(),
  rooms: z.number().int().min(1).max(50).nullable().optional(),
  rate_plan_id: z.string().max(64).nullable().optional(),
  amount: z.number().nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  ota_reservation_code: z.string().max(100).nullable().optional(),
  notes: z.string().max(10_000).nullable().optional(),
  revision: z.number().int().min(1),
});
export type NestizBooking = z.infer<typeof nestizBookingSchema>;

/** Normalized event for the OTA ingest, plus the real platform the booking came from. */
export const nestizReservationEventSchema = otaReservationSchema.extend({
  origin: z.string().max(40),
  otaReservationCode: z.string().max(100).nullable(),
  matchOccupancyKnown: z.literal(false).optional(),
  matchRoomCountKnown: z.literal(false).optional(),
});
export type NestizReservationEvent = z.infer<typeof nestizReservationEventSchema>;

const PLATFORM_LABELS: Record<string, string> = {
  booking: "Booking.com",
  expedia: "Expedia",
  airbnb: "Airbnb",
  agoda: "Agoda",
  vrbo: "Vrbo",
  google: "Google",
  direct: "Directa",
};

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

// ISO 4217 currencies without minor units that Nestiz lists; all others use 2 decimals.
const ZERO_DECIMALS = new Set(["CLP", "JPY", "KRW", "ISK", "VND", "XOF", "XAF", "PYG", "UGX"]);
export function currencyScale(currency: string): number {
  return ZERO_DECIMALS.has(currency) ? 0 : 2;
}

/** Splits n people over k rooms as evenly as possible (first rooms take the remainder). */
export function splitOccupants(total: number, rooms: number, minEach: number): number[] {
  const out: number[] = [];
  const base = Math.floor(total / rooms);
  let rest = total - base * rooms;
  for (let i = 0; i < rooms; i += 1) {
    const value = base + (rest > 0 ? 1 : 0);
    if (rest > 0) rest -= 1;
    out.push(Math.max(minEach, value));
  }
  return out;
}

/**
 * A Nestiz booking as an OTA event. Bookings PosadaOS itself wrote to Nestiz (platform
 * "direct") return null: they are mirrors of local stays, never imported back.
 */
export function bookingToEvent(booking: NestizBooking): NestizReservationEvent | null {
  if (booking.platform === "direct") return null;
  const rooms = booking.rooms ?? 1;
  const adults = splitOccupants(booking.adults ?? 1, rooms, 1);
  const children = splitOccupants(booking.children ?? 0, rooms, 0);
  const currency = booking.currency ?? null;
  const totalMinor =
    currency && typeof booking.amount === "number" && Number.isFinite(booking.amount)
      ? decimalToMinor(booking.amount.toFixed(currencyScale(currency)), currencyScale(currency))
      : null;
  const code = booking.ota_reservation_code ?? null;
  const header = [
    `Origen: ${platformLabel(booking.platform)}`,
    code ? `código ${code}` : null,
    "vía Nestiz (modo prueba, simulado)",
  ]
    .filter(Boolean)
    .join(" · ");
  const guestNotes = booking.notes?.trim();
  return {
    externalReservationId: booking.id,
    version: booking.revision,
    status:
      booking.status === "cancelled" ? "cancelled" : booking.revision === 1 ? "new" : "modified",
    guest: {
      fullName: booking.guest?.name?.trim() || "Huésped sin nombre",
      email: booking.guest?.email ?? null,
      phone: booking.guest?.phone ?? null,
    },
    rooms: Array.from({ length: Math.min(rooms, 10) }, (_, i) => ({
      externalRoomId: booking.listing_id,
      externalRateId: booking.rate_plan_id ?? NESTIZ_BASE_RATE,
      arrival: booking.arrival,
      departure: booking.departure,
      adults: adults[i]!,
      children: children[i]!,
    })),
    totalMinor,
    currency,
    notes: (guestNotes ? `${header}\nNota del huésped: ${guestNotes}` : header).slice(0, 4000),
    origin: booking.platform,
    otaReservationCode: code,
    ...(booking.adults == null || booking.children == null ? { matchOccupancyKnown: false } : {}),
    ...(booking.rooms == null || booking.rooms > 10 ? { matchRoomCountKnown: false } : {}),
  };
}

// ---------------------------------------------------------------------------
// Calendar deltas
// ---------------------------------------------------------------------------
export type CalendarFields = Partial<{
  rate: number;
  closed: boolean;
  min_stay: number | null;
  max_stay: number | null;
  closed_to_arrival: boolean;
  closed_to_departure: boolean;
}>;

export interface CalendarRange extends CalendarFields {
  from: string;
  to: string;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Fields of `desired` that differ from what Nestiz last accepted for that night. */
export function changedFields(desired: CalendarFields, pushed: CalendarFields | undefined) {
  const out: CalendarFields = {};
  for (const [k, v] of Object.entries(desired) as [keyof CalendarFields, unknown][]) {
    if (!pushed || JSON.stringify(pushed[k] ?? null) !== JSON.stringify(v ?? null)) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

/**
 * Only the nights that changed, grouped into inclusive ranges of consecutive nights carrying
 * identical changes (Nestiz: send changes, one call, a few ranges).
 */
export function deltaRanges(
  nights: readonly { date: string; fields: CalendarFields }[],
  pushed: Readonly<Record<string, CalendarFields>>,
): { ranges: CalendarRange[]; changed: Record<string, CalendarFields> } {
  const ranges: (CalendarRange & { key: string })[] = [];
  const changed: Record<string, CalendarFields> = {};
  for (const night of [...nights].sort((a, b) => a.date.localeCompare(b.date))) {
    const delta = changedFields(night.fields, pushed[night.date]);
    if (Object.keys(delta).length === 0) continue;
    changed[night.date] = delta;
    const key = JSON.stringify(Object.entries(delta).sort(([a], [b]) => a.localeCompare(b)));
    const last = ranges[ranges.length - 1];
    if (last && last.key === key && nextDay(last.to) === night.date) last.to = night.date;
    else ranges.push({ from: night.date, to: night.date, ...delta, key });
  }
  return {
    ranges: ranges.map((r) => {
      const range: Partial<typeof r> = { ...r };
      delete range.key;
      return range as CalendarRange;
    }),
    changed,
  };
}

// ---------------------------------------------------------------------------
// Webhook signature (Nestiz-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">)
// ---------------------------------------------------------------------------
export const NESTIZ_SIGNATURE_HEADER = "nestiz-signature";
export const NESTIZ_SIGNATURE_TOLERANCE_S = 300;

export function signNestizPayload(secret: string, timestamp: number, rawBody: string): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

export function verifyNestizSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowMs: number,
): "ok" | "missing" | "malformed" | "expired" | "mismatch" {
  if (!header) return "missing";
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isInteger(t) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return "malformed";
  if (Math.abs(nowMs / 1000 - t) > NESTIZ_SIGNATURE_TOLERANCE_S) return "expired";
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected) ? "ok" : "mismatch";
}
