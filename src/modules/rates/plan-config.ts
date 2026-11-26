// Owner configuration of a rate plan: name, explicit currency, tax/fee components,
// stay-length basis and whether the charge treatment is confirmed. Currency is fixed at
// creation: a currency change is not a label edit (ARCHITECTURE section 5).
import { z } from "zod";
import type { OperationResult } from "@/contracts/result";
import { parseCurrency } from "@/contracts/money";
import { validateCharges } from "./quote";
import type { ChargeComponent, RatePlan } from "./types";

const minor = z
  .string()
  .trim()
  .regex(/^(0|[1-9]\d{0,15})$/, { message: "Monto en unidades menores inválido." });

export const chargeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{1,40}$/, { message: "Código: minúsculas, números o «_»." }),
    label: z.string().trim().min(1, { message: "Indique el nombre del componente." }).max(120),
    kind: z.enum(["tax", "fee"]),
    included: z.boolean(),
    calculation: z.discriminatedUnion("type", [
      z.object({
        type: z.literal("percent_of_room"),
        basisPoints: z.number().int().min(0).max(10_000, { message: "Máximo 100 %." }),
      }),
      z.object({ type: z.literal("fixed_per_night"), amountMinor: minor }),
      z.object({ type: z.literal("fixed_per_person_night"), amountMinor: minor }),
      z.object({ type: z.literal("fixed_per_stay"), amountMinor: minor }),
    ]),
  })
  .refine((charge) => !(charge.included && charge.calculation.type === "fixed_per_stay"), {
    message: "Un cargo por estadía no puede estar incluido en la tarifa por noche.",
    path: ["included"],
  });

export const planConfigInputSchema = z.object({
  /** Absent = create a new plan. */
  ratePlanId: z.uuid().optional(),
  /** Required when editing an existing plan. */
  expectedRevision: z.number().int().min(1).optional(),
  idempotencyKey: z.string().min(8).max(200),
  reason: z
    .string()
    .trim()
    .min(3, { message: "Indique el motivo del cambio (mínimo 3 caracteres)." })
    .max(500),
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_-]{1,16}$/, { message: "Código: mayúsculas, números, «-» o «_»." }),
  name: z.string().trim().min(1, { message: "Indique el nombre del plan." }).max(120),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, { message: "Moneda ISO de 3 letras (por ejemplo, USD)." }),
  chargesStatus: z.enum(["configured", "pending"]),
  stayLengthBasis: z.enum(["arrival_night", "every_night"]),
  charges: z.array(chargeSchema).max(12),
});

export type PlanConfigInput = z.input<typeof planConfigInputSchema>;
export type ValidPlanConfigInput = z.output<typeof planConfigInputSchema>;

export interface PlanConfigResult {
  ratePlanId: string;
  revision: number;
  created: boolean;
  replayed: boolean;
}

/** Pure transition for create/edit; the canonical database function enforces the same rules. */
export function applyPlanConfiguration(
  existing: RatePlan | undefined,
  input: ValidPlanConfigInput,
  propertyId: string,
  newId: () => string,
  otherPlans: readonly RatePlan[],
): OperationResult<RatePlan> {
  if (input.ratePlanId && !existing) {
    return {
      status: "not_found",
      code: "rate_plan_not_found",
      message: "Plan de tarifas no encontrado.",
    };
  }
  if (existing) {
    if (input.expectedRevision !== existing.revision) {
      return {
        status: "conflict",
        code: "stale_revision",
        message:
          "El plan cambió mientras lo editaba. Revise la configuración actual antes de guardar.",
        details: { currentRevision: existing.revision },
      };
    }
    if (input.currency !== existing.currency) {
      return {
        status: "validation",
        code: "currency_immutable",
        field: "currency",
        message:
          "La moneda de un plan no se puede cambiar. Cree un plan nuevo en la otra moneda; las tarifas existentes no se convierten.",
      };
    }
  }
  if (otherPlans.some((plan) => plan.code === input.code && plan.id !== existing?.id)) {
    return {
      status: "validation",
      code: "plan_code_taken",
      field: "code",
      message: "Ya existe un plan con ese código.",
    };
  }
  const charges: ChargeComponent[] = input.charges.map((charge) => ({ ...charge }));
  const plan: RatePlan = {
    id: existing?.id ?? newId(),
    propertyId,
    code: input.code,
    name: input.name,
    currency: parseCurrency(input.currency),
    revision: existing ? existing.revision + 1 : 1,
    chargesStatus: input.chargesStatus,
    charges,
    stayLengthBasis: input.stayLengthBasis,
    isFixture: existing?.isFixture ?? false,
  };
  const problems = validateCharges(plan);
  if (problems.length > 0) {
    return {
      status: "validation",
      code: "charge_invalid",
      field: "charges",
      message: problems[0]!.message,
    };
  }
  return { status: "ok", data: plan };
}
