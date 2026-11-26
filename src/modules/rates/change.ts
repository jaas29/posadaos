// Owner rate/restriction change: input validation plus the pure state transition used by
// the labeled fixture repository. The canonical database function implements the same
// rules inside one transaction.
import { z } from "zod";
import { addDays, eachNight, isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import type { NightRule, RatePlan, RoomTypeCapacity } from "./types";

export const MAX_CHANGE_NIGHTS = 366;
const MINOR_TEXT = /^(0|[1-9]\d{0,15})$/;

const localDate = z
  .string()
  .refine(isLocalDate, { message: "Ingrese una fecha válida (AAAA-MM-DD)." })
  .transform((value) => value as LocalDate);

const minorAmount = z
  .string()
  .trim()
  .regex(MINOR_TEXT, { message: "Use un monto entero en unidades menores (sin decimales)." });

const stayLength = z.number().int().min(1, { message: "Debe ser al menos 1 noche." }).max(365);

/** Only provided fields change; null clears an optional limit or the nightly price. */
export const ratePatchSchema = z
  .object({
    amountMinor: minorAmount.nullable().optional(),
    includedOccupancy: z.number().int().min(1).max(20).optional(),
    extraAdultMinor: minorAmount.optional(),
    extraChildMinor: minorAmount.optional(),
    minStay: stayLength.nullable().optional(),
    maxStay: stayLength.nullable().optional(),
    stopSell: z.boolean().optional(),
    closedToArrival: z.boolean().optional(),
    closedToDeparture: z.boolean().optional(),
    maxOccupancy: z.number().int().min(1).max(20).nullable().optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "Indique al menos un cambio de tarifa o restricción.",
  });

export type RatePatch = z.output<typeof ratePatchSchema>;

export const rateChangeInputSchema = z
  .object({
    ratePlanId: z.uuid({ message: "Seleccione un plan de tarifas." }),
    roomTypeId: z.uuid({ message: "Seleccione un tipo de habitación." }),
    from: localDate,
    /** Exclusive end date: the change covers local nights in [from, to). */
    to: localDate,
    /** Optional weekdays (0 = domingo … 6 = sábado); empty or absent = every night. */
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    expectedRevision: z.number().int().min(0),
    idempotencyKey: z.string().min(8).max(200),
    reason: z
      .string()
      .trim()
      .min(3, { message: "Indique el motivo del cambio (mínimo 3 caracteres)." })
      .max(500, { message: "El motivo no puede superar 500 caracteres." }),
    patch: ratePatchSchema,
  })
  .refine((input) => input.to > input.from, {
    message: "La fecha final debe ser posterior a la inicial.",
    path: ["to"],
  })
  .refine((input) => nightsBetween(input.from, input.to) <= MAX_CHANGE_NIGHTS, {
    message: `Un cambio puede cubrir como máximo ${MAX_CHANGE_NIGHTS} noches.`,
    path: ["to"],
  });

export type RateChangeInput = z.input<typeof rateChangeInputSchema>;
export type ValidRateChangeInput = z.output<typeof rateChangeInputSchema>;

export interface RateChangeResult {
  ratePlanId: string;
  revision: number;
  changedNights: LocalDate[];
  replayed: boolean;
}

export interface RateChangeEvent {
  ratePlanId: string;
  revision: number;
  actorId: string;
  reason: string;
  roomTypeId: string;
  from: LocalDate;
  to: LocalDate;
  weekdays: number[];
  patch: RatePatch;
  changedNights: LocalDate[];
  idempotencyKey: string;
  requestHash: string;
  occurredAt: string;
}

/** Canonical request hash used to detect an idempotency key reused for another change. */
export function rateChangeHash(input: ValidRateChangeInput): string {
  const canonical = {
    ratePlanId: input.ratePlanId,
    roomTypeId: input.roomTypeId,
    from: input.from,
    to: input.to,
    weekdays: [...new Set(input.weekdays ?? [])].sort(),
    expectedRevision: input.expectedRevision,
    reason: input.reason,
    patch: Object.fromEntries(
      Object.entries(input.patch)
        .filter(([, value]) => value !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
  return JSON.stringify(canonical);
}

function weekdayOf(date: LocalDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Night rule defaults for a night that had no rule yet: no price, no restrictions. */
export function emptyNightRule(date: LocalDate, roomTypeId: string): NightRule {
  return {
    date,
    roomTypeId,
    amountMinor: null,
    includedOccupancy: 2,
    extraAdultMinor: "0",
    extraChildMinor: "0",
    minStay: null,
    maxStay: null,
    stopSell: false,
    closedToArrival: false,
    closedToDeparture: false,
    maxOccupancy: null,
    revision: 0,
  };
}

export interface ApplyChangeState {
  plan: RatePlan;
  roomType: RoomTypeCapacity;
  /** Existing rules for [from, to) of this plan/room type. */
  nights: readonly NightRule[];
  events: readonly RateChangeEvent[];
}

export type ApplyChangeOutcome =
  | { kind: "replay"; result: RateChangeResult }
  | {
      kind: "applied";
      result: RateChangeResult;
      plan: RatePlan;
      nights: NightRule[];
      event: RateChangeEvent;
    };

/**
 * Pure transition: idempotency, stale revision, per-night validation, then new state.
 * Callers persist plan/nights/event atomically.
 */
export function applyRateChange(
  state: ApplyChangeState,
  input: ValidRateChangeInput,
  actorId: string,
  now: Date,
): OperationResult<ApplyChangeOutcome> {
  const hash = rateChangeHash(input);
  const previous = state.events.find(
    (event) =>
      event.ratePlanId === input.ratePlanId && event.idempotencyKey === input.idempotencyKey,
  );
  if (previous) {
    if (previous.requestHash !== hash) {
      return {
        status: "conflict",
        code: "idempotency_key_reused",
        message:
          "Esta clave de envío ya se usó para un cambio diferente. Recargue la página e intente de nuevo.",
      };
    }
    return {
      status: "ok",
      data: {
        kind: "replay",
        result: {
          ratePlanId: previous.ratePlanId,
          revision: previous.revision,
          changedNights: previous.changedNights,
          replayed: true,
        },
      },
    };
  }

  if (input.expectedRevision !== state.plan.revision) {
    return {
      status: "conflict",
      code: "stale_revision",
      message:
        "Las tarifas cambiaron mientras editaba (otra persona guardó un cambio). Revise los valores actuales antes de volver a guardar.",
      details: { currentRevision: state.plan.revision },
    };
  }

  const patch = input.patch;
  if (patch.maxOccupancy != null && patch.maxOccupancy > state.roomType.maxOccupancy) {
    return {
      status: "validation",
      code: "occupancy_above_room_type",
      field: "patch.maxOccupancy",
      message: `La ocupación máxima no puede superar la capacidad de «${state.roomType.name}» (${state.roomType.maxOccupancy}).`,
    };
  }
  if (
    patch.includedOccupancy !== undefined &&
    patch.includedOccupancy > state.roomType.maxOccupancy
  ) {
    return {
      status: "validation",
      code: "included_above_room_type",
      field: "patch.includedOccupancy",
      message: `Las personas incluidas no pueden superar la capacidad de «${state.roomType.name}» (${state.roomType.maxOccupancy}).`,
    };
  }

  const weekdays = new Set(input.weekdays ?? []);
  const existing = new Map(state.nights.map((rule) => [rule.date, rule]));
  const revision = state.plan.revision + 1;
  const changed: NightRule[] = [];
  for (const date of eachNight(input.from, input.to)) {
    if (weekdays.size > 0 && !weekdays.has(weekdayOf(date))) continue;
    const current = existing.get(date) ?? {
      ...emptyNightRule(date, input.roomTypeId),
      includedOccupancy: Math.min(2, state.roomType.maxOccupancy),
    };
    const next: NightRule = { ...current, revision };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
    }
    if (next.minStay !== null && next.maxStay !== null && next.minStay > next.maxStay) {
      return {
        status: "validation",
        code: "min_above_max_stay",
        field: "patch.minStay",
        message: `La estadía mínima (${next.minStay}) supera la máxima (${next.maxStay}) en la noche ${date}.`,
      };
    }
    if (next.maxOccupancy !== null && next.maxOccupancy > state.roomType.maxOccupancy) {
      return {
        status: "validation",
        code: "occupancy_above_room_type",
        field: "patch.maxOccupancy",
        message: `La ocupación de la noche ${date} supera la capacidad del tipo de habitación.`,
      };
    }
    changed.push(next);
  }
  if (changed.length === 0) {
    return {
      status: "validation",
      code: "no_nights_selected",
      field: "weekdays",
      message: "Ninguna noche del rango coincide con los días seleccionados.",
    };
  }

  const changedNights = changed.map((rule) => rule.date);
  const event: RateChangeEvent = {
    ratePlanId: input.ratePlanId,
    revision,
    actorId,
    reason: input.reason,
    roomTypeId: input.roomTypeId,
    from: input.from,
    to: input.to,
    weekdays: [...weekdays].sort(),
    patch,
    changedNights,
    idempotencyKey: input.idempotencyKey,
    requestHash: hash,
    occurredAt: now.toISOString(),
  };
  return {
    status: "ok",
    data: {
      kind: "applied",
      result: { ratePlanId: input.ratePlanId, revision, changedNights, replayed: false },
      plan: { ...state.plan, revision },
      nights: changed,
      event,
    },
  };
}

/** Nights a quote needs: every stay night plus the departure date (closed-to-departure). */
export function quoteRuleWindow(arrival: LocalDate, departure: LocalDate) {
  return { from: arrival, to: addDays(departure, 1) };
}
