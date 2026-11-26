// Typed database adapter for the canonical rates migration. SQL remains authoritative
// for mutations and quote revalidation; this repository maps the public row contracts.
import { checkLocalSelling } from "@/modules/cloudbeds/source";
import type { PostgrestError } from "@supabase/supabase-js";
import { parseLocalDate, type LocalDate } from "@/contracts/dates";
import { parseCurrency } from "@/contracts/money";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import type { Json } from "@/platform/supabase/database.types";
import type { RateChangeEvent } from "./change";
import type { RateRepository } from "./repository";
import type { ChargeComponent, NightRule, RatePlan } from "./types";

type Row = Record<string, unknown>;

const VALIDATION_MESSAGES: Record<string, string> = {
  reason_invalid: "Indique el motivo del cambio (entre 3 y 500 caracteres).",
  range_invalid: "El rango de noches no es válido (máximo 366 noches).",
  patch_empty: "Indique al menos un cambio de tarifa o restricción.",
  patch_unknown_field: "El cambio contiene un campo no permitido.",
  patch_malformed: "Algún valor del cambio no es válido.",
  occupancy_above_room_type: "La ocupación no puede superar la capacidad del tipo de habitación.",
  min_above_max_stay: "La estadía mínima no puede superar la máxima.",
  no_nights_selected: "Ninguna noche del rango coincide con los días seleccionados.",
  idempotency_key_invalid: "Clave de envío inválida. Recargue la página.",
  plan_malformed: "La configuración del plan no es válida.",
  plan_invalid: "La configuración del plan o de sus cargos no es válida.",
  plan_code_taken: "Ya existe un plan con ese código.",
  currency_immutable:
    "La moneda de un plan no se puede cambiar. Cree un plan nuevo en la otra moneda; las tarifas existentes no se convierten.",
};

const FIELD_FOR: Record<string, string> = {
  reason_invalid: "reason",
  range_invalid: "to",
  occupancy_above_room_type: "patch.maxOccupancy",
  min_above_max_stay: "patch.minStay",
  no_nights_selected: "weekdays",
  plan_code_taken: "code",
  currency_immutable: "currency",
};

function parseDetails(details: string | null): unknown {
  if (!details) return undefined;
  try {
    return JSON.parse(details);
  } catch {
    return undefined;
  }
}

export function mapRateError(
  error: Pick<PostgrestError, "code" | "message" | "details" | "hint">,
): FailedResult {
  switch (error.code) {
    case "PT401":
      return {
        status: "denied",
        code: "not_authenticated",
        message: "Su sesión no es válida o expiró. Ingrese de nuevo.",
      };
    case "PT403":
    case "42501":
      return {
        status: "denied",
        code: "permission_denied",
        message:
          "Solo personal con permiso de gestión de tarifas puede cambiar tarifas o restricciones.",
      };
    case "PT404":
      return {
        status: "not_found",
        code: error.message,
        message:
          error.message === "room_type_not_found"
            ? "Tipo de habitación no encontrado."
            : "Plan de tarifas no encontrado.",
      };
    case "PT409":
      if (error.message === "stale_revision") {
        const details = parseDetails(error.details) as { current_revision?: number } | undefined;
        return {
          status: "conflict",
          code: "stale_revision",
          message:
            "Las tarifas cambiaron mientras editaba (otra persona guardó un cambio). Revise los valores actuales antes de volver a guardar.",
          details: { currentRevision: details?.current_revision },
        };
      }
      return {
        status: "conflict",
        code: "idempotency_key_reused",
        message:
          "Esta clave de envío ya se usó para un cambio diferente. Recargue la página e intente de nuevo.",
      };
    case "PT422": {
      const reason = error.details ?? "validation_failed";
      return {
        status: "validation",
        code: reason,
        field: FIELD_FOR[reason],
        message: VALIDATION_MESSAGES[reason] ?? "Los datos del cambio de tarifas no son válidos.",
      };
    }
    default: {
      const correlationId = crypto.randomUUID();
      console.error("[rates] database error", { correlationId, code: error.code });
      return {
        status: "retryable_failure",
        code: "database_error",
        message: `No se pudo completar la operación de tarifas por un error de la base de datos. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
        correlationId,
      };
    }
  }
}

const minorText = (value: unknown): string => String(value);

function toCharge(row: Row): ChargeComponent {
  const calculation = row.calculation as ChargeComponent["calculation"]["type"];
  return {
    code: String(row.code),
    label: String(row.label),
    kind: row.kind as "tax" | "fee",
    included: Boolean(row.included),
    calculation:
      calculation === "percent_of_room"
        ? { type: calculation, basisPoints: Number(row.basis_points) }
        : { type: calculation, amountMinor: minorText(row.amount_minor) },
  };
}

function toPlan(row: Row, isFixture: boolean): RatePlan {
  const charges = ((row.rate_plan_charges as Row[] | null) ?? [])
    .slice()
    .sort(
      (a, b) =>
        Number(a.sort_order) - Number(b.sort_order) || String(a.code).localeCompare(String(b.code)),
    )
    .map(toCharge);
  return {
    id: String(row.id),
    propertyId: String(row.property_id),
    code: String(row.code),
    name: String(row.name),
    currency: parseCurrency(String(row.currency)),
    revision: Number(row.revision),
    chargesStatus: row.charges_status === "configured" ? "configured" : "pending",
    stayLengthBasis: row.stay_length_basis === "every_night" ? "every_night" : "arrival_night",
    charges,
    isFixture,
  };
}

function toNight(row: Row): NightRule {
  const nullableInt = (value: unknown) =>
    value === null || value === undefined ? null : Number(value);
  return {
    date: parseLocalDate(String(row.night)),
    roomTypeId: String(row.room_type_id),
    amountMinor: row.amount_minor === null ? null : minorText(row.amount_minor),
    includedOccupancy: Number(row.included_occupancy),
    extraAdultMinor: minorText(row.extra_adult_minor),
    extraChildMinor: minorText(row.extra_child_minor),
    minStay: nullableInt(row.min_stay),
    maxStay: nullableInt(row.max_stay),
    stopSell: Boolean(row.stop_sell),
    closedToArrival: Boolean(row.closed_to_arrival),
    closedToDeparture: Boolean(row.closed_to_departure),
    maxOccupancy: nullableInt(row.max_occupancy),
    revision: Number(row.revision),
  };
}

const PLAN_COLUMNS =
  "id, property_id, code, name, currency, revision, charges_status, stay_length_basis, rate_plan_charges(code, label, kind, calculation, basis_points, amount_minor::text, included, sort_order)";

/**
 * bigint columns: PostgREST returns JSON numbers, which lose precision above 2^53. Rates
 * select them cast to text so minor units stay exact.
 */
const NIGHT_COLUMNS =
  "night, room_type_id, amount_minor::text, included_occupancy, extra_adult_minor::text, extra_child_minor::text, min_stay, max_stay, stop_sell, closed_to_arrival, closed_to_departure, max_occupancy, revision";

export function createDatabaseRateRepository(
  client: AppSupabaseClient,
  options: { propertyIsFixture: boolean },
): RateRepository {
  const db = client;
  return {
    mode: "database",
    checkSelling: (propertyId) => checkLocalSelling(client, propertyId),

    async listPlans(propertyId) {
      const { data, error } = await db
        .from("rate_plans")
        .select(PLAN_COLUMNS)
        .eq("property_id", propertyId)
        .eq("active", true)
        .order("code");
      if (error) return mapRateError(error);
      return {
        status: "ok",
        data: (data as unknown as Row[]).map((row) => toPlan(row, options.propertyIsFixture)),
      };
    },

    async getPlan(propertyId, ratePlanId) {
      const { data, error } = await db
        .from("rate_plans")
        .select(PLAN_COLUMNS)
        .eq("property_id", propertyId)
        .eq("id", ratePlanId)
        .maybeSingle();
      if (error) return mapRateError(error);
      if (!data)
        return {
          status: "not_found",
          code: "rate_plan_not_found",
          message: "Plan de tarifas no encontrado.",
        };
      return { status: "ok", data: toPlan(data as unknown as Row, options.propertyIsFixture) };
    },

    async loadNights(propertyId, ratePlanId, roomTypeId, from, to) {
      const { data, error } = await db
        .from("rate_nights")
        .select(NIGHT_COLUMNS)
        .eq("property_id", propertyId)
        .eq("rate_plan_id", ratePlanId)
        .eq("room_type_id", roomTypeId)
        .gte("night", from)
        .lt("night", to)
        .order("night");
      if (error) return mapRateError(error);
      return { status: "ok", data: (data as unknown as Row[]).map(toNight) };
    },

    async applyChange(propertyId, _actorId, roomType, input) {
      const patch: Record<string, unknown> = {};
      const names: Record<string, string> = {
        amountMinor: "amount_minor",
        includedOccupancy: "included_occupancy",
        extraAdultMinor: "extra_adult_minor",
        extraChildMinor: "extra_child_minor",
        minStay: "min_stay",
        maxStay: "max_stay",
        stopSell: "stop_sell",
        closedToArrival: "closed_to_arrival",
        closedToDeparture: "closed_to_departure",
        maxOccupancy: "max_occupancy",
      };
      for (const [key, value] of Object.entries(input.patch)) {
        if (value !== undefined) patch[names[key]!] = value;
      }
      const { data, error } = await db.rpc("change_rates", {
        p_property_id: propertyId,
        p_rate_plan_id: input.ratePlanId,
        p_room_type_id: roomType.id,
        p_from: input.from,
        p_to: input.to,
        p_weekdays: input.weekdays ?? [],
        p_expected_revision: input.expectedRevision,
        p_idempotency_key: input.idempotencyKey,
        p_reason: input.reason,
        p_patch: patch as Json,
      });
      if (error) return mapRateError(error);
      const row = data as {
        rate_plan_id: string;
        revision: number;
        changed_nights: string[];
        replayed: boolean;
      };
      return {
        status: "ok",
        data: {
          ratePlanId: row.rate_plan_id,
          revision: row.revision,
          changedNights: row.changed_nights.map((night) => parseLocalDate(night)),
          replayed: row.replayed,
        },
      };
    },

    async configurePlan(propertyId, _actorId, input) {
      const { data, error } = await db.rpc("configure_rate_plan", {
        p_property_id: propertyId,
        // PostgREST accepts SQL NULL here to select the create path; generated RPC
        // types currently model these UUID/integer arguments as non-nullable.
        p_rate_plan_id: (input.ratePlanId ?? null) as never,
        p_expected_revision: (input.expectedRevision ?? null) as never,
        p_idempotency_key: input.idempotencyKey,
        p_reason: input.reason,
        p_plan: {
          code: input.code,
          name: input.name,
          currency: input.currency,
          charges_status: input.chargesStatus,
          stay_length_basis: input.stayLengthBasis,
          charges: input.charges.map((charge) => ({
            code: charge.code,
            label: charge.label,
            kind: charge.kind,
            included: charge.included,
            calculation: charge.calculation.type,
            basis_points:
              charge.calculation.type === "percent_of_room" ? charge.calculation.basisPoints : null,
            amount_minor:
              charge.calculation.type === "percent_of_room" ? null : charge.calculation.amountMinor,
          })),
        },
      });
      if (error) return mapRateError(error);
      const row = data as {
        rate_plan_id: string;
        revision: number;
        created: boolean;
        replayed: boolean;
      };
      return {
        status: "ok",
        data: {
          ratePlanId: row.rate_plan_id,
          revision: row.revision,
          created: row.created,
          replayed: row.replayed,
        },
      };
    },

    async listChanges(propertyId, ratePlanId, limit) {
      const { data, error } = await db
        .from("rate_change_requests")
        .select(
          "rate_plan_id, revision, actor_id, reason, room_type_id, nights, weekdays, patch, changed_nights, idempotency_key, request_hash, occurred_at, kind",
        )
        .eq("property_id", propertyId)
        .eq("rate_plan_id", ratePlanId)
        .eq("kind", "nights")
        .order("occurred_at", { ascending: false })
        .limit(limit);
      if (error) return mapRateError(error);
      const events: RateChangeEvent[] = (data as unknown as Row[]).map((row) => {
        const range = /^\[(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})\)$/.exec(String(row.nights));
        return {
          ratePlanId: String(row.rate_plan_id),
          revision: Number(row.revision),
          actorId: String(row.actor_id),
          reason: String(row.reason),
          roomTypeId: String(row.room_type_id),
          from: (range?.[1] ?? "") as LocalDate,
          to: (range?.[2] ?? "") as LocalDate,
          weekdays: (row.weekdays as number[]) ?? [],
          patch: row.patch as RateChangeEvent["patch"],
          changedNights: ((row.changed_nights as string[]) ?? []) as LocalDate[],
          idempotencyKey: String(row.idempotency_key),
          requestHash: String(row.request_hash),
          occurredAt: String(row.occurred_at),
        };
      });
      return { status: "ok", data: events };
    },
  };
}

/** Narrow helper for callers that need to know whether the canonical rates schema exists. */
export async function ratesSchemaAvailable(
  client: AppSupabaseClient,
): Promise<OperationResult<boolean>> {
  const { error } = await client.from("rate_plans").select("id").limit(1);
  if (!error) return { status: "ok", data: true };
  if (error.code === "42P01" || error.code === "PGRST205") return { status: "ok", data: false };
  return mapRateError(error);
}
