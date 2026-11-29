import { z } from "zod";
import {
  addDays,
  isLocalDate,
  nightsBetween,
  parseLocalDate,
  type LocalDate,
} from "@/contracts/dates";

export const languageSchema = z.enum(["es", "en"]);
export type BookingLanguage = z.infer<typeof languageSchema>;
export const getLanguage = (value: unknown): BookingLanguage => (value === "en" ? "en" : "es");
export const slugSchema = z.string().regex(/^[a-z0-9-]{2,64}$/);
export const idSchema = z.uuid();

const localDate = z.string().refine(isLocalDate).transform(parseLocalDate);
function intText(min: number, max: number) {
  return z
    .string()
    .regex(/^\d{1,2}$/)
    .transform(Number)
    .pipe(z.int().min(min).max(max));
}

export const searchSchema = z.object({
  arrival: localDate,
  departure: localDate,
  rooms: intText(1, 8),
  adults: intText(1, 12),
  children: intText(0, 12),
});
export type BookingSearch = z.infer<typeof searchSchema>;

export function parseSearch(
  values: unknown,
  limits: { max_rooms: number; max_nights: number },
  today: LocalDate,
) {
  const result = searchSchema.safeParse(values);
  if (!result.success) return null;
  const input = result.data;
  const nights = nightsBetween(input.arrival, input.departure);
  if (
    input.arrival < today ||
    input.arrival > addDays(today, 730) ||
    nights < 1 ||
    nights > limits.max_nights ||
    input.rooms > limits.max_rooms
  )
    return null;
  return input;
}

export const marketingNotice = {
  es: "Quiero recibir noticias y ofertas del hotel.",
  en: "I would like to receive hotel news and offers.",
} satisfies Record<BookingLanguage, string>;

export const guestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  phone: z
    .string()
    .trim()
    .regex(/^[+0-9][0-9 ()+.-]{5,39}$/)
    .refine((value) => /\d{6}/.test(value.replace(/\D/g, ""))),
  country: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(2000),
  privacy: z.literal(true),
  marketing: z.boolean(),
});
export type BookingGuest = z.infer<typeof guestSchema>;

export const policyKeys = ["cancellation", "deposit", "checkin", "privacy"] as const;
export const policySchema = z.object({
  cancellation: z.string().trim().max(2500),
  deposit: z.string().trim().max(2500),
  checkin: z.string().trim().max(2500),
  privacy: z.string().trim().max(2500),
});
export const policiesSchema = z.object({ es: policySchema, en: policySchema });
export const roomInfoSchema = z.object({
  sell: z.boolean(),
  es: z.string().trim().max(800),
  en: z.string().trim().max(800),
  photo: z.union([
    z.literal(""),
    z
      .string()
      .trim()
      .max(500)
      .pipe(z.url({ protocol: /^https$/ })),
  ]),
});
export const bookingStatus = z.enum(["pending", "confirmed"]);
const limits = { max_rooms: z.int().min(1).max(8), max_nights: z.int().min(1).max(60) };
const settingsSchema = z.object({
  ...limits,
  revision: z.int().nonnegative(),
  enabled: z.boolean(),
  booking_status: bookingStatus,
  rate_plan_id: idSchema.nullable(),
  policies: policiesSchema,
  rooms: z.record(idSchema, roomInfoSchema),
});

export const ownerConfigSchema = z.object({
  settings: settingsSchema.nullable(),
  mode: z.enum(["posadaos", "cloudbeds"]),
  plans: z.array(z.object({ id: idSchema, name: z.string() })),
  room_types: z.array(z.object({ id: idSchema, name: z.string(), active: z.boolean() })),
});
export type BookingOwnerConfig = z.infer<typeof ownerConfigSchema>;

export const defaults: NonNullable<BookingOwnerConfig["settings"]> = {
  revision: 0,
  enabled: false,
  booking_status: "pending",
  rate_plan_id: null,
  max_rooms: 1,
  max_nights: 14,
  rooms: {},
  policies: {
    es: {
      cancellation: "",
      checkin: "",
      deposit: "Pago al llegar. El hotel le contactará.",
      privacy: "",
    },
    en: {
      cancellation: "",
      checkin: "",
      deposit: "Pay on arrival. The hotel will contact you.",
      privacy: "",
    },
  },
};

export const publicPageSchema = z.object({
  ...limits,
  name: z.string(),
  timezone: z.string(),
  fixture: z.boolean(),
  status: bookingStatus,
  policies: policiesSchema,
});
export type BookingPage = z.infer<typeof publicPageSchema>;

const minor = z.string().regex(/^\d+$/);
export const optionSchema = z.object({
  id: idSchema,
  name: z.string(),
  info: roomInfoSchema,
  quote: z.object({
    currency: z.literal("CRC"),
    total_minor: minor,
    nightly: z.array(z.object({ date: localDate, total_minor: minor })).min(1),
  }),
});
export type BookingOption = z.infer<typeof optionSchema>;
export const optionsSchema = z.object({
  id: idSchema.nullable().optional(),
  options: z.array(optionSchema),
});
export const offerSchema = z.object({
  arrival: localDate,
  departure: localDate,
  rooms: z.int().positive(),
  adults: z.int().positive(),
  children: z.int().nonnegative(),
  option: optionSchema,
});
export type BookingOffer = z.infer<typeof offerSchema>;
export const submitSchema = z.object({ receipt: idSchema, replayed: z.boolean() });
export const receiptSchema = z.object({
  code: z.string(),
  status: z.enum(["pending", "confirmed", "in_house", "checked_out", "cancelled", "no_show"]),
});
export const recentBookingsSchema = z.array(
  z.object({
    id: idSchema,
    code: z.string(),
    pending: z.boolean(),
    email_queued: z.boolean(),
  }),
);
