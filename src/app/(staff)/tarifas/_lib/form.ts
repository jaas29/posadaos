// Pure form ↔ rates-service mapping for the /tarifas forms (unit-tested with the fixture
// repository). Every failed submission returns the user's values so nothing is lost.
import type { LocalDate } from "@/contracts/dates";
import { addDays, isLocalDate } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import {
  decimalToMinor,
  type PlanConfigInput,
  type RateChangeInput,
  type RatePatch,
  type RateService,
  type StayQuote,
} from "@/modules/rates";

export type RateFormTone =
  "stale" | "conflict" | "validation" | "denied" | "not_found" | "pending" | "failure";

export const RATE_TONE_TITLES: Record<RateFormTone, string> = {
  stale: "Las tarifas cambiaron mientras editaba",
  conflict: "No se pudo aplicar el cambio",
  validation: "Revise los datos",
  denied: "Acción no permitida",
  not_found: "No encontrado",
  pending: "Configuración pendiente",
  failure: "No se pudo completar",
};

export interface RateChangeFormState {
  status: "idle" | "error" | "saved";
  tone?: RateFormTone;
  code?: string;
  message?: string;
  field?: string;
  currentRevision?: number;
  idempotencyKey?: string;
  values?: Record<string, string>;
  saved?: { revision: number; nights: number; replayed: boolean };
}

export interface QuoteFormState {
  status: "idle" | "error" | "done";
  tone?: RateFormTone;
  message?: string;
  field?: string;
  quote?: StayQuote;
  values?: Record<string, string>;
}

export const CHANGE_TEXT_FIELDS = [
  "amount",
  "extraAdult",
  "extraChild",
  "includedOccupancy",
  "minStay",
  "maxStay",
  "maxOccupancy",
] as const;
export const CHANGE_FLAG_FIELDS = ["stopSell", "closedToArrival", "closedToDeparture"] as const;

/** Text used in the form to remove an optional limit or the nightly price. */
export const CLEAR_TOKEN = "-";

export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value !== "string") continue;
    values[key] = key in values ? `${values[key]},${value}` : value;
  }
  return values;
}

function toneFor(result: Exclude<OperationResult<unknown>, { status: "ok" }>): RateFormTone {
  switch (result.status) {
    case "conflict":
      return result.code === "stale_revision" ? "stale" : "conflict";
    case "validation":
      return "validation";
    case "denied":
      return "denied";
    case "not_found":
      return "not_found";
    case "provider_pending":
      return "pending";
    default:
      return "failure";
  }
}

const lastSegment = (path?: string) => path?.split(".").pop();

type ParsedChange =
  { ok: true; input: RateChangeInput } | { ok: false; field: string; message: string };

function parseLimit(
  raw: string,
  field: string,
  label: string,
): ParsedChange | number | null | undefined {
  const text = raw.trim();
  if (text === "") return undefined;
  if (text === CLEAR_TOKEN) return null;
  if (!/^\d{1,3}$/.test(text))
    return { ok: false, field, message: `${label}: use un número entero o «-» para quitarlo.` };
  return Number(text);
}

/** Builds the service input. Blank fields mean "sin cambio"; «-» clears a value. */
export function parseChangeForm(values: Record<string, string>, currency: string): ParsedChange {
  const patch: RatePatch = {};
  const money = (
    key: "amount" | "extraAdult" | "extraChild",
    target: keyof RatePatch,
    label: string,
    clearable: boolean,
  ) => {
    const text = (values[key] ?? "").trim();
    if (text === "") return null;
    if (text === CLEAR_TOKEN && clearable) {
      (patch as Record<string, unknown>)[target] = null;
      return null;
    }
    const minor = decimalToMinor(text, currency);
    if (minor === null) {
      return {
        ok: false as const,
        field: key,
        message: `${label}: monto inválido para ${currency}.`,
      };
    }
    (patch as Record<string, unknown>)[target] = minor;
    return null;
  };
  for (const problem of [
    money("amount", "amountMinor", "Tarifa por noche", true),
    money("extraAdult", "extraAdultMinor", "Adulto adicional", false),
    money("extraChild", "extraChildMinor", "Niño adicional", false),
  ]) {
    if (problem) return problem;
  }

  const limits: [string, keyof RatePatch, string, boolean][] = [
    ["includedOccupancy", "includedOccupancy", "Personas incluidas", false],
    ["minStay", "minStay", "Estadía mínima", true],
    ["maxStay", "maxStay", "Estadía máxima", true],
    ["maxOccupancy", "maxOccupancy", "Ocupación máxima", true],
  ];
  for (const [key, target, label, clearable] of limits) {
    const parsed = parseLimit(values[key] ?? "", key, label);
    if (parsed === undefined) continue;
    if (parsed !== null && typeof parsed === "object") return parsed;
    if (parsed === null && !clearable) {
      return { ok: false, field: key, message: `${label} no se puede quitar; indique un número.` };
    }
    (patch as Record<string, unknown>)[target] = parsed;
  }
  for (const key of CHANGE_FLAG_FIELDS) {
    const choice = values[key] ?? "";
    if (choice === "si") patch[key] = true;
    else if (choice === "no") patch[key] = false;
  }

  const first = values.firstNight ?? "";
  const last = values.lastNight ?? "";
  if (!isLocalDate(first))
    return { ok: false, field: "firstNight", message: "Indique la primera noche." };
  if (!isLocalDate(last))
    return { ok: false, field: "lastNight", message: "Indique la última noche." };
  if (last < first) {
    return {
      ok: false,
      field: "lastNight",
      message: "La última noche no puede ser anterior a la primera.",
    };
  }
  const weekdays = (values.weekdays ?? "")
    .split(",")
    .filter((day) => /^[0-6]$/.test(day))
    .map(Number);

  return {
    ok: true,
    input: {
      ratePlanId: values.ratePlanId ?? "",
      roomTypeId: values.roomTypeId ?? "",
      from: first,
      to: addDays(last as LocalDate, 1),
      weekdays,
      expectedRevision: Number(values.expectedRevision),
      idempotencyKey: values.idempotencyKey ?? "",
      reason: values.reason ?? "",
      patch,
    },
  };
}

const FIELD_ALIASES: Record<string, string> = {
  amountMinor: "amount",
  extraAdultMinor: "extraAdult",
  extraChildMinor: "extraChild",
  to: "lastNight",
  from: "firstNight",
};

export async function submitRateChange(
  service: Pick<RateService, "changeRates">,
  values: Record<string, string>,
  currency: string,
  freshKey: () => string,
): Promise<RateChangeFormState> {
  const parsed = parseChangeForm(values, currency);
  if (!parsed.ok) {
    return {
      status: "error",
      tone: "validation",
      field: parsed.field,
      message: parsed.message,
      values,
      idempotencyKey: values.idempotencyKey,
    };
  }
  const result = await service.changeRates(parsed.input);
  if (result.status === "ok") {
    return {
      status: "saved",
      saved: {
        revision: result.data.revision,
        nights: result.data.changedNights.length,
        replayed: result.data.replayed,
      },
      currentRevision: result.data.revision,
      idempotencyKey: freshKey(),
    };
  }
  const field = result.status === "validation" ? lastSegment(result.field) : undefined;
  const currentRevision =
    result.status === "conflict" && result.code === "stale_revision"
      ? (result.details as { currentRevision?: number } | undefined)?.currentRevision
      : undefined;
  // A retryable failure may have committed; keep the key so a resubmission replays once.
  const idempotencyKey = result.status === "retryable_failure" ? values.idempotencyKey : freshKey();
  return {
    status: "error",
    tone: toneFor(result),
    code: result.code,
    message: result.message,
    field: field ? (FIELD_ALIASES[field] ?? field) : undefined,
    currentRevision,
    idempotencyKey,
    values: { ...values, idempotencyKey: idempotencyKey ?? "" },
  };
}

export async function submitQuote(
  service: Pick<RateService, "quote">,
  values: Record<string, string>,
): Promise<QuoteFormState> {
  const result = await service.quote({
    ratePlanId: values.ratePlanId,
    roomTypeId: values.roomTypeId,
    arrival: values.arrival,
    departure: values.departure,
    adults: values.adults,
    children: values.children || "0",
  });
  if (result.status === "ok") return { status: "done", quote: result.data, values };
  return {
    status: "error",
    tone: toneFor(result),
    message: result.message,
    field: result.status === "validation" ? lastSegment(result.field) : undefined,
    values,
  };
}

// ---------------------------------------------------------------------------
// Plan configuration (currency, charges, stay-length basis, confirmation status)
// ---------------------------------------------------------------------------

export const MAX_CHARGE_ROWS = 6;

export interface PlanFormState {
  status: "idle" | "error" | "saved";
  tone?: RateFormTone;
  message?: string;
  field?: string;
  currentRevision?: number;
  idempotencyKey?: string;
  values?: Record<string, string>;
  saved?: { ratePlanId: string; revision: number; created: boolean; replayed: boolean };
}

/** "13", "13.5", "13,25" (%) → basis points; null when invalid or above 100 %. */
export function percentToBasisPoints(value: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const points = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return points <= 10_000 ? points : null;
}

type ParsedPlan =
  { ok: true; input: PlanConfigInput } | { ok: false; field: string; message: string };

export function parsePlanForm(values: Record<string, string>): ParsedPlan {
  const currency = (values.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return {
      ok: false,
      field: "currency",
      message: "Indique la moneda ISO de 3 letras (por ejemplo, USD).",
    };
  }
  const charges: PlanConfigInput["charges"] = [];
  for (let index = 0; index < MAX_CHARGE_ROWS; index += 1) {
    const get = (name: string) => (values[`charge.${index}.${name}`] ?? "").trim();
    const label = get("label");
    const amount = get("value");
    if (!label && !amount) continue;
    const field = `charge.${index}.value`;
    const calc = get("calculation");
    const common = {
      code: get("code") || `c${index + 1}`,
      label,
      kind: (get("kind") === "fee" ? "fee" : "tax") as "tax" | "fee",
      included: get("included") === "si",
    };
    if (calc === "percent_of_room") {
      const basisPoints = percentToBasisPoints(amount);
      if (basisPoints === null)
        return { ok: false, field, message: `Porcentaje inválido en «${label || "componente"}».` };
      charges.push({ ...common, calculation: { type: calc, basisPoints } });
    } else if (
      calc === "fixed_per_night" ||
      calc === "fixed_per_person_night" ||
      calc === "fixed_per_stay"
    ) {
      let amountMinor: string | null = null;
      try {
        amountMinor = decimalToMinor(amount, currency);
      } catch {
        amountMinor = null;
      }
      if (amountMinor === null)
        return {
          ok: false,
          field,
          message: `Monto inválido en «${label || "componente"}» para ${currency}.`,
        };
      charges.push({ ...common, calculation: { type: calc, amountMinor } });
    } else {
      return {
        ok: false,
        field: `charge.${index}.calculation`,
        message: "Seleccione cómo se calcula el componente.",
      };
    }
  }
  const editing = Boolean(values.ratePlanId);
  return {
    ok: true,
    input: {
      ratePlanId: editing ? values.ratePlanId : undefined,
      expectedRevision: editing ? Number(values.expectedRevision) : undefined,
      idempotencyKey: values.idempotencyKey ?? "",
      reason: values.reason ?? "",
      code: (values.code ?? "").trim().toUpperCase(),
      name: values.name ?? "",
      currency,
      chargesStatus: values.chargesStatus === "configured" ? "configured" : "pending",
      stayLengthBasis: values.stayLengthBasis === "every_night" ? "every_night" : "arrival_night",
      charges,
    },
  };
}

export async function submitPlanConfig(
  service: Pick<RateService, "configurePlan">,
  values: Record<string, string>,
  freshKey: () => string,
): Promise<PlanFormState> {
  const parsed = parsePlanForm(values);
  if (!parsed.ok) {
    return {
      status: "error",
      tone: "validation",
      field: parsed.field,
      message: parsed.message,
      values,
      idempotencyKey: values.idempotencyKey,
    };
  }
  const result = await service.configurePlan(parsed.input);
  if (result.status === "ok") {
    return {
      status: "saved",
      saved: result.data,
      currentRevision: result.data.revision,
      idempotencyKey: freshKey(),
    };
  }
  const idempotencyKey = result.status === "retryable_failure" ? values.idempotencyKey : freshKey();
  return {
    status: "error",
    tone: toneFor(result),
    message: result.message,
    field: result.status === "validation" ? result.field : undefined,
    currentRevision:
      result.status === "conflict" && result.code === "stale_revision"
        ? (result.details as { currentRevision?: number } | undefined)?.currentRevision
        : undefined,
    idempotencyKey,
    values: { ...values, idempotencyKey: idempotencyKey ?? "" },
  };
}
