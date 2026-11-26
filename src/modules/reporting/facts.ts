// Recorded facts returned by public.read_report_facts, parsed at the boundary.
// Facts carry no derived money: every figure is computed in ./calculate.ts.
import { z } from "zod";
import { RESERVATION_SOURCES, RESERVATION_STATUSES } from "@/contracts/reservations";
import { isLocalDate, type LocalDate } from "@/contracts/dates";

const localDate = z
  .string()
  .refine(isLocalDate, "fecha local inválida")
  .transform((v) => v as LocalDate);
const minor = z.string().regex(/^-?(0|[1-9]\d*)$/);
const currency = z.string().regex(/^[A-Z]{3}$/);

const status = z.enum(RESERVATION_STATUSES);
const source = z.enum(RESERVATION_SOURCES);

export const ENTRY_KINDS = [
  "charge",
  "tax",
  "payment",
  "refund",
  "adjustment",
  "reversal",
] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];
const entryKind = z.enum(ENTRY_KINDS);

export const READINESS_STATES = ["clean", "dirty", "unknown", "out_of_service"] as const;
export type ReadinessState = (typeof READINESS_STATES)[number];

export const reportFactsSchema = z.object({
  property: z.object({ id: z.string(), name: z.string(), timezone: z.string(), today: localDate }),
  from: localDate,
  to: localDate,
  on: localDate,
  currencies: z.array(z.object({ currency, minor_unit_scale: z.number().int().min(0).max(3) })),
  room_types: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })),
  rooms: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      room_type_id: z.string(),
      active: z.boolean(),
    }),
  ),
  blocks: z.array(
    z.object({
      id: z.string(),
      room_id: z.string(),
      arrival: localDate,
      departure: localDate,
      released_on: localDate.nullable(),
    }),
  ),
  reservations: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      status,
      source,
      currency,
      created_on: localDate,
      hold_expired: z.boolean(),
      cancellation: z
        .object({ on: localDate, kind: z.enum(["cancel", "hold_expired"]) })
        .nullable(),
    }),
  ),
  stay_items: z.array(
    z.object({
      id: z.string(),
      reservation_id: z.string(),
      room_type_id: z.string(),
      arrival: localDate,
      departure: localDate,
    }),
  ),
  assignments: z.array(
    z.object({
      stay_item_id: z.string(),
      room_id: z.string().nullable(),
      arrival: localDate,
      departure: localDate,
    }),
  ),
  prices: z.array(
    z.object({
      stay_item_id: z.string(),
      currency,
      nightly: z.array(z.object({ date: localDate, room_minor: minor })),
    }),
  ),
  entries: z.array(
    z.object({
      id: z.string(),
      folio_id: z.string(),
      reservation_id: z.string(),
      reservation_status: status,
      kind: entryKind,
      amount_minor: minor,
      currency,
      occurred_on: localDate,
      reversed_kind: entryKind.nullable(),
    }),
  ),
  balances: z.array(
    z.object({
      reservation_id: z.string(),
      folios: z.array(
        z.object({ folio_id: z.string(), currency, balance_minor: minor, revision: z.number() }),
      ),
      unreconciled: z.boolean(),
    }),
  ),
  readiness: z.array(z.object({ room_id: z.string(), readiness: z.enum(READINESS_STATES) })),
  open_tasks: z.array(
    z.object({
      kind: z.enum(["cleaning", "maintenance"]),
      status: z.enum(["open", "in_progress"]),
      due_date: localDate.nullable(),
      room_id: z.string().nullable(),
    }),
  ),
});

export type ReportFacts = z.infer<typeof reportFactsSchema>;
