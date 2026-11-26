// Provider-neutral OTA (Booking.com / Expedia) shapes used between provider adapters, the
// worker and the SQL entry points of supabase/migrations/20261103190000_p14_booking.sql.
// Provider wire formats never appear here; each adapter maps them (and marks which parts of
// that mapping are verified against public documentation and which are assumed).
import { z } from "zod";

export const OTA_PROVIDERS = ["booking", "expedia"] as const;
export type OtaProvider = (typeof OTA_PROVIDERS)[number];

export const OTA_PROVIDER_LABELS: Record<OtaProvider, string> = {
  booking: "Booking.com",
  expedia: "Expedia",
};

export function isOtaProvider(value: unknown): value is OtaProvider {
  return typeof value === "string" && (OTA_PROVIDERS as readonly string[]).includes(value);
}

/** Inbound job kinds (namespaced so they never collide with e-mail/WhatsApp handlers). */
export const OTA_RESERVATION_KIND = "ota.reservation.notify";
export const OTA_MESSAGE_KIND = "ota.message.received";

/** Outbound job kinds an OTA adapter may deliver. */
export const OTA_ARI_KINDS = [
  "inventory.publish",
  "rates.publish",
  "restrictions.publish",
] as const;
export const OTA_MESSAGE_SEND_KIND = "message.send";
export const OTA_CONFIRM_KIND = "reservation.confirm";

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const externalId = z.string().trim().min(1).max(100);

/** Full current state of one channel booking (new/modified) or its cancellation. */
export const otaReservationSchema = z.object({
  externalReservationId: externalId,
  /** Monotonic provider version (e.g. last-modified instant in epoch ms). */
  version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: z.enum(["new", "modified", "cancelled"]),
  guest: z.object({
    fullName: z.string().trim().max(200),
    email: z.string().trim().max(320).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
  }),
  rooms: z
    .array(
      z.object({
        externalRoomId: z.string().trim().min(1).max(64),
        externalRateId: z.string().trim().max(64).nullable().optional(),
        arrival: localDate,
        departure: localDate,
        adults: z.number().int().min(1).max(20),
        children: z.number().int().min(0).max(20),
      }),
    )
    .max(10),
  /** Provider-reported total: evidence only, never a ledger entry or a charge. */
  totalMinor: z
    .string()
    .regex(/^-?\d{1,18}$/)
    .nullable()
    .optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  notes: z.string().max(4000).nullable().optional(),
});
export type OtaReservation = z.infer<typeof otaReservationSchema>;

export const otaMessageSchema = z.object({
  externalConversationId: z.string().trim().min(1).max(300),
  externalMessageId: z.string().trim().min(1).max(300),
  externalReservationId: z.string().trim().max(100).nullable().optional(),
  /** Untrusted guest text: stored and rendered as plain text only. */
  body: z.string().max(20_000),
  senderDisplay: z.string().max(200).nullable().optional(),
  occurredAt: z.string().nullable().optional(),
});
export type OtaMessage = z.infer<typeof otaMessageSchema>;

const nightsBase = { hotelId: z.string(), externalRoomId: z.string(), from: localDate };

export const inventoryJobSchema = z.object({
  ...nightsBase,
  kind: z.literal("inventory.publish"),
  nights: z.array(z.object({ date: localDate, available: z.number().int().min(0) })).min(1),
});
export const ratesJobSchema = z.object({
  ...nightsBase,
  kind: z.literal("rates.publish"),
  externalRateId: z.string(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  minorUnitScale: z.number().int().min(0).max(4),
  nights: z
    .array(
      z.object({
        date: localDate,
        amountMinor: z
          .string()
          .regex(/^\d{1,18}$/)
          .nullable(),
        includedOccupancy: z.number().int().min(1).max(20),
      }),
    )
    .min(1),
});
export const restrictionsJobSchema = z.object({
  ...nightsBase,
  kind: z.literal("restrictions.publish"),
  externalRateId: z.string(),
  nights: z
    .array(
      z.object({
        date: localDate,
        closed: z.boolean(),
        minStay: z.number().int().nullable(),
        maxStay: z.number().int().nullable(),
        closedToArrival: z.boolean(),
        closedToDeparture: z.boolean(),
      }),
    )
    .min(1),
});
export const messageSendJobSchema = z.object({
  messageId: z.string(),
  hotelId: z.string(),
  conversationId: z.string().min(1).max(300),
  externalReservationId: z.string().nullable(),
  body: z.string().min(1).max(10_000),
});
export const confirmJobSchema = z.object({
  hotelId: z.string(),
  externalReservationId: z.string(),
  confirmationCode: z.string(),
});

export type InventoryJob = z.infer<typeof inventoryJobSchema>;
export type RatesJob = z.infer<typeof ratesJobSchema>;
export type RestrictionsJob = z.infer<typeof restrictionsJobSchema>;
export type MessageSendJob = z.infer<typeof messageSendJobSchema>;
export type ConfirmJob = z.infer<typeof confirmJobSchema>;

/** One poll of a provider: what to put in the durable inbox, and what to acknowledge after. */
export type OtaPullResult =
  | {
      status: "ok";
      reservations: OtaReservation[];
      messages: OtaMessage[];
      /** Opaque provider acknowledgement data, sent only after every item is in the inbox. */
      receipt: { reservationIds: string[]; messageIds: string[] };
    }
  | { status: "failed"; code: string };
