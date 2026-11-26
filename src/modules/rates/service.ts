// Rates service: authorization, input validation and orchestration over a RateRepository.
// Reads need reservations.view; changes need rates.manage (rechecked by the store).
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { Money } from "@/contracts/money";
import type { OperationResult } from "@/contracts/result";
import {
  quoteRuleWindow,
  rateChangeInputSchema,
  type RateChangeEvent,
  type RateChangeInput,
  type RateChangeResult,
} from "./change";
import { planConfigInputSchema, type PlanConfigInput, type PlanConfigResult } from "./plan-config";
import { MAX_QUOTE_NIGHTS, quoteStay, totalsByCurrency } from "./quote";
import type { RateRepository } from "./repository";
import type { NightRule, QuoteRequest, RatePlan, RoomTypeCapacity, StayQuote } from "./types";

export const MAX_GRID_NIGHTS = 62;

const localDate = z
  .string()
  .refine(isLocalDate, { message: "Ingrese una fecha válida (AAAA-MM-DD)." })
  .transform((value) => value as LocalDate);

export const quoteRequestSchema = z
  .object({
    ratePlanId: z.uuid({ message: "Seleccione un plan de tarifas." }),
    roomTypeId: z.uuid({ message: "Seleccione un tipo de habitación." }),
    arrival: localDate,
    departure: localDate,
    adults: z.coerce
      .number({ message: "Indique el número de adultos." })
      .int()
      .min(1, { message: "Debe haber al menos un adulto." })
      .max(20),
    children: z.coerce.number().int().min(0, { message: "Número de niños inválido." }).max(20),
  })
  .refine((value) => value.departure > value.arrival, {
    message: "La salida debe ser posterior a la llegada.",
    path: ["departure"],
  })
  .refine((value) => nightsBetween(value.arrival, value.departure) <= MAX_QUOTE_NIGHTS, {
    message: `Una cotización cubre como máximo ${MAX_QUOTE_NIGHTS} noches.`,
    path: ["departure"],
  });

function invalid(error: z.ZodError, prefix = ""): OperationResult<never> {
  const issue = error.issues[0]!;
  return {
    status: "validation",
    code: "invalid_input",
    message: issue.message,
    field: [prefix, ...issue.path.map(String)].filter(Boolean).join("."),
  };
}

const DENIED_VIEW: OperationResult<never> = {
  status: "denied",
  code: "permission_denied",
  message: "No tiene permiso para consultar tarifas de esta propiedad.",
};

const DENIED_MANAGE: OperationResult<never> = {
  status: "denied",
  code: "permission_denied",
  message: "Solo personal con permiso de gestión de tarifas puede cambiar tarifas o restricciones.",
};

export interface RateGrid {
  plan: RatePlan;
  roomType: RoomTypeCapacity;
  from: LocalDate;
  to: LocalDate;
  nights: NightRule[];
}

export interface MultiQuote {
  quotes: StayQuote[];
  /** Present only when every item is quoted; one entry per currency, never mixed. */
  totals: Money[] | null;
}

export function createRateService(options: {
  repository: RateRepository;
  actor: Actor;
  /** Active room types from the property module (capacity is authoritative there). */
  roomTypes: readonly RoomTypeCapacity[];
}) {
  const { repository, actor, roomTypes } = options;
  const propertyId = actor.property.id;
  const canView = actor.permissions.has("reservations.view");

  const roomTypeFor = (id: string): OperationResult<RoomTypeCapacity> => {
    const type = roomTypes.find((candidate) => candidate.id === id);
    return type
      ? { status: "ok", data: type }
      : {
          status: "not_found",
          code: "room_type_not_found",
          message: "Tipo de habitación no encontrado.",
        };
  };

  async function quote(raw: unknown): Promise<OperationResult<StayQuote>> {
    if (!canView) return DENIED_VIEW;
    const parsed = quoteRequestSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error);
    const selling = await repository.checkSelling?.(propertyId);
    if (selling && selling.status !== "ok") return selling;
    const request: QuoteRequest = parsed.data;
    const type = roomTypeFor(request.roomTypeId);
    if (type.status !== "ok") return type;
    const plan = await repository.getPlan(propertyId, request.ratePlanId);
    if (plan.status !== "ok") return plan;
    const window = quoteRuleWindow(request.arrival, request.departure);
    const nights = await repository.loadNights(
      propertyId,
      request.ratePlanId,
      request.roomTypeId,
      window.from,
      window.to,
    );
    if (nights.status !== "ok") return nights;
    return { status: "ok", data: quoteStay(plan.data, type.data, request, nights.data) };
  }

  return {
    mode: repository.mode,

    async listPlans(): Promise<OperationResult<RatePlan[]>> {
      if (!canView) return DENIED_VIEW;
      return repository.listPlans(propertyId);
    },

    async getGrid(input: {
      ratePlanId: string;
      roomTypeId: string;
      from: LocalDate;
      to: LocalDate;
    }): Promise<OperationResult<RateGrid>> {
      if (!canView) return DENIED_VIEW;
      const length = nightsBetween(input.from, input.to);
      if (length < 1 || length > MAX_GRID_NIGHTS) {
        return {
          status: "validation",
          code: "invalid_range",
          field: "to",
          message: `El rango debe tener entre 1 y ${MAX_GRID_NIGHTS} noches.`,
        };
      }
      const type = roomTypeFor(input.roomTypeId);
      if (type.status !== "ok") return type;
      const plan = await repository.getPlan(propertyId, input.ratePlanId);
      if (plan.status !== "ok") return plan;
      const nights = await repository.loadNights(
        propertyId,
        input.ratePlanId,
        input.roomTypeId,
        input.from,
        input.to,
      );
      if (nights.status !== "ok") return nights;
      return {
        status: "ok",
        data: {
          plan: plan.data,
          roomType: type.data,
          from: input.from,
          to: input.to,
          nights: nights.data,
        },
      };
    },

    quote,

    /** Quotes several stay items; totals are grouped per currency and never summed across. */
    async quoteMany(raw: unknown[]): Promise<OperationResult<MultiQuote>> {
      if (!canView) return DENIED_VIEW;
      const quotes: StayQuote[] = [];
      for (const [index, item] of raw.entries()) {
        const result = await quote(item);
        if (result.status === "validation") return { ...result, itemIndex: index };
        if (result.status !== "ok") return result;
        quotes.push(result.data);
      }
      const allQuoted = quotes.every((q) => q.outcome === "quoted");
      return {
        status: "ok",
        data: { quotes, totals: allQuoted ? totalsByCurrency(quotes) : null },
      };
    },

    async changeRates(raw: RateChangeInput): Promise<OperationResult<RateChangeResult>> {
      if (!actor.permissions.has("rates.manage")) return DENIED_MANAGE;
      const parsed = rateChangeInputSchema.safeParse(raw);
      if (!parsed.success) return invalid(parsed.error);
      const type = roomTypeFor(parsed.data.roomTypeId);
      if (type.status !== "ok") return type;
      return repository.applyChange(propertyId, actor.userId, type.data, parsed.data);
    },

    async configurePlan(raw: PlanConfigInput): Promise<OperationResult<PlanConfigResult>> {
      if (!actor.permissions.has("rates.manage")) return DENIED_MANAGE;
      const parsed = planConfigInputSchema.safeParse(raw);
      if (!parsed.success) return invalid(parsed.error);
      if (parsed.data.ratePlanId && parsed.data.expectedRevision === undefined) {
        return {
          status: "validation",
          code: "invalid_input",
          field: "expectedRevision",
          message: "Falta la revisión esperada del plan.",
        };
      }
      return repository.configurePlan(propertyId, actor.userId, parsed.data);
    },

    async listChanges(ratePlanId: string, limit = 20): Promise<OperationResult<RateChangeEvent[]>> {
      if (!actor.permissions.has("rates.manage") && !actor.permissions.has("reports.owner")) {
        return DENIED_MANAGE;
      }
      return repository.listChanges(propertyId, ratePlanId, limit);
    },
  };
}

export type RateService = ReturnType<typeof createRateService>;
