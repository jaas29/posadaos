import { z } from "zod";
import { hashNormalized } from "../keys";
import { decimalToMinor } from "../ota/format";
import { otaReservationSchema } from "../ota/types";
import type { SqlQueryable } from "../postgres-repository";
import type { ChannelService } from "../service";
import type { InboundHandler } from "../types";
import { AIOSELL_HOTEL, AIOSELL_PROVIDER } from "./config";

export const AIOSELL_BOOKING_KIND = "aiosell.reservation.notify";

const localDate = z.iso.date();
const code = z.string().trim().min(1).max(64);
const bookingId = z.string().trim().min(1).max(100);
const currency = z.string().regex(/^[A-Z]{3}$/);
const price = z.object({ date: localDate, sellRate: z.number() });
const minorAmount = z.string().regex(/^-?\d{1,18}$/);
const reportedNight = z.object({ date: localDate, amountMinor: minorAmount.nullable() });
const identity = {
  hotelCode: z.string().trim().toLowerCase().pipe(z.literal(AIOSELL_HOTEL)),
  channel: z.string().trim().min(1).max(80),
  bookingId,
};
const booking = {
  ...identity,
  cmBookingId: bookingId.nullish(),
  bookedOn: z.string().max(40).optional(),
  guest: z
    .object({ firstName: z.unknown().optional(), lastName: z.unknown().optional() })
    .nullish()
    .catch(null),
  checkin: localDate,
  checkout: localDate,
  pah: z.boolean().optional(),
  amount: z
    .object({
      amountAfterTax: z.number().nullish(),
      amountBeforeTax: z.number().nullish(),
      tax: z.number().nullish(),
      currency: currency.nullish(),
    })
    .nullish(),
  rooms: z
    .array(
      z.object({
        roomCode: code,
        rateplanCode: code,
        occupancy: z.object({
          adults: z.number().int().min(1).max(20),
          children: z.number().int().min(0).max(20),
        }),
        prices: z.array(price).max(730).nullish(),
      }),
    )
    .min(1)
    .max(10),
};
const wireSchema = z.discriminatedUnion("action", [
  z.object({ ...booking, action: z.literal("book") }),
  z.object({ ...booking, action: z.literal("modify") }),
  z.object({ ...identity, action: z.literal("cancel") }),
]);

// Shared sandbox intake strips guest fields, free-text requests and encrypted card fields.
// A caller injecting a fictional replay can supply the name for switch matching only.
const normalizedSchema = otaReservationSchema.extend({
  origin: z.string(),
  originLabel: z.string(),
  otaReservationCode: bookingId,
  cmBookingId: bookingId.nullable(),
  bookedOn: z.string().nullable(),
  payAtHotel: z.boolean().nullable(),
  reportedNightlyRates: z.array(z.array(reportedNight).nullable()),
  matchGuestName: z.string().min(1).max(200).optional(),
});

function reportedMinor(value: number, scale: number) {
  const parsed = minorAmount.safeParse(decimalToMinor(String(value), scale));
  return parsed.success ? parsed.data : null;
}

export function normalizeAiosellBooking(payload: unknown, fictionalReplay = false) {
  const parsed = wireSchema.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  const channel = p.channel.toLowerCase().replace(/[.\s_-]+/g, "");
  const bookingChannel = channel === "bookingcom" ? "booking" : channel;
  const cancelled = p.action === "cancel";
  if (!cancelled && p.checkin >= p.checkout) return null;
  const amount = cancelled ? null : p.amount;
  const reportedCurrency = amount?.currency ?? null;
  const scale = reportedCurrency
    ? (new Intl.NumberFormat("en", {
        style: "currency",
        currency: reportedCurrency,
      }).resolvedOptions().maximumFractionDigits ?? 2)
    : 2;
  const total =
    reportedCurrency && amount?.amountAfterTax != null
      ? reportedMinor(amount.amountAfterTax, scale)
      : null;
  const cmBookingId = cancelled ? null : (p.cmBookingId ?? null);
  const fixtureName =
    fictionalReplay && !cancelled
      ? [p.guest?.firstName, p.guest?.lastName]
          .filter((part): part is string => typeof part === "string")
          .map((part) => part.trim())
          .filter(Boolean)
          .join(" ")
          .slice(0, 200)
      : "";
  return normalizedSchema.parse({
    externalReservationId: hashNormalized([bookingChannel, p.bookingId]),
    // These are action ranks, not vendor revisions. SQL quarantines distinct snapshots
    // at an existing rank and protects a cancellation even before the booking arrives.
    version: p.action === "book" ? 1 : p.action === "modify" ? 2 : 3,
    status: cancelled ? "cancelled" : p.action === "modify" ? "modified" : "new",
    origin: bookingChannel,
    originLabel: p.channel,
    otaReservationCode: p.bookingId,
    cmBookingId,
    bookedOn: cancelled ? null : (p.bookedOn ?? null),
    payAtHotel: cancelled ? null : (p.pah ?? null),
    guest: { fullName: "Huésped de prueba Aiosell" },
    ...(fixtureName ? { matchGuestName: fixtureName } : {}),
    rooms: cancelled
      ? []
      : p.rooms.map((room) => ({
          externalRoomId: room.roomCode.toLowerCase(),
          externalRateId: room.rateplanCode.toLowerCase(),
          arrival: p.checkin,
          departure: p.checkout,
          ...room.occupancy,
        })),
    currency: reportedCurrency,
    totalMinor: total,
    reportedNightlyRates: cancelled
      ? []
      : p.rooms.map((room) =>
          reportedCurrency && room.prices
            ? room.prices.map(({ date, sellRate }) => ({
                date,
                amountMinor: reportedMinor(sellRate, scale),
              }))
            : null,
        ),
    notes: `Aiosell · ${p.channel} · Reserva OTA: ${p.bookingId}${cmBookingId ? ` · Referencia CM: ${cmBookingId}` : ""}`,
  });
}

export type AiosellBooking = NonNullable<ReturnType<typeof normalizeAiosellBooking>>;

export async function enqueueAiosellBooking(
  channels: ChannelService,
  propertyId: string,
  booking: AiosellBooking,
  receivedAt: Date,
) {
  const payloadHash = hashNormalized(booking);
  const result = await channels.ingestInbound({
    provider: AIOSELL_PROVIDER,
    accountRef: AIOSELL_HOTEL,
    propertyId,
    kind: AIOSELL_BOOKING_KIND,
    providerReference: booking.externalReservationId,
    providerVersion: payloadHash,
    payloadVersion: 1,
    payloadHash,
    normalized: booking,
    correlationId: `aiosell-res-${payloadHash}`,
    receivedAt,
  });
  return result.status === "ok";
}

export function createAiosellInboundHandler(sql: SqlQueryable): InboundHandler {
  return async (job, ctx) => {
    const event = normalizedSchema.safeParse(job.normalized);
    if (job.provider !== AIOSELL_PROVIDER || job.accountRef !== AIOSELL_HOTEL || !event.success) {
      return { kind: "terminal", code: "aiosell_payload_invalid" };
    }
    try {
      const { rows } = await sql.query("select public.aiosell_ingest($1, $2, $3::jsonb) as r", [
        job.propertyId,
        ctx.idempotencyKey,
        JSON.stringify(event.data),
      ]);
      const { r } = rows[0] as { r: { reservation_id?: string; conflict_id?: string } };
      return { kind: "succeeded", externalRef: r.conflict_id ?? r.reservation_id ?? null };
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : null;
      return code === "PT422" || code === "PT409"
        ? { kind: "terminal", code: "aiosell_event_rejected" }
        : { kind: "retryable", code: "aiosell_store_unavailable" };
    }
  };
}
