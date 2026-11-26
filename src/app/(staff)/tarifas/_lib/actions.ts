"use server";

import { revalidatePath } from "next/cache";
import { getRateContext } from "./context";
import {
  formValues,
  submitPlanConfig,
  submitQuote,
  submitRateChange,
  type PlanFormState,
  type QuoteFormState,
  type RateChangeFormState,
} from "./form";

export async function changeRatesAction(
  _previous: RateChangeFormState,
  formData: FormData,
): Promise<RateChangeFormState> {
  const { service } = await getRateContext();
  const values = formValues(formData);
  const plans = await service.listPlans();
  if (plans.status !== "ok") {
    return {
      status: "error",
      tone:
        plans.status === "provider_pending"
          ? "pending"
          : plans.status === "denied"
            ? "denied"
            : "failure",
      message: plans.message,
      values,
      idempotencyKey: values.idempotencyKey,
    };
  }
  const plan = plans.data.find((p) => p.id === values.ratePlanId);
  if (!plan) {
    return {
      status: "error",
      tone: "not_found",
      message: "Plan de tarifas no encontrado.",
      values,
      idempotencyKey: values.idempotencyKey,
    };
  }
  // Currency comes from the stored plan, never from the browser or a default.
  const state = await submitRateChange(service, values, plan.currency, () => crypto.randomUUID());
  if (state.status === "saved") revalidatePath("/tarifas");
  return state;
}

export async function quoteAction(
  _previous: QuoteFormState,
  formData: FormData,
): Promise<QuoteFormState> {
  const { service } = await getRateContext();
  return submitQuote(service, formValues(formData));
}

export async function configurePlanAction(
  _previous: PlanFormState,
  formData: FormData,
): Promise<PlanFormState> {
  const { service } = await getRateContext();
  const state = await submitPlanConfig(service, formValues(formData), () => crypto.randomUUID());
  if (state.status === "saved") revalidatePath("/tarifas");
  return state;
}
